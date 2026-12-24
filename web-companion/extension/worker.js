'use strict';
importScripts('reader.js');

// This extension is intended for the isolated NAS container, not a personal browser.
// No caller can supply a URL, a script, a cookie or a personal Telegram identifier.
const endpoint = 'ws://cloudsaver.internal:8008/_CloudSaver/telegram/browser-socket';
let connection, heartbeat, pending = false, online = false;
let presence;
let interactive = false, viewer = null, requested = '', inputQueue = Promise.resolve();
let last = '', lastPong = 0;
const tasks = new Map();

const token = () => [...crypto.getRandomValues(new Uint8Array(32))]
  .map(n => n.toString(16).padStart(2,'0')).join('');
const urlFor = (id, before = 0) => 'https://web.telegram.org/k/#@' + id + (before ? '?post=' + before : '');

// Only the dedicated install has this private, non-web-accessible resource.
async function localDevice() {
  try {
    const reply = await fetch(chrome.runtime.getURL('device.local.json'), {cache:'no-store'});
    if (reply.ok) {
      const {device} = await reply.json();
      if (typeof device === 'string' && /^[a-f0-9]{64}$/.test(device)) return device;
    }
  } catch { /* Ordinary installations use the manual pairing flow. */ }
  return '';
}

// Report only the visible stage of WebK. Never read a form, QR contents,
// page text, browser storage or Telegram's internal application state.
function loginStage(expected) {
  if (location.origin !== 'https://web.telegram.org' || location.pathname !== '/k/' ||
      document.visibilityState !== 'visible') return 'loading';
  if (expected && globalThis.csLoginSurface?.(expected) !== true) return 'loading';
  const visible = selector => [...document.querySelectorAll(selector)].some(el => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.x < innerWidth && box.right > 0 &&
      box.y < innerHeight && box.bottom > 0 && getComputedStyle(el).visibility === 'visible';
  });
  if (document.body?.classList.contains('has-auth-pages') || visible('#auth-pages')) {
    if (location.hash || location.search) return 'loading';
    const auth = document.querySelectorAll('#auth-pages');
    if (auth.length !== 1) return 'loading';
    // Ignore mounted cards behind the current auth step, but fail closed if
    // any live editor or chat is outside the official login area.
    let editor = false;
    const interactive = 'input:not([type=hidden]):enabled, textarea:enabled, [contenteditable=true], #column-left, #column-center .chat.active';
    for (const el of document.querySelectorAll(interactive)) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(el).visibility !== 'visible') continue;
      const x = (Math.max(0,box.left) + Math.min(innerWidth,box.right)) / 2;
      const y = (Math.max(0,box.top) + Math.min(innerHeight,box.bottom)) / 2;
      const top = document.elementFromPoint(x,y);
      if (!top || !el.contains(top)) continue;
      if (!auth[0].contains(el) || el.matches?.('#column-left,#column-center .chat.active')) return 'loading';
      if (el.matches?.('input:not([type=hidden]):enabled,textarea:enabled,[contenteditable=true]'))
        editor = true;
      else return 'loading';
    }
    if (visible('input[type=password], .page-password.active')) return 'password';
    if (editor) return 'entry';
    // New WebK builds use CSS modules. The login host and the visible
    // square canvas remain stable, unlike the generated class names.
    const card = visible('#auth-pages canvas') && [...document.querySelectorAll('#auth-pages canvas')].some(el => {
      const box = el.getBoundingClientRect();
      return box.width >= 164 && Math.abs(box.width - box.height) < 4 &&
        box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
        getComputedStyle(el).visibility === 'visible';
    });
    if (!location.hash && (card || visible('.page-qr canvas, .page-qr svg, .qr-container canvas, .qr-container svg, .page-qr .qr-code')))
      return 'login';
    return 'loading';
  }
  return visible('#column-left, #column-center .chat.active') ? 'authorized' : 'loading';
}

