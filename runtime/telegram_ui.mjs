// Same-origin requests only. The QR, application information and two-step
// password never go into browser storage, query strings or external services.
const messages = {
  api_invalid: '请核对 Telegram 应用的 API ID 和 API Hash。',
  consent: '请先确认下方的账号使用范围。',
  admin: '需要使用绑定该账号的 CloudSaver 管理员登录。',
  busy: '已有登录请求。请在原页面继续，或等二维码失效后重试。',
  expired: '登录请求已过期，请重新扫码。',
  secure: '请通过 HTTPS、本机 SSH 转发或直接通过 Tailscale 地址进行账号操作。',
  password_invalid: '两步验证密码不正确，请重试。',
  login: '请到搜索频道重新扫码登录。',
  revoked: 'Telegram 会话已失效，请重新扫码。',
  rate: 'Telegram 暂时限制了请求频率，请稍后再试。',
  storage: '无法保存或删除会话。请检查应用私有目录权限并重试。',
  network: '连接 Telegram 失败，请检查网络或代理能否连接 Telegram 客户端服务。',
  proxy: '请在系统设置中检查 HTTP 或 SOCKS 代理配置。',
  join_required: '绑定的账号无法访问该频道，请在 Telegram 中确认已加入。',
  protected: '频道限制保存内容，请在 Telegram 客户端查看。',
  not_channel: '无法确认公开频道身份，请在 Telegram 中核对频道 ID。',
  local_only: '已移除本机会话。远端注销未确认，请到 Telegram「设置 → 设备」终止此设备。',
  unavailable: '账号读取暂时不可用，请稍后重试或在 Telegram 查看。',
  web_offline: 'NAS 浏览器离线。请检查配套容器是否运行，恢复后刷新最新资源。',
  web_login: '请在 NAS 浏览器里登录官方 Telegram Web，然后刷新最新资源。',
  web_timeout: 'NAS 浏览器读取超时，请检查容器访问 Telegram 的网络或代理。',
  web_mismatch: '网页与目标频道不一致，已停止读取。请在 NAS 浏览器中确认频道名称和访问权限。',
  web_empty: '网页没有加载出可读取的帖子，请在 NAS 浏览器中检查频道。',
  web_structure: '暂时无法识别 Telegram Web 中的帖子，请打开原频道查看。',
  web_busy: 'NAS 浏览器正在读取其他频道，请稍后重试。',
  web_upgrade: '配套浏览器版本较旧。请在 NAS 更新配套服务后重试，原有登录和频道可保留。',
};
export const accountMessage = code => messages[code] || messages.unavailable;

async function call(action, body = {}) {
  const token = localStorage.getItem('token');
  if (!token) throw new Error('admin');
  const response = await fetch('/_CloudSaver/telegram/' + action, {
    method: 'POST', mode: 'same-origin', credentials: action === 'web-screen' ? 'same-origin' : 'omit',
    redirect: 'error', cache: 'no-store',
    headers: {'Content-Type':'application/json', 'X-CloudSaver-Action':'telegram', Authorization:'Bearer ' + token},
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'unavailable');
  return result;
}

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (cls) el.className = 'fn-tg-' + cls;
  return el;
}
function button(text, run, primary = false) {
  const el = node('button', text, primary ? 'primary' : 'secondary');
  el.type = 'button';
  el.onclick = run;
  return el;
}
function field(title, type, length) {
  const label = node('label', title, 'field');
  const input = node('input');
  input.type = type;
  input.required = true;
  input.spellcheck = false;
  input.autocomplete = type === 'password' ? 'new-password' : 'off';
  input.maxLength = length;
  input.setAttribute('autocapitalize','none');
  label.append(input);
  return [label, input];
}

function clearSearch() {
  localStorage.removeItem('last_resource_list');
  sessionStorage.removeItem('cloud_link_validity_cache_v1');
}

// Only the focused login surface receives events. No global keyboard hook,
// background clipboard access, credentials form or persistent input state.
function connectInput(ws, canvas, pad, key, rect, canPaste) {
  if (!/^[0-9a-f]{64}$/.test(key) || !Array.isArray(rect) || rect.length !== 4 ||
      !rect.every(v=>Number.isInteger(v) && v >= 0) || rect[2] < 480 || rect[3] < 400 ||
      rect[0]+rect[2] > 800 || rect[1]+rect[3] > 780) throw Error('Invalid window');
  const peer = Uint8Array.from(key.match(/../g),x=>parseInt(x,16));
  const pair = csBox.box.keyPair();
  if (!canPaste) pad.dataset.legacy = 'true';
  const handlers = new AbortController();
  const listen = (target,name,callback) => target.addEventListener(name,callback,
    {signal:handlers.signal,passive:false});
  let seq = 0, lastScroll = 0, lastTap;
  const active = () => !canvas.hidden && canvas.isConnected && ws.readyState === WebSocket.OPEN &&
    document.visibilityState === 'visible' && canvas.closest('dialog[open]') && !handlers.signal.aborted;
  const send = (...action) => {
    if (!active()) return false;
    const input = new TextEncoder().encode(JSON.stringify([seq+1,...action]));
    if (input.length > 128) { input.fill(0); return false; }
    const plain = new Uint8Array(128).fill(32);
    plain.set(input);
    input.fill(0);
    try {
      const nonce = csBox.randomBytes(24);
      const data = new Uint8Array(200);
      data.set(pair.publicKey);
      data.set(nonce,32);
      data.set(csBox.box(plain,nonce,peer,pair.secretKey),56);
      ws.send(data);
      seq++;
      return true;
    } finally { plain.fill(0); }
  };
  const position = e => {
    const b = canvas.getBoundingClientRect();
    return [Math.floor((e.clientX-b.left)*rect[2]/b.width),Math.floor((e.clientY-b.top)*rect[3]/b.height)];
  };
  canvas.tabIndex = 0;
  canvas.setAttribute('role','application');
  canvas.setAttribute('aria-label','Telegram 官方登录页，点击页面内的按钮或输入框进行操作');
  listen(canvas,'click',e=>{
    if (!e.isTrusted || e.button !== 0) return;
    // A real editable focus target lets the browser deliver a native paste
    // event without clipboard permissions, including on plain HTTP over VPN.
    const desktop = globalThis.matchMedia?.('(pointer: fine)')?.matches;
    (desktop && !pad.hidden ? pad : canvas).focus({preventScroll:true});
    if (pad.dataset) delete pad.dataset.feedback;
    lastTap = null;
    if (send('tap',...position(e)) && !pad.hidden && ['entry','password'].includes(pad.dataset.mode))
      lastTap = {seq,mode:pad.dataset.mode};
  });
  listen(canvas,'wheel',e=>{
    if (!e.isTrusted || e.ctrlKey || ![canvas,pad].includes(document.activeElement) || !e.deltaY) return;
    e.preventDefault();
    if (performance.now()-lastScroll < 80) return;
    lastScroll = performance.now();
    send('scroll',...position(e),Math.sign(e.deltaY)*Math.min(360,Math.max(55,Math.round(Math.abs(e.deltaY)))));
  });
  const text = (value, target) => {
    if (!value || value.length > 96 || /[\x00-\x1f\x7f\u2028\u2029]/.test(value)) return false;
    // A paste or IME commit is one sealed edit. Never split across fields
    // when Telegram advances to the next step, or silently truncate it.
    return target ? send('paste',value,target.seq,target.mode === 'password' ? 'p' : 'e') : send('text',value);
  };
  for (const el of [canvas,pad]) {
    listen(el,'paste',e=>{
      e.preventDefault();
      if (!canPaste || !e.isTrusted || document.activeElement !== el || !active() || pad.hidden ||
          !['entry','password'].includes(pad.dataset.mode) || !canvas.dataset?.ready) return;
      if (!lastTap || lastTap.mode !== pad.dataset.mode) {
        pad.dataset.feedback = '请先点选上方输入框，再粘贴';
        return;
      }
      const value = e.clipboardData?.getData('text/plain')?.replace(/[\r\n]+$/,'');
      pad.replaceChildren();
      if (text(value,lastTap)) delete pad.dataset.feedback;
      else pad.dataset.feedback = '未粘贴，请使用较短的单行纯文本';
    });
    listen(el,'keydown',e=>{
      if (!e.isTrusted || e.isComposing || document.activeElement !== el) return;
      if (pad.dataset) delete pad.dataset.feedback;
      if (e.ctrlKey || e.metaKey || e.altKey) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
          e.preventDefault(); send('key','Select');
        } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v' && el === canvas && !pad.hidden) {
          pad.focus({preventScroll:true});
        }
        return;
      }
      if (['Backspace','Delete','ArrowLeft','ArrowRight','Enter'].includes(e.key)) {
        e.preventDefault(); send('key',e.key);
      } else if (el === canvas && Array.from(e.key).length === 1) {
        e.preventDefault(); text(e.key);
      }
    });
  }
  // The keyboard surface has no form name or stored value. A paste is
  // handled above only, not again as an insertFromPaste beforeinput.
  listen(pad,'beforeinput',e=>{
    if (!e.isTrusted || e.isComposing || document.activeElement !== pad) return;
    e.preventDefault();
    if (e.inputType === 'insertText') text(e.data);
    else if (e.inputType === 'deleteContentBackward') send('key','Backspace');
    else if (e.inputType === 'insertParagraph') send('key','Enter');
  });
  listen(pad,'compositionend',e=>{
    if (e.isTrusted && document.activeElement === pad) text(e.data);
    pad.replaceChildren();
  });
  listen(pad,'input',e=>{ if (!e.isComposing) pad.replaceChildren(); });
  for (const event of ['drop','dragover']) listen(pad,event,e=>e.preventDefault());
  return () => {
    handlers.abort();
    lastTap = null;
    pair.secretKey.fill(0);
    pad.replaceChildren();
    canvas.removeAttribute('tabindex');
  };
}