async function inspectWindow(expected) {
  const windows = await chrome.windows.getAll({windowTypes:['normal','popup','app','devtools']});
  const normal = windows.filter(w => w.type === 'normal');
  const tabs = normal.length === 1 ? await chrome.tabs.query({active:true,windowId:normal[0].id}) : [];
  const tab = tabs[0];
  if (tabs.length !== 1 || !tab.url?.startsWith('https://web.telegram.org/k/') ||
      tab.pendingUrl || tab.status !== 'complete') return {};
  const [result] = await chrome.scripting.executeScript({
    target:{tabId:tab.id}, world:'ISOLATED', func:loginStage, args:expected ? [expected] : [],
  });
  if (result?.result === 'authorized') return {state:'authorized'};
  if (windows.length !== 1 || !normal[0].focused || normal[0].state === 'minimized' ||
      tasks.size || !['login','entry','password'].includes(result?.result)) return {};
  return {state:result.result, tabId:tab.id, documentId:result.documentId};
}

function forgetViewer() {
  const prior = viewer;
  requested = '';
  viewer = null;
  if (prior) chrome.scripting.executeScript({target:prior.target, world:'ISOLATED',
    func:ticket=>globalThis.csEndLogin?.(ticket), args:[prior.ticket]}).catch(()=>{});
}

function interruptView(ws,ticket) {
  if (ws !== connection || !ticket || ticket !== requested) return;
  forgetViewer();
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({type:'login-interrupted',ticket}));
}

// The worker never has the session's private key. All input remains sealed
// until the isolated world checks the live WebK document and its login host.
async function loginAction(ws, message) {
  const {type,ticket,box} = message;
  if (ws !== connection || !online || !interactive || ticket !== requested) return;
  const info = await inspectWindow(type === 'login-check' ? ticket : undefined);
  if (ws !== connection || !interactive || ticket !== requested) return;
  if (!info.documentId || info.state === 'authorized') return interruptView(ws,ticket);
  const target = {tabId:info.tabId,documentIds:[info.documentId]};
  if (type === 'login-open') {
    await chrome.scripting.executeScript({target, world:'ISOLATED',files:['nacl-fast.min.js','login.js']});
    if (ws !== connection || !interactive || ticket !== requested) return;
    viewer = {ticket,target};
    const [answer] = await chrome.scripting.executeScript({target, world:'ISOLATED',
      func:t=>globalThis.csBeginLogin(t), args:[ticket]});
    if (ws !== connection || !interactive || ticket !== requested || ws.readyState !== WebSocket.OPEN) return;
    if (!answer?.result) return interruptView(ws,ticket);
    ws.send(JSON.stringify({type:'login-ready',ticket,...answer.result,frameCheck:true}));
  } else if (viewer?.ticket !== ticket || viewer.target.tabId !== info.tabId ||
             viewer.target.documentIds[0] !== info.documentId) {
    return interruptView(ws,ticket);
  } else if (type === 'login-check' && typeof message.frame === 'string' &&
             /^[a-zA-Z0-9_-]{24}$/.test(message.frame)) {
    // The server created this nonce after receiving the image stripes.
    // Confirm only those stripes. Never acknowledge a future batch.
    const mode = info.state === 'login' ? 'qr' : info.state;
    ws.send(JSON.stringify({type:'login-checked',ticket,frame:message.frame,mode}));
  } else if (type === 'login-input' && typeof box === 'string' && box.length === 268) {
    const [receipt] = await chrome.scripting.executeScript({target, world:'ISOLATED',
      func:(id,packet)=>globalThis.csLoginEvent?.(id,packet) === true, args:[ticket,box]});
    if (receipt?.result !== true) interruptView(ws,ticket);
  } else interruptView(ws,ticket);
}

function queueControl(ws,message) {
  const {type,ticket} = message;
  if (!interactive || ws !== connection || typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(ticket)) return;
  if (type === 'login-open') {
    forgetViewer();
    requested = ticket;
  } else if (ticket !== requested) return;
  if (type === 'login-close') {
    // Cancel immediately, including any input still waiting on a tab check.
    forgetViewer();
    return;
  }
  inputQueue = inputQueue.then(()=>loginAction(ws,message)).catch(()=>interruptView(ws,ticket));
  return inputQueue;
}

async function reportStage(ws) {
  if (ws !== connection || !online) return;
  let state = 'loading', mode;
  try {
    const info = await inspectWindow();
    state = info.state || 'loading';
    if (interactive && ['login','entry','password'].includes(state) && info.documentId) {
      mode = state === 'login' ? 'qr' : state;
      state = 'login';
    } else if (state === 'entry') state = 'loading';
  } catch { /* Navigation and startup leave the viewer closed. */ }
  if (ws !== connection || !online || ws.readyState !== WebSocket.OPEN) return;
  if (!mode) interruptView(ws,requested);
  ws.send(JSON.stringify({type:'login-state',state,mode}));
  presence = setTimeout(() => reportStage(ws), state === 'authorized' ? 10000 : state === 'login' ? 240 : 700);
}

async function openReader(request, ws) {
  const {channel, title, ticket, before = 0, limit = 20} = request;
  if (typeof channel !== 'string' || !/^[a-z0-9_]{1,32}$/.test(channel) ||
      !Number.isInteger(before) || before < 0 || before > 2147483647 ||
      !Number.isInteger(limit) || limit < 1 || limit > 40 ||
      typeof title !== 'string' || !title.trim() || title.length > 160 ||
      typeof ticket !== 'string' || !/^[a-zA-Z0-9_-]{32}$/.test(ticket) || tasks.has(ticket)) return;
  const send = data => {
    if (ws === connection && ws.readyState === WebSocket.OPEN)
      ws.send(JSON.stringify({type:'result', ticket, channel, ...data}));
  };
  if (tasks.size >= 2) { send({error:'web_busy'}); return; }
  const work = {closed:false};
  tasks.set(ticket,work);
  // WebK consumes the post anchor on launch and restores the canonical hash.
  const url = urlFor(channel, before);
  const ours = target => target === url || target === urlFor(channel) || target === 'https://web.telegram.org/k/';
  let tab;
  const cleanup = async () => {
    work.closed = true;
    if (tab == null) return;
    const current = await chrome.tabs.get(tab).catch(() => null);
    if (!current || current.windowId !== work.windowId) return;
    // Do not close or navigate a tab if the operator has taken it elsewhere.
    if (ours(current.pendingUrl || current.url)) {
      await chrome.tabs.remove(tab).catch(() => {});
    }
  };
  work.cleanup = cleanup;
  // Starting the popup is part of the same timeout as reading its content.
  // Reserve time for serialization and delivery, even on a cold browser.
  const timeoutMs = 42000;
  const deadline = Date.now() + timeoutMs - 1200;
  const run = async () => {
    // A separate, unfocused NAS window keeps WebK's rendering active even
    // when the main Telegram window is still open. Never inspect other tabs.
    const window = await chrome.windows.create({url, focused:false, type:'popup', width:1080, height:860});
    work.windowId = window.id;
    const tabs = window.tabs?.length ? window.tabs : await chrome.tabs.query({windowId:window.id});
    tab = tabs[0]?.id;
    if (work.closed) { await cleanup(); return {error:'web_offline'}; }
    if (tab == null) return {error:'web_structure'};
    while (!work.closed) {
      const state = await chrome.tabs.get(tab);
      if (state.windowId !== window.id) return {error:'web_mismatch'};
      if (work.closed || Date.now() >= deadline) return {error:'web_timeout'};
      if (state.status === 'complete' && !state.pendingUrl) {
        if (!ours(state.url)) return {error:'web_mismatch'};
        const [out] = await chrome.scripting.executeScript({
          target:{tabId:tab}, world:'ISOLATED', func:readTelegramChannel, args:[channel, title, before, limit, deadline],
        });
        return out?.result || {error:'web_structure'};
      }
      await new Promise(resolve => setTimeout(resolve,120));
    }
    return {error:'web_offline'};
  };
  let timer;
  try {
    const result = await Promise.race([run(), new Promise(resolve => {
      timer = setTimeout(() => resolve({error:'web_timeout'}),timeoutMs);
    })]);
    last = result.error || 'ok';
    send(result);
  } catch {
    last = 'web_structure';
    send({error:last});
  } finally {
    clearTimeout(timer);
    tasks.delete(ticket);
    await cleanup();
  }
}