function keyboardReady(pad, ready) {
  if (!pad) return;
  // Reapplying contenteditable on every video frame can interrupt an
  // in-progress composition on touch keyboards.
  const editable = ready ? 'plaintext-only' : 'false';
  if (pad.contentEditable === editable && pad.hidden === !ready) return;
  pad.hidden = !ready;
  pad.contentEditable = editable;
  if (!ready) {
    pad.replaceChildren();
    delete pad.dataset.feedback;
  }
}

// One-way desktop transport. Input goes exclusively to the isolated official
// login tab, sealed separately for each view. Crop all browser chrome.
function loginDisplay(canvas, fail, pad, onMode) {
  const width = canvas.width = 800, height = canvas.height = 780;
  const url = new URL('/_CloudSaver/telegram/screen/api/websockets', location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const ctx = canvas.getContext('2d',{alpha:false});
  const painted = new Uint8Array(height);
  const ws = new WebSocket(url.href);
  ws.binaryType = 'arraybuffer';
  let disposed = false, backlog = 0, chain = Promise.resolve(), detach;
  let left = 0, top = 0;
  const clear = () => {
    if (pad) keyboardReady(pad,false);
    ctx.clearRect(0,0,width,height);
    canvas.hidden = true;
    canvas.removeAttribute('data-ready');
  };
  clear();
  const stop = () => {
    if (disposed) return;
    disposed = true;
    detach?.();
    ws.close();
    clear();
  };
  const error = () => {
    if (disposed) return;
    stop();
    fail();
  };
  ws.onmessage = e => {
    if (!disposed && pad && typeof e.data === 'string') {
      try {
        const info = JSON.parse(e.data);
        if (detach) {
          if (!['qr','entry','password'].includes(info.mode)) return error();
          onMode?.(info.mode);
          return;
        }
        detach = connectInput(ws,canvas,pad,info.key,info.rect,info.frameCheck === true);
        [left,top,canvas.width,canvas.height] = info.rect;
        canvas.parentElement.style.aspectRatio = canvas.width + ' / ' + canvas.height;
      } catch { return error(); }
      return;
    }
    if (disposed || !(e.data instanceof ArrayBuffer)) return;
    if (pad && !detach) return error();
    const data = new Uint8Array(e.data);
    if (data.length < 12 || data[0] !== 3 || data[6] !== 255 || data[7] !== 216) return;
    const y = (data[4] << 8) | data[5];
    if (y >= height || ++backlog > 100) return error();
    chain = chain.then(async () => {
      if (disposed) return;
      const image = await createImageBitmap(new Blob([data.subarray(6)],{type:'image/jpeg'}));
      try {
        if (disposed) return;
        if (image.width !== width || image.height + y > height) return error();
        ctx.drawImage(image,-left,y-top);
        painted.fill(1,y,y+image.height);
        if (canvas.hidden && !painted.includes(0)) {
          canvas.hidden = false;
          canvas.dataset.ready = 'true';
          if (pad) keyboardReady(pad,!!detach && pad.dataset.mode !== 'qr');
        }
        backlog--;
      } finally { image.close(); }
    }).catch(error);
  };
  ws.onclose = ws.onerror = error;
  return stop;
}

// Discard the in-memory store, including pending private searches in other tabs.
let changes;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  const reset = () => {
    clearSearch();
    window.location.reload();
  };
  window.addEventListener('storage', e => {
    if (e.key === null || (e.key === 'token' && e.oldValue && e.oldValue !== e.newValue)) reset();
  });
  if (window.BroadcastChannel) {
    changes = new window.BroadcastChannel('cloudsaver-telegram-binding');
    changes.onmessage = reset;
  }
  window.addEventListener('pageshow', e => { if (e.persisted) reset(); });
}

function setupSettings() {
  class TelegramBinding extends HTMLElement {
    connectedCallback() {
      this.hidden = true;
      this.refresh();
    }
    disconnectedCallback() { clearTimeout(this.health); this.stop(); }
    async refresh(retry = 0) {
      try {
        const result = await call('status');
        if (this.isConnected && !this.dialog?.open) this.row(result);
      } catch (e) {
        if (!this.isConnected || this.dialog?.open) return;
        if (e.message !== 'admin') {
          this.row({state:'idle',error:'unavailable'});
          return;
        }
        // The host can renew its login after this component's first request.
        // Stay hidden until the gateway confirms the current administrator.
        this.hidden = true;
        clearTimeout(this.health);
        if (retry < 3) this.health = setTimeout(() => this.refresh(retry + 1), 1000 * 2 ** retry);
      }
    }
    row(result) {
      clearTimeout(this.health);
      this.hidden = false;
      const linked = result.state === 'linked';
      const web = result.state === 'web';
      const direct = result.direct;
      const signedIn = direct && result.login === 'authorized';
      const other = result.state === 'other' || result.state === 'busy';
      const panel = node('div', '', 'panel');
      const info = node('div', '', 'info');
      const heading = node('div', '', 'heading');
      const badge = direct ? (signedIn ? (web ? '已登录' : '待启用') : result.login === 'offline' ?
        '服务离线' : result.login === 'password' ? '等待两步验证' : result.login === 'login' ? '待登录' : '正在连接') :
        web ? (result.online ? 'NAS 浏览器在线' : 'NAS 浏览器离线') :
        linked ? 'API 已绑定' : result.state === 'busy' ? '登录中' : other ? '其他管理员已绑定' :
        result.state === 'web_pairing' ? '等待配对' : '可选';
      heading.append(node('strong', web || direct ? 'Telegram Web' : 'Telegram 账号'),
        node('span', badge, linked || (web && (direct ? signedIn : result.online)) ? 'linked' : 'badge'));
      info.append(heading, node('p', direct && !result.lastRead ?
        (web && signedIn ? '仅在频道没有公开预览时使用已登录的账号。刷新「最新资源」即可读取。' :
          '可用手机号或扫码登录，无需申请 API。仅在已启用频道没有公开预览时使用账号。') :
        web ?
        (result.lastRead ? '最近一次通过网页读取成功 · ' + new Date(result.lastRead * 1000).toLocaleString() :
          '请在 NAS 浏览器中扫码登录 Telegram，再刷新「最新资源」验证读取。') :
        linked ? '仅在已启用的频道没有公开预览时读取。请刷新「最新资源」查看。' :
        '公开频道照常搜索。无公开预览时，可用 NAS 浏览器读取，无需申请 Telegram API。'));
      if (result.error) info.append(node('p', accountMessage(result.error), 'error'));
      panel.append(info);
      if (!other && result.canManage === true) {
        const actions = node('div', '', 'actions');
        if (!linked) actions.append(button(direct && !signedIn ? '登录 Telegram' :
          web ? '管理连接' : direct ? '启用频道读取' : '连接 Telegram Web',
          () => this.open(false, result), !web || (direct && !signedIn)));
        if (web && direct && !signedIn)
          actions.append(button('停用频道读取', () => this.open(false, result, true)));
        if (!web && result.state !== 'web_pairing')
          actions.append(button(linked ? '退出登录' : 'API 扫码登录', () => this.open(linked)));
        panel.append(actions);
      } else if (!other && result.canManage === false) {
        info.append(node('p', accountMessage('secure'), 'error'));
      }
      this.replaceChildren(panel);
      if (web || direct || result.state === 'busy' || result.state === 'web_pairing')
        this.health = setTimeout(() => this.refresh(), 15000);
    }
    open(linked, web, disable = false) {
      if (this.dialog?.open) return;
      clearTimeout(this.health);
      const dlg = this.dialog = node('dialog', '', 'dialog');
      const title = disable ? '停用频道读取' : web?.direct ? 'Telegram Web 登录' :
        web ? '连接 Telegram Web' : linked ? '退出 Telegram 登录' : 'API 扫码登录';
      dlg.setAttribute('aria-label', title);
      const header = node('div', '', 'head');
      const close = button('×', () => dlg.close());
      close.setAttribute('aria-label','关闭');
      header.append(node('h2', title), close);
      this.body = node('div', '', 'body');
      this.note = node('p', '', 'error');
      this.note.setAttribute('role','status');
      dlg.append(header, this.body, this.note);
      dlg.onclose = () => { this.stop(); dlg.remove(); this.refresh(); };
      this.append(dlg);
      if (web) {
        dlg.classList.add('fn-tg-web-dialog');
        if (disable) this.confirmUnlink(web, () => dlg.close());
        else if (web.direct) this.directLogin();
        else if (web.state === 'web') this.webLinked(web);
        else this.webSetup(web);
      } else if (linked) {
        this.body.append(node('p','将注销此设备的 Telegram 会话并删除本地授权。原有频道和公开网页搜索不受影响。'),
          button('确认退出', async e => {
            e.target.disabled = true;
            try {
              const result = await call('logout');
              clearSearch();
              changes?.postMessage('logout');
              this.done(result.error ? accountMessage(result.error) : '已退出登录，后续只使用公开网页。');
              window.location.reload();
            } catch (error) { this.note.textContent = accountMessage(error.message); e.target.disabled = false; }
          }, true));
      } else this.form();
      dlg.showModal();
    }
    webDesktop() {
      const host = location.hostname;
      const tailnet = /^100\.(\d+)\.\d+\.\d+$/.exec(host);
      const direct = tailnet && +tailnet[1] >= 64 && +tailnet[1] <= 127;
      const local = direct ? host : '127.0.0.1';
      const link = node('a',direct ? '打开 NAS 浏览器 ↗' : '通过本机 SSH 转发打开 ↗');
      link.href = 'https://' + local + ':18443/';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (direct) return link;
      const access = node('div');
      access.append(node('p','使用 Tailscale 时，请通过 NAS 的 Tailscale 地址访问 HTTPS 端口 18443。下方本机链接需要先建立 SSH 端口转发。'),link);
      return access;
    }
    closeScreen() {
      if (!this.screenOpen) return;
      this.screenOpen = false;
      this.stopDisplay?.();
      this.stopDisplay = null;
      call('web-screen',{op:'close'}).catch(()=>{});
    }
    async directLogin() {
      clearTimeout(this.timer);
      this.closeScreen();
      const dlg = this.dialog;
      const active = () => this.isConnected && this.dialog === dlg && dlg.open;
      this.note.textContent = '';
      this.body.replaceChildren(node('p','正在连接 NAS 上的 Telegram 官方网页…'));
      let started = Date.now(), connected = false, failures = 0;
      const until = started + 300000;
      let lastLoginPage = started;
      let hint, pad, liveMode;
      const guide = mode => {
        if (!hint || !pad) return;
        hint.textContent = mode === 'qr' ?
          '可直接点下方「Log in by phone number」用手机号登录，也可以用 Telegram 扫码。' :
          mode === 'password' ? '点击 Telegram 密码框，输入或粘贴两步验证密码。' :
          '先点下方 Telegram 页面的输入框，再输入或粘贴。验证码接收方式以页面提示为准。';
        pad.dataset.mode = mode;
        keyboardReady(pad,mode !== 'qr' && !!this.body.querySelector('canvas[data-ready=true]'));
      };
      const retry = text => {
        this.closeScreen();
        dlg.classList.remove('fn-tg-scanning');
        this.body.replaceChildren(node('p',text), button('重新连接',()=>this.directLogin(),true));
      };
      const refresh = async () => {
        try {
          if (Date.now() > until) return retry('登录窗口已超时，请重新连接。');
          const op = this.screenOpen ? 'renew' : 'interact';
          const state = await call('web-screen',{op});
          if (!active()) {
            if (op === 'interact' && state.login === 'login' && this.dialog === dlg)
              call('web-screen',{op:'close'}).catch(()=>{});
            return;
          }
          if (state.login === 'login') {
            // A QR or verification page may load after the user has spent
            // minutes typing. Count only the gap since the last login page.
            // This never changes the original five-minute session deadline.
            lastLoginPage = Date.now();
            if (failures >= 3) return retry('未收到完整登录画面。请检查 NAS 浏览器服务版本并重新连接。');
            if (!this.screenOpen) {
              started = Date.now();
              connected = false;
              liveMode = '';
              this.screenOpen = true;
              dlg.classList.add('fn-tg-scanning');
              const display = node('div','','display');
              const frame = node('canvas');
              display.append(node('span','正在加载官方登录页…'),frame);
              hint = node('p','','hint');
              pad = node('div','','pad');
              keyboardReady(pad,false);
              pad.setAttribute('inputmode','text');
              pad.setAttribute('role','textbox');
              pad.setAttribute('aria-label','键盘和粘贴区，输入到 Telegram 当前选中的位置');
              pad.setAttribute('autocapitalize','off');
              pad.setAttribute('autocorrect','off');
              pad.spellcheck = false;
              this.stopDisplay = loginDisplay(frame, () => {
                if (!active()) return;
                // A login transition also closes the stream. Recheck the
                // authenticated stage before deciding whether to retry.
                this.screenOpen = false;
                connected = false;
                failures++;
              },pad,mode=>{
                if (active() && this.screenOpen) guide(liveMode = mode);
              });
              this.body.replaceChildren(hint,display,pad,
                node('small','web.telegram.org/k/ · 登录会话保留在 NAS。请勿分享登录画面。'));
            }
            if (!liveMode) guide(state.mode);
            if (state.playing && this.body.querySelector('canvas[data-ready]')) {
              connected = true;
              failures = 0;
            }
            if (!connected && Date.now() - started > 14000)
              return retry('登录画面没有连上。请重新连接，或检查浏览器是否支持 WebSocket。');
          } else {
            this.closeScreen();
            dlg.classList.remove('fn-tg-scanning');
            if (state.login === 'authorized') {
              const result = await call('status');
              if (!active()) return;
              if (result.direct && result.login === 'authorized') {
                if (result.state === 'web') this.webLinked(result);
                else this.enableReader();
                return;
              }
            } else if (state.login === 'password') {
              this.body.replaceChildren(node('strong','扫码成功，需要两步验证'),
                node('p','请在 NAS 浏览器里的 Telegram 官方网页输入两步验证密码，完成后这里会自动更新。'),
                this.webDesktop(),node('small','请勿把 Telegram 密码发给他人。'));
            } else if (Date.now() - lastLoginPage > 45000) {
              return retry(state.login === 'offline' ? accountMessage('web_offline') :
                '未检测到可见的官方登录页。请确认 NAS 浏览器没有被其他窗口遮挡，且能连接 Telegram。');
            } else {
              this.body.replaceChildren(node('p',state.login === 'offline' ?
                '正在等待 NAS 浏览器连接…' : '正在等待 Telegram 官方登录页面…'));
            }
          }
          this.timer = setTimeout(refresh, state.login === 'password' ? 2500 : 1350);
        } catch (e) {
          if (!active()) return;
          if (e.message === 'expired' && Date.now() < until && failures < 3) {
            // A short gap in the official page's auth transition invalidates
            // its old input key. Never replay the prior click or keystroke.
            this.stopDisplay?.();
            this.stopDisplay = null;
            this.screenOpen = false;
            failures++;
            this.timer = setTimeout(refresh,350);
          } else retry(e.message === 'expired' ? '登录画面已超时，请重新连接。' : accountMessage(e.message));
        }
      };
      this.timer = setTimeout(refresh,0);
    }
    enableReader() {
      const dlg = this.dialog;
      const confirm = button('启用频道读取',async () => {
        confirm.disabled = true;
        try {
          const status = await call('web-direct',{consent:true});
          clearSearch();
          changes?.postMessage('linked');
          if (this.dialog === dlg && dlg.open) this.webLinked(status);
        } catch (e) { this.note.textContent = accountMessage(e.message); confirm.disabled = false; }
      },true);
      this.body.replaceChildren(node('strong','Telegram 已在 NAS 上登录'),
        node('p','启用后，仅为当前管理员读取已启用且没有公开预览的频道。每页最多 40 条原帖，打开频道可能会标记已读。'),
        confirm,button('暂不启用',()=>dlg.close()));
    }
    webSetup(status) {
      const download = node('a', '下载配套服务 ZIP ↓');
      download.href = '/_CloudSaver/telegram/browser.zip';
      download.download = 'CloudSaver-Telegram-Web.zip';
      const first = node('details', '', 'step');
      first.append(node('summary','高级设置 · 首次部署 NAS 浏览器'),node('p',
        '仅在 NAS 尚未安装配套服务时需要。按 README 在飞牛 Docker 中部署。同机注册后可直接在这里扫码。'),download);
      const second = node('div', '', 'step');
      const consent = node('label', '', 'consent');
      const agree = node('input');
      agree.type = 'checkbox';
      consent.append(agree, node('span','仅为我的管理员账号读取已启用且没有公开预览的频道。打开频道可能标记已读，建议使用专用账号。'));
      const start = button(status.state === 'web_pairing' ? '重新生成配对码' : '生成配对码', async () => {
        start.disabled = true;
        const dlg = this.dialog;
        this.note.textContent = '';
        try {
          const data = await call('web-pair',{consent:agree.checked});
          if (!dlg.open || this.dialog !== dlg) return;
          this.webCode(data);
        } catch (err) {
          this.note.textContent = accountMessage(err.message);
          start.disabled = false;
        }
      }, true);
      start.disabled = true;
      agree.onchange = () => { start.disabled = !agree.checked; };
      second.append(node('strong','配对后在官方网页扫码'),consent,start);
      if (status.state === 'web_pairing') second.append(button('取消已有配对码',async () => {
        try { await call('web-cancel'); this.dialog.close(); }
        catch (e) { this.note.textContent = accountMessage(e.message); }
      }));
      this.body.replaceChildren(node('p','未检测到同机注册的浏览器。已自行安装的旧版服务可手动配对。'),
        second,first,node('small','无需 API ID 或 API Hash。登录会话留在 NAS 浏览器，电脑关机后请保持容器运行。'));
    }
    webCode(data) {
      const dlg = this.dialog;
      const code = node('output',data.code.match(/.{4}/g).join(' '),'code');
      const remain = node('small');
      const deadline = Date.now() + data.seconds * 1000;
      this.pairCode = data.code;
      const cancel = button('取消配对',()=>dlg.close());
      this.body.replaceChildren(node('p','在 NAS 浏览器的 CloudSaver 扩展中输入以下配对码。请勿将它发给他人。'),
        code,remain,this.webDesktop(),cancel);
      const check = async () => {
        if (!dlg.open || this.dialog !== dlg || this.pairCode !== data.code) return;
        const seconds = Math.max(0,Math.ceil((deadline - Date.now())/1000));
        remain.textContent = '等待浏览器连接 · ' + Math.floor(seconds/60) + ' 分 ' + (seconds%60) + ' 秒后失效';
        let current;
        try { current = await call('status'); } catch { /* Retry until local expiry. */ }
        if (!dlg.open || this.dialog !== dlg || this.pairCode !== data.code) return;
        if (current?.state === 'web') {
          this.pairCode = '';
          clearSearch();
          changes?.postMessage('linked');
          this.webLinked(current);
        } else if (!seconds || (current && current.state !== 'web_pairing')) {
          this.pairCode = '';
          this.webSetup({state:'idle'});
          this.note.textContent = '配对码已失效，请重新生成。';
        } else this.timer = setTimeout(check,2100);
      };
      this.timer = setTimeout(check,0);
    }
    confirmUnlink(status, cancel) {
      const confirm = button(status.direct ? '确认停用' : '确认解除配对', async () => {
        confirm.disabled = true;
        try {
          await call('web-unlink');
          clearSearch();
          changes?.postMessage('logout');
          window.location.reload();
        } catch (e) { this.note.textContent = accountMessage(e.message); confirm.disabled = false; }
      },true);
      this.body.replaceChildren(node('p','将停止 CloudSaver 读取频道。Telegram 网页中的登录会话和原有搜索频道会保留。'),
        confirm,button('返回',cancel));
    }
    webLinked(status) {
      const unlink = button('解除配对', () => this.confirmUnlink(status, () => this.webLinked(status)));
      if (status.direct) {
        unlink.textContent = '停用频道读取';
        this.body.replaceChildren(node('strong','已启用 Telegram Web 频道读取'),
          node('p','回到「资源搜索」刷新「最新资源」。普通频道继续使用公开网页，没有公开预览时才会使用 NAS 中的登录会话。'),
          node('small','若要退出 Telegram，请在手机「设置 → 设备」中结束这台 NAS 的会话。'),
          button('完成',()=>this.dialog.close(),true),unlink);
        return;
      }
      this.body.replaceChildren(node('strong',status.online ? 'NAS 浏览器已配对' : '已配对，等待浏览器上线'),
        node('p','在 NAS 浏览器中打开 Telegram Web，使用手机 Telegram「设置 → 设备 → 连接桌面设备」扫码。已经登录可跳过。'),
        this.webDesktop(),node('p','回到「资源搜索」刷新「最新资源」。每个频道先读取最多 40 条原帖，点击「加载更多」查看更早的帖子。'),
        node('small','浏览器在线仅表示已连接。要退出 Telegram，请在官方网页或手机「设备」中结束该会话。'),
        button('完成',()=>this.dialog.close(),true),unlink);
    }
    form() {
      const form = node('form');
      const [idLabel, id] = field('API ID', 'text', 10);
      id.inputMode = 'numeric';
      id.pattern = '[1-9][0-9]{0,9}';
      const [hashLabel, hash] = field('API Hash', 'password', 32);
      hash.pattern = '[A-Fa-f0-9]{32}';
      const help = node('p', '首次登录请使用自己的应用参数。');
      const link = node('a','前往 Telegram 申请 ↗');
      link.href = 'https://my.telegram.org/apps';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      help.append(link);
      const consent = node('label', '', 'consent');
      const agree = node('input');
      agree.type = 'checkbox';
      agree.required = true;
      consent.append(agree, node('span','我同意在本机保存 Telegram 用户会话，仅在已启用频道无公开预览时读取消息。用户会话权限较广，建议使用专用账号。'));
      const submit = node('button','生成登录二维码','primary');
      submit.type = 'submit';
      form.append(help, idLabel, hashLabel, consent, submit);
      this.body.replaceChildren(form, node('small','由非官方客户端通过 Telegram API 连接。不会自动入群或发送消息。'));
      form.onsubmit = async e => {
        e.preventDefault();
        if (submit.disabled) return;
        submit.disabled = true;
        this.note.textContent = '';
        const dlg = this.dialog;
        try {
          const pending = call('start',{apiId:id.value.trim(),apiHash:hash.value.trim(),consent:agree.checked});
          hash.value = '';
          const answer = await pending;
          if (this.dialog !== dlg || !dlg.open) {
            call('cancel',{key:answer.key}).catch(() => {});
            return;
          }
          this.key = answer.key;
          this.step = '';
          this.poll();
        } catch (error) {
          this.note.textContent = accountMessage(error.message);
          submit.disabled = false;
        }
      };
    }
    done(message) {
      this.note.textContent = '';
      this.key = '';
      clearTimeout(this.timer);
      this.body.replaceChildren(node('p', message), button('完成', () => this.dialog.close(), true));
    }
    twoFactor(key) {
      const form = node('form');
      const [label, input] = field('Telegram 两步验证密码','password',256);
      input.autocomplete = 'off';
      const confirm = node('button','确认登录','primary');
      confirm.type = 'submit';
      form.append(node('p','扫码已确认。两步验证密码仅用于本次验证，不会保存。'), label, confirm);
      form.onsubmit = async e => {
        e.preventDefault();
        if (confirm.disabled) return;
        confirm.disabled = true;
        try {
          const submitted = call('password',{key,password:input.value});
          input.value = '';
          await submitted;
          if (key === this.key) {
            this.step = '';
            this.note.textContent = '';
            this.poll();
          }
        } catch (error) { this.note.textContent = accountMessage(error.message); confirm.disabled = false; }
      };
      this.body.replaceChildren(form);
      input.focus();
    }
    async poll() {
      const key = this.key;
      clearTimeout(this.timer);
      try {
        const ans = await call('poll',{key});
        if (key !== this.key || !this.dialog.open) return;
        if (ans.state === 'linked') {
          clearSearch();
          this.done('已绑定。回到「资源搜索」刷新「最新资源」，无公开预览的频道将尝试通过此账号读取。');
          return;
        }
        if (ans.state === 'idle' || ans.state === 'busy') throw new Error(ans.error || 'expired');
        this.note.textContent = ans.error ? accountMessage(ans.error) : '';
        if (this.step !== ans.state) {
          this.step = ans.state;
          if (ans.state === 'password') this.twoFactor(key);
          if (ans.state === 'connecting') this.body.replaceChildren(node('p','正在连接 Telegram…'));
          if (ans.state === 'scan') {
            this.qr = node('img', '', 'qr');
            this.qr.alt = 'Telegram 登录二维码';
            this.body.replaceChildren(node('p','在手机 Telegram 中打开「设置 → 设备 → 连接桌面设备」，扫描下方二维码并确认。'),
              this.qr, node('small','二维码会自动刷新。请勿分享截图。'));
          }
        }
        if (ans.state === 'scan' && /^data:image\/png;base64,/.test(ans.image) && this.qr.src !== ans.image)
          this.qr.src = ans.image;
        this.timer = setTimeout(() => this.poll(), 1600);
      } catch (error) {
        if (key !== this.key) return;
        this.stop();
        this.form();
        this.note.textContent = accountMessage(error.message);
      }
    }
    stop() {
      clearTimeout(this.timer);
      this.closeScreen();
      if (this.pairCode) call('web-cancel',{code:this.pairCode}).catch(()=>{});
      this.pairCode = '';
      if (this.key) call('cancel',{key:this.key}).catch(() => {});
      this.key = '';
      this.qr?.removeAttribute('src');
      this.dialog?.querySelectorAll('input').forEach(el => { el.value = ''; });
    }
  }
  customElements.define('fn-telegram-binding', TelegramBinding);
}