function disconnect() {
  interactive = false;
  forgetViewer();
  const prior = connection;
  connection = null;
  online = false;
  clearInterval(heartbeat);
  clearTimeout(presence);
  for (const task of tasks.values()) task.cleanup().catch(()=>{});
  prior?.close();
}

async function connect(code) {
  if (pending) return 'busy';
  pending = true;
  try {
    const saved = await chrome.storage.local.get(['device','candidate']);
    const local = await localDevice();
    if (local && code) return 'busy';
    if (!local && !code && !saved.device && !saved.candidate) return 'idle';
    if (online) return 'ready';
    disconnect();
    // A lost reply can be retried without destroying a working registration.
    const candidate = !local && Boolean(code || saved.candidate);
    const device = local || (code ? token() : saved.candidate || saved.device);
    if (code) await chrome.storage.local.set({candidate:device});
    const ws = connection = new WebSocket(endpoint);
    return await new Promise(resolve => {
      let settled = false;
      const finish = outcome => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(outcome);
      };
      const timeout = setTimeout(() => {
        finish('offline');
        if (ws === connection) disconnect();
      },8000);
      ws.onopen = () => {
        if (ws === connection) ws.send(JSON.stringify({type:'hello',device,code,...(local ? {local:true} : {})}));
      };
      ws.onmessage = async e => {
        if (ws !== connection) return;
        if (e.data === 'pong') { lastPong = Date.now(); return; }
        let message;
        try { message = JSON.parse(e.data); } catch { return; }
        if (message?.type === 'ready' && !online) {
          if (candidate) {
            await chrome.storage.local.set({device});
            await chrome.storage.local.remove('candidate');
            if (ws !== connection) return;
          }
          online = true;
          if (local) {
            interactive = message.input === 1;
            reportStage(ws);
          }
          lastPong = Date.now();
          heartbeat = setInterval(()=>{
            if (ws !== connection) return;
            if (ws.readyState !== WebSocket.OPEN || Date.now() - lastPong > 45000) {
              disconnect();
              connect().catch(()=>{});
              return;
            }
            ws.send('ping');
          },18000);
          finish('ready');
        } else if (message?.type === 'rejected') {
          if (!local && message.error === 'web_denied') await chrome.storage.local.remove(candidate ? 'candidate' : 'device');
          finish(message.error === 'web_denied' ? 'denied' : 'offline');
          if (ws === connection) disconnect();
        } else if (local && online && interactive && ['login-open','login-close','login-input','login-check'].includes(message?.type)) {
          await queueControl(ws,message);
        } else if (online && message?.type === 'read') {
          await openReader(message,ws);
        }
      };
      ws.onclose = () => {
        finish('offline');
        if (ws === connection) disconnect();
      };
    });
  } finally {
    pending = false;
  }
}

function restore() {
  chrome.alarms.create('reconnect',{periodInMinutes:1});
  connect().catch(()=>{});
}
chrome.runtime.onInstalled.addListener(async () => {
  restore();
  if (!await localDevice() && !(await chrome.storage.local.get('device')).device) await chrome.runtime.openOptionsPage();
});
chrome.runtime.onStartup.addListener(restore);
chrome.alarms.onAlarm.addListener(a => {
  if (a.name === 'reconnect' && !online) connect().catch(()=>{});
});
chrome.action.onClicked.addListener(()=>chrome.runtime.openOptionsPage());
chrome.runtime.onMessage.addListener((msg, sender, answer) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('connect.html')) return;
  if (msg?.type === 'state') { answer({online,last}); return; }
  if (msg?.type !== 'pair' || typeof msg.code !== 'string' || !/^[A-Z2-9]{12}$/.test(msg.code)) return;
  connect(msg.code).then(status=>answer({status}),()=>answer({status:'offline'}));
  return true;
});