function setupChannel() {
  class AccountSource extends HTMLElement {
    set group(value) {
      if (this.data === value) return;
      this.data = value;
      if (this.isConnected) this.watch();
    }
    connectedCallback() { this.watch(); }
    disconnectedCallback() { this.observer?.disconnect(); this.seen?.disconnect(); }
    watch() {
      if (!this.data) return;
      this.observer?.disconnect();
      // Paging remounts this source at the top while the user is at the
      // bottom. Web covers are already available in the NAS memory cache.
      if (this.data.fnChannel?.account?.source === 'web') { this.load(); return; }
      this.observer = new IntersectionObserver(entries => {
        if (!entries.some(e => e.isIntersecting)) return;
        this.observer.disconnect();
        this.load();
      });
      this.observer.observe(this);
    }
    async load() {
      const group = this.data;
      const key = group.fnChannel?.account?.handle;
      if (!key) return;
      const ads = group.fnChannel.account.source === 'web' ? null : call('sponsored',{key}).catch(() => null);
      const covers = new Map();
      for (const row of [...group.list, ...(group.fnChannel.posts || [])]) {
        if (!row.fnCover || row.image?.startsWith('data:')) continue;
        if (!covers.has(row.fnCover)) covers.set(row.fnCover, []);
        covers.get(row.fnCover).push(row);
      }
      const queue = [...covers];
      const worker = async () => {
        while (this.isConnected && this.data === group && queue.length) {
          const web = group.fnChannel.account.source === 'web';
          const batch = queue.splice(0, web ? 8 : 1);
          const keys = batch.map(([key]) => key);
          try {
            const result = web ? (await call('web-covers',{keys})).images :
              {[keys[0]]:(await call('cover',{key:keys[0]})).image};
            if (!this.isConnected || this.data !== group) return;
            for (const [ticket, rows] of batch) {
              const image = result?.[ticket];
              if (typeof image === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image))
                for (const row of rows) row.image = image;
            }
          } catch { /* The original post and links remain available. */ }
        }
      };
      for (let i=0; i<3; i++) worker();
      const result = await ads;
      if (!this.isConnected || this.data !== group || !result?.messages?.length) return;
      this.seen = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
          this.seen.unobserve(entry.target);
          call('view',{key:entry.target.adKey}).catch(() => {});
        }
      }, {threshold:0.5});
      for (const ad of result.messages) {
        const block = node('div', '', 'sponsor');
        block.adKey = ad.key;
        block.append(node('small', 'Telegram 赞助消息'), node('strong', ad.title), node('p', ad.text));
        if (ad.info) block.append(node('small', ad.info));
        if (/^https?:\/\/[^\s]+$/i.test(ad.url)) {
          const link = node('a', ad.button || '查看详情');
          link.href = ad.url;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.onclick = () => { call('click',{key:ad.key}).catch(() => {}); };
          block.append(link);
        }
        this.append(block);
        this.seen.observe(block);
      }
    }
  }
  customElements.define('fn-telegram-source', AccountSource);
}

if (typeof document !== 'undefined' && typeof customElements !== 'undefined') {
  const styles = node('link');
  styles.rel = 'stylesheet';
  styles.href = '/_CloudSaver/telegram_ui.css';
  document.head.append(styles);
  setupSettings();
  setupChannel();
}
