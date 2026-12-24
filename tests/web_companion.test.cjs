'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const {webcrypto} = require('node:crypto');
const nacl = require('../web-companion/extension/nacl-fast.min.js');
const loginJS = fs.readFileSync(require.resolve('../web-companion/extension/login.js'),'utf8');
const {readTelegramChannel} = require('../web-companion/extension/reader.js');
const worker = fs.readFileSync(require.resolve('../web-companion/extension/worker.js'),'utf8');
const uiModule = fs.readFileSync(require.resolve('../runtime/telegram_ui.mjs'),'utf8');

test('WebK sign-in stage excludes unknown editable steps and chats without reading their pixels',()=>{
  const stage=worker.slice(worker.indexOf('function loginStage('),worker.indexOf('async function reportStage'));
  const detect=({password=false,login=true,canvas=true,origin='https://web.telegram.org',hash='',size=240,control='',editor=false}={})=>{
    const element={contains:other=>other===element,matches:s=>editor && s.startsWith('input'),getBoundingClientRect:()=>({x:100,y:30,left:100,top:30,bottom:30+size,right:100+size,width:size,height:size})};
    const document={visibilityState:'visible',body:{classList:{contains:()=>false}},elementFromPoint:()=>element,
      querySelectorAll:sel=>{
        if(sel==='#auth-pages')return login?[element]:[];
        if(sel==='#auth-pages canvas')return canvas?[element]:[];
        if(sel.includes('password'))return password?[element]:[];
        if(control && sel.includes(control))return [element];
        if(sel.includes('#column-left'))return login?[]:[element];
        return [];
      }};
    return vm.runInNewContext(stage+'\nloginStage()',{
      document,location:{origin,hash,pathname:'/k/'},getComputedStyle:()=>({visibility:'visible'}),
      innerWidth:800,innerHeight:660,
    });
  };
  assert.equal(detect(),'login');
  assert.equal(detect({password:true}),'password');
  for(const control of ['input:not','textarea','contenteditable','#column-left','#column-center'])
    assert.equal(detect({control}),'loading');
  assert.equal(detect({size:28}),'loading');
  assert.equal(detect({canvas:false}),'loading');
  assert.equal(detect({origin:'https://example.org'}),'loading');
  assert.equal(detect({hash:'#@another'}),'loading');
  assert.equal(detect({login:false}),'authorized');
  assert.equal(detect({canvas:false,control:'input:not',editor:true}),'entry');
  assert.equal(detect({canvas:false,control:'input:not',editor:true,hash:'#@someone'}),'loading');
});

function interactiveFixture(canPaste=true){
  const requested=[],edited=[],packets=[],focus=[],events=[];
  const field={matches:s=>!s.includes('combobox'),disabled:false,readOnly:false,contains:t=>t===field,
    dispatchEvent:e=>{events.push(e);return true;},
    addEventListener:(type,fn)=>{field[type]=fn;},removeEventListener:type=>{delete field[type];},
    closest:s=>s.startsWith('input:not')?field:null,focus:()=>focus.push(1),click:()=>requested.push('tap'),
    getBoundingClientRect:()=>({left:10,top:10,right:110,bottom:50,width:100,height:40}),
    get value(){throw Error('must not inspect a value')}};
  const auth={getBoundingClientRect:field.getBoundingClientRect,contains:t=>t===field||t===doc.activeElement,querySelectorAll:()=>[field]};
  const doc={visibilityState:'visible',hasFocus:()=>true,querySelectorAll:s=>s==='#auth-pages'?[auth]:[],
    activeElement:field,elementFromPoint:(x,y)=>{requested.push([x,y]);return field;},
    execCommand:(k,show,value)=>edited.push([k,value])};
  const win={}; win.top=win;
  class FakeEvent {constructor(type,opts){Object.assign(this,opts,{type});}}
  const isolated=vm.createContext({document:doc,window:win,devicePixelRatio:1,nacl,innerWidth:800,
    MouseEvent:FakeEvent,KeyboardEvent:FakeEvent,
    innerHeight:690,outerWidth:800,outerHeight:780,screenX:0,screenY:0,
    location:{href:'https://web.telegram.org/k/'},getComputedStyle:()=>({visibility:'visible'}),
    setTimeout:()=>1,clearTimeout(){},TextDecoder,atob,Uint8Array});
  vm.runInContext(loginJS,isolated);
  const id='A'.repeat(32);
  const {key,rect}=isolated.csBeginLogin(id);
  assert.deepEqual([...rect],[0,90,800,690]);
  const elem=()=>({listeners:{},dataset:{},addEventListener(type,fn,{signal}){
    if (!this.signal) {
      this.signal=signal;
      signal.addEventListener('abort',()=>{this.listeners={};},{once:true});
    }
    assert.equal(this.signal,signal);
    if (!signal.aborted) this.listeners[type]=fn;
  },
    getBoundingClientRect:()=>({left:20,top:40,width:400,height:345}),focus(){local.activeElement=this;},
    setAttribute(){},removeAttribute(){},replaceChildren(){},isConnected:true,closest:()=>({})});
  const canvas=elem(),pad=elem(),local={visibilityState:'visible',activeElement:canvas};
  const ws={readyState:1,send:packet=>packets.push(Buffer.from(packet).toString('base64'))};
  const control=uiModule.slice(uiModule.indexOf('function connectInput('),uiModule.indexOf('function loginDisplay('));
  const detach=vm.runInNewContext(control+'\nconnectInput(ws,canvas,pad,key,rect,canPaste)',{
    csBox:nacl,Uint8Array,TextEncoder,AbortController,performance,document:local,
    WebSocket:{OPEN:1},ws,canvas,pad,key,rect,canPaste});
  const send=(event,extra={},target=canvas)=>target.listeners[event]?.({isTrusted:true,preventDefault(){},...extra});
  const apply=(i,t=id)=>isolated.csLoginEvent(t,packets[i]);
  return {send,packets,requested,apply,focus,edited,detach,isolated,local,doc,field,pad,canvas,id,events};
}
test('scaled remote login supports taps, keyboard and editing without returning field data',()=>{
  const s=interactiveFixture();
  s.send('click',{button:0,clientX:220,clientY:340});
  s.send('keydown',{key:'+'});
  s.send('keydown',{key:'9'});
  s.send('keydown',{key:'Backspace'});
  s.pad.focus();
  s.send('beforeinput',{inputType:'insertText',data:'字'},s.pad);
  assert.equal(s.packets.length,5);
  assert.ok(s.packets.every(b=>Buffer.from(b,'base64').length===200));
  s.apply(0);
  assert.deepEqual(s.requested,[[400,600],'tap']);
  assert.equal(s.focus.length,1);
  for(let i=1;i<5;i++)s.apply(i);
  assert.deepEqual(s.edited,[['insertText','+'],['insertText','9'],['delete',undefined],['insertText','字']]);
  assert.deepEqual(s.events.map(e=>[e.type,e.buttons,e.clientX,e.clientY]),
    [['mousedown',1,400,600],['mouseup',0,400,600]]);
  s.detach();
  assert.equal(Object.keys(s.canvas.listeners).length,0);
  assert.equal(Object.keys(s.pad.listeners).length,0);
});
test('older companion keeps typing but cannot receive paste',()=>{
  const s=interactiveFixture(false);
  s.canvas.dataset.ready='true';
  s.pad.dataset.mode='entry';
  assert.equal(s.pad.dataset.legacy,'true');
  s.send('click',{button:0,clientX:45,clientY:55});s.apply(0);
  s.send('paste',{clipboardData:{getData:()=>assert.fail('legacy clipboard read')}});
  s.send('keydown',{key:'u'});s.apply(1);
  assert.deepEqual(s.edited,[['insertText','u']]);
  s.detach();
});
test('native paste reaches the focused login field as one sealed edit, without submission or clipboard sync',()=>{
  const s=interactiveFixture();
  s.canvas.dataset.ready='true';
  s.pad.dataset.mode='entry';
  let reads=0;
  const value='+'+'12345'.repeat(10);
  const paste={clipboardData:{getData:type=>{
    assert.equal(type,'text/plain');reads++;return value+'\r\n';
  }}};
  s.send('click',{button:0,clientX:45,clientY:55});s.apply(0);
  s.send('keydown',{ctrlKey:true,key:'v'});
  assert.equal(s.local.activeElement,s.pad);
  s.send('paste',paste,s.pad);
  s.send('beforeinput',{inputType:'insertFromPaste',data:value},s.pad);
  assert.equal(reads,1);
  assert.equal(s.packets.length,2);
  assert.equal(Buffer.from(s.packets[1],'base64').length,200);
  assert.ok(!s.packets[1].includes(value));
  s.apply(1);
  assert.deepEqual(s.edited,[['insertText',value]]);
  s.canvas.focus();
  s.field.type='password';
  s.pad.dataset.mode='password';
  s.send('click',{button:0,clientX:45,clientY:55});s.apply(2);
  s.send('paste',{clipboardData:{getData:()=> '  模拟文字 & Example  '}});
  s.apply(3);
  assert.deepEqual(s.edited[1],['insertText','  模拟文字 & Example  ']);
  assert.ok(!s.events.some(e=>e.type==='keydown'));
  s.detach();
  s.isolated.csEndLogin(s.id);
  assert.equal(s.field.blur,undefined);
});
test('late paste cannot reach a different field, a re-focused field or a field that changed type',()=>{
  for(const action of ['changed','blur','newField','unexpectedMode','nonEditor']){
    const s=interactiveFixture();
    s.canvas.dataset.ready='true';
    s.pad.dataset.mode=action==='unexpectedMode'?'entry':'password';
    s.field.type='password';
    s.send('click',{button:0,clientX:45,clientY:55});s.apply(0);
    if(action==='nonEditor'){
      s.field.closest=()=>null;
      s.send('click',{button:0,clientX:45,clientY:55});s.apply(1);
    }
    s.send('paste',{clipboardData:{getData:()=> 'fixture text'}});
    if(action==='changed')s.field.type='text';
    if(action==='blur')s.field.blur();
    if(action==='newField'){
      const other=Object.create(s.field);
      other.type='text';
      other.contains=t=>t===other;
      s.doc.activeElement=other;
      s.doc.elementFromPoint=()=>other;
    }
    assert.equal(s.apply(s.packets.length-1),true);
    assert.equal(s.edited.length,0,action);
    s.detach();
  }
});
test('paste never reads the clipboard on QR, hidden, unfocused, untrusted or disconnected views',()=>{
  const s=interactiveFixture();
  let reads=0;
  const paste={clipboardData:{getData(){reads++;return 'example';}}};
  s.pad.dataset.mode='entry';
  s.send('paste',paste);
  s.canvas.dataset.ready='true';
  s.send('paste',{...paste,isTrusted:false});
  s.pad.dataset.mode='qr';s.send('paste',paste);
  s.pad.dataset.mode='entry';s.pad.hidden=true;s.send('paste',paste);
  s.pad.hidden=false;s.canvas.hidden=true;s.send('paste',paste);
  s.canvas.hidden=false;s.local.visibilityState='hidden';s.send('paste',paste);
  s.local.visibilityState='visible';s.local.activeElement={};s.send('paste',paste);
  s.canvas.focus();s.canvas.isConnected=false;s.send('paste',paste);
  s.canvas.isConnected=true;
  s.send('paste',paste);
  assert.match(s.pad.dataset.feedback,/先点选/);
  s.send('click',{button:0,clientX:45,clientY:55});s.apply(0);
  for(const text of ['','one\ntwo','a\tb','a\u2028b','a'.repeat(97),'汉'.repeat(48)]){
    s.send('paste',{clipboardData:{getData:()=>text}});
    assert.ok(s.pad.dataset.feedback);
    assert.ok(!s.pad.dataset.feedback.includes('one'));
  }
  s.detach();s.send('paste',paste);
  assert.equal(reads,0);
  assert.equal(s.packets.length,1);
  assert.doesNotMatch(uiModule,/navigator\.clipboard|clipboardData\.setData/);
});
test('country picker receives its own press and filter notifications without exposing key text',()=>{
  const s=interactiveFixture();
  s.field.matches=()=>true;
  s.send('click',{button:0,clientX:30,clientY:50});s.apply(0);
  s.send('keydown',{key:'j'});s.apply(1);
  s.send('keydown',{key:'Backspace'});s.apply(2);
  assert.deepEqual(s.events.map(e=>e.type),['mousedown','mouseup','keyup','keyup']);
  assert.ok(s.events.every(e=>e.bubbles));
  assert.ok(s.events.slice(2).every(e=>e.key==='Unidentified'));
  s.detach();
});
test('dismissing a country list cannot click through to a newly exposed button or chat',()=>{
  const s=interactiveFixture();
  let downs=0;
  s.field.dispatchEvent=e=>{
    assert.equal(e.type,'mousedown');downs++;
    s.doc.elementFromPoint=()=>({click(){assert.fail('click went through popup')}});
    s.isolated.location.href='https://web.telegram.org/k/#@someone';
    return true;
  };
  s.send('click',{button:0,clientX:30,clientY:50});s.apply(0);
  assert.equal(downs,1);
  assert.equal(s.focus.length,0);
  assert.deepEqual(s.requested,[[20,20]]);
  s.detach();
});
test('input is scoped to a single current login, document, focused control and sender',()=>{
  const s=interactiveFixture();
  for (const event of [{key:'a',isTrusted:false},{key:'L',ctrlKey:true},{key:'Tab'},{key:'F12'}]) s.send('keydown',event);
  s.local.activeElement={};
  s.send('keydown',{key:'9'});
  assert.equal(s.packets.length,0);
  s.canvas.focus();
  s.send('keydown',{key:'8'});
  s.apply(0,'B'.repeat(32));
  const foreign=interactiveFixture();
  foreign.isolated.csLoginEvent(foreign.id,s.packets[0]);
  assert.equal(foreign.edited.length,0);
  assert.equal(s.edited.length,0);
  s.apply(0);
  s.apply(0);
  assert.equal(s.edited.length,1);
  s.send('keydown',{key:'7'});
  s.isolated.location.href='https://web.telegram.org/k/#@someone';
  s.apply(1);
  s.isolated.location.href='https://web.telegram.org/k/';
  s.apply(1);
  assert.equal(s.edited.length,1);
  s.detach();foreign.detach();
});
test('out-of-frame taps, links, overlaid editors and unfocused windows are never operated',()=>{
  const s=interactiveFixture();
  s.send('click',{button:0,clientX:14,clientY:50});s.apply(0);
  assert.equal(s.requested.length,0);
  s.send('click',{button:0,clientX:50,clientY:50});
  s.field.closest=()=>({});s.apply(1);
  assert.deepEqual(s.requested,[[60,20]]);
  s.doc.elementFromPoint=()=>({});
  s.send('keydown',{key:'1'});s.apply(2);
  s.doc.hasFocus=()=>false;
  s.send('keydown',{key:'2'});s.apply(3);
  assert.equal(s.edited.length,0);
  assert.equal(s.isolated.csBeginLogin(s.id),null);
  s.detach();
});
test('fresh frame confirmation requires the same visible login surface and expires on a resize',()=>{
  const s=interactiveFixture();
  assert.equal(s.isolated.csLoginSurface(s.id),true);
  assert.equal(s.isolated.csLoginSurface('another'),false);
  s.isolated.innerHeight=660;
  assert.equal(s.isolated.csLoginSurface(s.id),false);
  s.isolated.innerHeight=690;
  assert.equal(s.isolated.csLoginSurface(s.id),false);
  s.detach();
});

test('view-only display waits for every row and clears on close without enabling desktop input',async()=>{
  const source=uiModule.slice(uiModule.indexOf('function loginDisplay('),uiModule.indexOf('// Discard the in-memory'));
  let ws,frames=0,clears=0,closed=0;
  class Socket {
    constructor(url){ws=this;assert.equal(url,'ws://127.0.0.1:8008/_CloudSaver/telegram/screen/api/websockets');}
    close(){closed++;}
  }
  const canvas={dataset:{},removeAttribute(){delete this.dataset.ready;},
    getContext:()=>({clearRect(){clears++;},drawImage(){frames++;}})};
  const stop=vm.runInNewContext(source+'\nloginDisplay(canvas,fail)',{
    canvas,fail:()=>assert.fail('display error'),WebSocket:Socket,ArrayBuffer,Uint8Array,
    URL,location:{href:'http://127.0.0.1:8008/settings/search-channels'},Blob,
    createImageBitmap:async()=>({width:800,height:195,close(){}}),
  });
  const stripe=async y=>{
    ws.onmessage({data:Uint8Array.from([3,0,0,0,y>>8,y&255,255,216,255,1,255,217]).buffer});
    await new Promise(resolve=>setImmediate(resolve));
  };
  await stripe(0);await stripe(195);await stripe(390);
  assert.equal(canvas.hidden,true);
  await stripe(585);
  assert.equal(canvas.dataset.ready,'true');
  stop();
  await stripe(585);
  assert.equal(closed,1);
  assert.equal(frames,4);
  assert.equal(clears,2);
  assert.equal(canvas.hidden,true);
  assert.equal(canvas.dataset.ready,undefined);
});

test('touch input cannot accept local text while connecting, before a full frame or after failure',async()=>{
  const src=uiModule.slice(uiModule.indexOf('function connectInput('),uiModule.indexOf('// Discard the in-memory'));
  let ws,failures=0;
  class Socket{
    static OPEN=1;
    constructor(){ws=this;}
    close(){}
  }
  const pad={dataset:{mode:'entry'},replaceChildren(){this.empty=true;},addEventListener(){}};
  const canvas={dataset:{},removeAttribute(){delete this.dataset.ready;},setAttribute(){},addEventListener(){},
    parentElement:{style:{}},getContext:()=>({clearRect(){},drawImage(){}})};
  const open=()=>vm.runInNewContext(src+'\nloginDisplay(canvas,fail,pad)',{
    canvas,pad,fail:()=>failures++,csBox:nacl,AbortController,WebSocket:Socket,
    ArrayBuffer,Uint8Array,URL,location:{href:'http://127.0.0.1/'},Blob,
    createImageBitmap:async()=>({width:800,height:195,close(){}}),
  });
  for (let turn=0;turn<2;turn++){
    open();
    assert.equal(pad.contentEditable,'false');assert.equal(pad.hidden,true);
    ws.onmessage({data:JSON.stringify({key:'a'.repeat(64),rect:[0,90,800,690]})});
    for(const y of [0,195,390,585]){
      assert.equal(pad.contentEditable,'false');
      ws.onmessage({data:Uint8Array.from([3,0,0,0,y>>8,y&255,255,216,255,1,255,217]).buffer});
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.equal(canvas.height,690);
    assert.equal(pad.hidden,false);assert.equal(pad.contentEditable,'plaintext-only');
    pad.empty=false;
    ws.onclose();
    assert.equal(pad.hidden,true);assert.equal(pad.empty,true);assert.equal(pad.contentEditable,'false');
  }
  assert.equal(failures,2);
});

async function page(opts={}) {
  const location = {origin:'https://web.telegram.org', pathname:'/k/', hash:'#@news_feed', ...opts.location};
  const node = {getClientRects:()=>[{}],matches:()=>false};
  const header = {...node,textContent:opts.title || 'News (HD)',dataset:{peerId:'peer1'}};
  let offset = opts.window && opts.before && !opts.ignoreAnchor
    ? Math.max(0,Math.min(opts.count-opts.window,opts.count-opts.before-Math.floor(opts.window/2))) : 0;
  let jumped = false, scrolls = 0, due, displaced = false, revealed = false;
  const firstSeen = new Map();
  const scroll = {scrollHeight:2000,clientHeight:500,get scrollTop(){return due ? 0 : 1500;},
    getBoundingClientRect:()=>({top:100,bottom:600,height:500}),
    contains:item=>item.inList===true,
    set scrollTop(value) {
      if (value > 0 && value < 1500) revealed = true;
      if (value !== 0) return;
      scrolls++;
      if (opts.movePeer) header.dataset.peerId = 'other';
      if (opts.recenter && scrolls===1) { offset=0; return; }
      if (opts.window) due = clock + (opts.delay || 0);
    }};
  const chat = {...node, classList:{contains:s=>s==='is-go-down-visible' && opts.old && !jumped},
    querySelector(s) {
      if (s.includes('peer-title')) return header;
      if (s.includes('.bubbles-scrollable')) return opts.window && scroll;
      if (s.includes('button.bubbles-go-down')) return {...node,click(){jumped=true;},closest:s=>s==='.chat'?chat:null};
      if (s.includes('img.avatar-photo')) return opts.avatar?{...node,complete:true,naturalWidth:100,naturalHeight:100,
        closest:()=>({dataset:{peerId:opts.avatar}})}:null;
      return node;
    },
    querySelectorAll:()=>{
      if (clock >= due) {
        offset = Math.min(posts.length - opts.window,offset + opts.window - 1);
        due = undefined;
      }
      return opts.old&&!jumped&&!opts.before?posts.slice(0,2):opts.window?
        posts.slice(posts.length-offset-opts.window,posts.length-offset):posts;
    }};
  const profile = {
    querySelector:()=>({dataset:{peerId:opts.wrongPeer?'peer2':'peer1'}}),
    querySelectorAll:()=>[
      {querySelector:s=>s.includes('.qr')?null:{textContent:'t.me/news_feed'}},
      {querySelector:s=>s.includes('.qr')?node:{textContent:opts.username || 't.me/NEWS_FEED'}},
    ],
  };
  const document = {body:{classList:{contains:()=>opts.login}},
    querySelectorAll:s=>s.startsWith('#column-right')?(opts.missingProfile?[]:[profile]):[chat],
    createElement(tag) {
      assert.equal(tag,'canvas');
      return {getContext:()=>({drawImage:()=>{}}),toDataURL:()=> 'data:image/jpeg;base64,/9j/3P/Z'};
    }};
  const posts = Array.from({length:opts.count || 1},(_,i)=>{
    const post = {...node,closest:s=>s==='.chat'?chat:null,querySelector:()=>null,
      dataset:{mid:opts.mid||String(0x100000000+i+1),timestamp:'1740000000',peerId:opts.other?'peer2':'peer1'},
      querySelectorAll(s){
        if (s.includes('button.forward')) return opts.protected ? [] : [child];
        if (s.includes('img.media-photo') && opts.recenterLast && !displaced && i+1===opts.count-39) {
          displaced = true;
          offset = 0;
          return [];
        }
        if (s.includes('img.media-photo')) {
          if (!firstSeen.has(i)) firstSeen.set(i,clock);
          if (opts.cold && clock-firstSeen.get(i)<(i%8+1)*690) return [];
          if (opts.lazy && i===opts.count-3 && !revealed) return [];
          return opts.late && clock<3300 ? [] : [{...child,complete:true,naturalWidth:200,naturalHeight:300}];
        }
        if (s.includes('.attachment')) return [{...child,inList:!opts.detached,
          getBoundingClientRect:()=>({top:-340,bottom:-40,height:300})}];
        if (s.includes('anchor-url')) return [{...child,getAttribute:()=>'https://pan.quark.cn/s/Example',innerText:'资源'}];
        if (s.includes('reply-markup-button')) return [{...child,getAttribute:()=>'https://example.org/extra',innerText:'查看'}];
        if (s.includes('> .message')) return [{...child,cloneNode:()=>({textContent:'Title\nCaption',querySelectorAll:()=>[]})}];
        return [];
      }};
    const child={...node,closest:()=>post};
    return post;
  });
  let clock=opts.openMs || 0;
  const data = await vm.runInNewContext('('+readTelegramChannel.toString()+')(name,"News（HD）",before,limit,deadline)',{
    before:opts.before,limit:opts.limit,deadline:opts.deadline,
    location,document,name:opts.name||'news_feed',getComputedStyle:()=>({visibility:'visible'}),
    Date:{now:()=>clock},setTimeout:(f,ms)=>{clock+=ms;queueMicrotask(f);},TextEncoder,
  });
  return {...JSON.parse(JSON.stringify(data)),jumped,scrolls,displaced,revealed,elapsed:clock};
}

test('WebK preserves the 20-post default with a legacy host and retains original buttons',async()=>{
  const {rows} = await page({count:27});
  assert.equal(rows.length,20);
  assert.deepEqual(rows[0],{id:'27',timestamp:1740000000,text:'Title\nCaption',
    urls:[['资源','https://pan.quark.cn/s/Example']],buttons:[['查看','https://example.org/extra']],photo:'/9j/3P/Z'});
  assert.equal(rows.at(-1).id,'8');
  assert.equal((await page({mid:'32'})).rows[0].id,'32');
});
test('WebK returns to newest, collects overlapping windows, waits for images, and pages without gaps',async()=>{
  const opts={count:82,window:12,old:true,limit:40,late:true,avatar:'peer1'};
  const a=await page(opts);
  assert.equal(a.jumped,true);
  assert.equal(a.more,true);
  assert.ok(a.scrolls>0);
  assert.equal(a.avatar,'/9j/3P/Z');
  assert.equal(a.rows.filter(r=>r.photo).length,40);
  const b=await page({...opts,before:43,avatar:'other'});
  assert.equal(b.avatar,undefined);
  assert.equal(b.more,true);
  const c=await page({...opts,before:3});
  assert.equal(c.more,false);
  assert.deepEqual([...a.rows,...b.rows,...c.rows].map(r=>+r.id),Array.from({length:82},(_,i)=>82-i));
  assert.equal((await page({...opts,movePeer:true})).error,'web_mismatch');
  assert.equal((await page({...opts,limit:41})).error,'web_mismatch');
  assert.equal((await page({...opts,before:'bad'})).error,'web_mismatch');
});
test('a late highlight cannot drop the last thumbnail when all forty captions have arrived', async()=>{
  const result=await page({count:82,window:12,limit:40,recenterLast:true});
  assert.equal(result.displaced,true);
  assert.equal(result.rows.filter(r=>r.photo).length,40);
  assert.deepEqual(result.rows.map(r=>+r.id),Array.from({length:40},(_,i)=>82-i));
});
test('an active cold read can finish all forty pictures across five slow windows',async()=>{
  const result=await page({count:82,limit:40,window:9,delay:1150,cold:true});
  assert.deepEqual(result.rows.map(r=>+r.id),Array.from({length:40},(_,i)=>82-i));
  assert.equal(result.rows.filter(r=>r.photo).length,40);
  assert.ok(result.elapsed>24000 && result.elapsed<39000);
});
test('a deferred image can enter view only inside its own verified scroll container',async()=>{
  const opts={count:50,limit:40,window:9,lazy:true};
  const result=await page(opts);
  assert.equal(result.revealed,true);
  assert.equal(result.rows.filter(r=>r.photo).length,40);
  const detached=await page({...opts,detached:true});
  assert.equal(detached.revealed,false);
  assert.equal(detached.rows.filter(r=>r.photo).length,39);
  assert.equal(detached.rows.length,40);
});
test('a slow or stalled WebK page never masquerades as the end of the channel',async()=>{
  const opts={count:82,window:12,limit:40,delay:3100};
  const a=await page(opts), b=await page({...opts,before:71});
  assert.equal(a.rows.length,40);
  assert.equal(b.rows.length,40);
  assert.equal(b.rows[0].id,'70');
  const stalled=await page({...opts,delay:30000});
  assert.equal(stalled.rows.length,12);
  assert.ok(stalled.elapsed<8000);
  assert.equal(stalled.more,true);
  assert.equal((await page({...opts,delay:30000,before:71,ignoreAnchor:true})).error,'web_timeout');
});
test('slow channel pages open at the last actual id and reach the oldest message without rescanning history',async()=>{
  const all=[];
  let before=0;
  for(let i=0;i<4;i++){
    const batch=await page({count:82,window:12,limit:40,old:true,delay:3600,before,
      location:{hash:'#@news_feed'+(before?'?post='+before:'')}});
    assert.equal(batch.error,undefined);
    assert.equal(batch.jumped,!before);
    all.push(...batch.rows.map(r=>+r.id));
    if(!batch.more)break;
    before=all.at(-1);
  }
  assert.deepEqual(all,Array.from({length:82},(_,i)=>82-i));
  const deep=await page({count:2200,window:12,limit:40,before:64});
  assert.equal(deep.rows[0].id,'63');
  assert.ok(deep.scrolls<=4);
  const moved=await page({count:82,window:12,limit:40,before:62,recenter:true});
  assert.deepEqual(moved.rows.map(r=>+r.id),Array.from({length:40},(_,i)=>61-i));
  assert.equal((await page({count:82,window:12,limit:40,before:42,ignoreAnchor:true})).error,'web_timeout');
  assert.equal((await page({before:42,location:{hash:'#@news_feed?post=43'}})).error,'web_mismatch');
});
test('reader rejects other chats, wrong titles, mixed peers and missing permissions', async()=>{
  for (const opts of [{location:{origin:'https://other.example'}},{location:{pathname:'/a/'}},
      {location:{hash:'#@news_feed_more'}},{name:'../test'},{title:'Other'},{other:true},
      {username:'t.me/old_channel'},{username:'t.me/news_feed_extra'},{wrongPeer:true},{missingProfile:true}]) {
    assert.equal((await page(opts)).error,'web_mismatch');
  }
  assert.equal((await page({login:true})).error,'web_login');
  assert.equal((await page({protected:true})).error,'protected');
  assert.equal((await page({mid:String(0x200000000)})).error,'web_structure');
});

function service(opts={}) {
  let socket, target, heartbeat, now = 0;
  const stored={};
  const handlers={}, windows=[], removed=[], runs=[], sent=[];
  const on = name=>({addListener:fn=>{handlers[name]=fn;}});
  const ui = 'chrome-extension://fixture/connect.html';
  class WS {
    static OPEN=1;
    constructor(url){
      assert.equal(url,'ws://cloudsaver.internal:8008/_CloudSaver/telegram/browser-socket');
      this.readyState=1;
      socket=this;
      queueMicrotask(()=>this.onopen());
    }
    send(data){
      if(data==='ping') {
        if (!opts.lostPong) queueMicrotask(()=>this.onmessage({data:'pong'}));
        return;
      }
      const msg=JSON.parse(data);
      sent.push(msg);
      if(msg.type==='hello') queueMicrotask(()=>this.onmessage({data:JSON.stringify(
        opts.deny ? {type:'rejected',error:'web_denied'} : {type:'ready',input:opts.input})}));
    }
    close(){this.readyState=3;this.onclose();}
  }
  const chrome={
    runtime:{id:'fixture',getURL:()=>ui,onMessage:on('message'),onStartup:on('startup'),
      onInstalled:on('installed'),openOptionsPage:async()=>{}},
    storage:{local:{get:async()=>({...stored}), set:async a=>Object.assign(stored,a),remove:async k=>{delete stored[k];}}},
    action:{onClicked:on('click')},alarms:{create:()=>{},onAlarm:on('alarm')},
    windows:{getAll:async()=>opts.visible || [{id:3,type:'normal',focused:true}],
      create:async args=>{now+=opts.openMs||0;windows.push(args);target=args.url;return {id:100,tabs:[{id:50}]};}},
    tabs:{query:async()=>opts.wait || [{id:1,url:'https://web.telegram.org/k/',status:'complete'}],
      get:async id=>({id,windowId:100,url:opts.otherURL||target,status:'complete'}),
      remove:async id=>removed.push(id)},
    scripting:{executeScript:async args=>{runs.push(args);
      if(opts.execute)return opts.execute(args);
      return [{result:args.func.name==='loginStage' ? 'login' : {rows:[]}}];}},
  };
  const ctx=vm.createContext({chrome,WebSocket:WS,crypto:webcrypto,readTelegramChannel,
    ...(opts.device ? {fetch:async()=>({ok:true,json:async()=>({device:opts.device})})} : {}),
    Date:{now:()=>now},importScripts:()=>{},setInterval:fn=>{heartbeat=fn;return 1;},clearInterval(){},setTimeout,clearTimeout});
  vm.runInContext(worker,ctx);
  return {handlers,windows,removed,runs,sent,get socket(){return socket;},
    async tick(){now+=18000; heartbeat(); await new Promise(resolve=>setImmediate(resolve));},
    pair:()=>new Promise(resolve=>handlers.message({type:'pair',code:'ABCDEFGHJKLM'},
      {id:'fixture',url:ui},resolve)),async request(extra={}){
        await socket.onmessage({data:JSON.stringify({type:'read',ticket:'A'.repeat(32),channel:'news_feed',title:'Test',...extra})});
      }};
}
test('a missing frame, expired session or tab change revokes input and close cancels pending events',async()=>{
  let state='login', applied=0, accepted=true, doc='doc1';
  const opts={device:'3'.repeat(64),input:1,execute:async args=>{
    assert.equal(args.world,'ISOLATED');
    if(args.func?.name==='loginStage')return [{result:state,documentId:doc}];
    if(args.files)return [];
    if(args.args?.length===2){applied++;return [{result:accepted}];}
    return [{result:{key:'b'.repeat(64),rect:[0,90,800,690]}}];
  }};
  const s=service(opts);
  s.handlers.startup();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.sent.at(-1).mode,'qr');
  const emit=(type,id)=>s.socket.onmessage({data:JSON.stringify({type,ticket:id.repeat(32),box:'X'.repeat(268)})});
  try{
    await emit('login-open','A');
    assert.equal(s.sent.at(-1).type,'login-ready');
    await emit('login-input','A');
    assert.equal(applied,1);
    state='loading';
    await emit('login-input','A');
    assert.equal(s.sent.at(-1).type,'login-interrupted');
    state='entry';
    await emit('login-input','A');
    assert.equal(applied,1);
    await emit('login-open','B');
    doc='doc2';
    await emit('login-input','B');
    assert.equal(s.sent.at(-1).type,'login-interrupted');
    assert.equal(applied,1);
    await emit('login-open','C');
    accepted=false;
    await emit('login-input','C');
    assert.equal(s.sent.at(-1).type,'login-interrupted');
    assert.equal(applied,2);
    await emit('login-open','D');
    let release;
    opts.wait=new Promise(resolve=>{release=resolve;});
    const sent=emit('login-input','D');
    await new Promise(resolve=>setImmediate(resolve));
    await emit('login-close','D');
    release([{id:1,url:'https://web.telegram.org/k/',status:'complete'}]);
    await sent;
    assert.equal(applied,2);
  } finally {s.socket.close();}
});
test('only the original login document can acknowledge an outstanding frame',async()=>{
  const ticket='T'.repeat(32),frame='f'.repeat(24);
  let documentId='first',verified=0;
  const s=service({device:'1'.repeat(64),input:1,execute:async args=>{
    if(args.func?.name==='loginStage'){
      if(args.args?.length){assert.equal(args.args[0],ticket);verified++;}
      return [{result:'entry',documentId}];
    }
    if(args.files)return [];
    return [{result:{key:'d'.repeat(64),rect:[0,90,800,690]}}];
  }});
  s.handlers.startup();
  await new Promise(resolve=>setImmediate(resolve));
  const send=type=>s.socket.onmessage({data:JSON.stringify({type,ticket,frame})});
  try{
    await send('login-open');
    assert.equal(s.sent.at(-1).frameCheck,true);
    await send('login-check');
    assert.deepEqual(s.sent.at(-1),{type:'login-checked',ticket,frame,mode:'entry'});
    assert.equal(verified,1);
    documentId='replaced';
    await send('login-check');
    assert.equal(s.sent.at(-1).type,'login-interrupted');
    assert.equal(s.sent.filter(m=>m.type==='login-checked').length,1);
  } finally {s.socket.close();}
});
test('paired worker creates a dedicated official window, sanitizes routing and reconnects using its own key',async()=>{
  const s=service();
  assert.equal(s.handlers.message({type:'pair',code:'ABCDEFGHJKLM'}, {id:'fixture',url:'https://example.org/'},assert.fail),undefined);
  assert.equal((await s.pair()).status,'ready');
  await s.request({channel:'evil/../test'});
  assert.equal(s.windows.length,0);
  await s.request({url:'https://other.example'});
  assert.equal(s.windows[0].url,'https://web.telegram.org/k/#@news_feed');
  assert.equal(s.windows[0].focused,false);
  assert.equal(s.runs[0].world,'ISOLATED');
  assert.equal(s.runs[0].target.tabId,50);
  assert.equal(s.sent[1].type,'result');
  assert.deepEqual(s.removed,[50]);
  const initial=s.socket;
  initial.close();
  s.handlers.alarm({name:'reconnect'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.notEqual(initial,s.socket);
  assert.equal(s.sent.at(-1).device,s.sent[0].device);
  assert.equal(s.sent.at(-1).code,undefined);
  s.socket.close();
});
test('worker allows only a numeric history boundary for the requested username',async()=>{
  const s=service({otherURL:'https://web.telegram.org/k/#@news_feed'});
  await s.pair();
  for(const before of [-1,2147483648,'32',1.5])await s.request({before});
  assert.equal(s.windows.length,0);
  await s.request({before:32,limit:40});
  assert.equal(s.windows[0].url,'https://web.telegram.org/k/#@news_feed?post=32');
  assert.deepEqual([...s.runs[0].args].slice(0,4),['news_feed','Test',32,40]);
  assert.equal(s.runs[0].args[4],40800);
  assert.deepEqual(s.removed,[50]);
  s.socket.close();
});
test('a slow popup shares the same deadline as the reader and returns partial results before cancellation',async()=>{
  const opts={openMs:4000,execute:async({args})=>{
    const [, ,before,limit,deadline]=args;
    const result=await page({count:82,window:9,delay:2500,cold:true,openMs:opts.openMs,before,limit,deadline});
    return [{result}];
  }};
  const s=service(opts);
  await s.pair();
  try {
    await s.request({limit:40});
    const response=s.sent.at(-1);
    assert.equal(response.type,'result');
    assert.ok(response.elapsed>40000 && response.elapsed<41000);
    assert.ok(response.rows.length>=33 && response.rows.length<=40);
    assert.equal(response.more,true);
    assert.equal(response.rows[0].id,'82');
    assert.deepEqual(s.removed,[50]);
    opts.openMs=41000;
    await s.request({limit:40});
    assert.equal(s.sent.at(-1).error,'web_timeout');
    assert.equal(s.runs.length,1);
    assert.deepEqual(s.removed,[50,50]);
  } finally {s.socket.close();}
});
test('changing tabs cancels inspection without closing a different page',async()=>{
  const s=service({otherURL:'https://web.telegram.org/k/#@elsewhere'});
  await s.pair();
  await s.request();
  assert.equal(s.runs.length,0);
  assert.equal(s.removed.length,0);
  assert.equal(s.sent.at(-1).error,'web_mismatch');
  s.socket.close();
});

test('same-NAS device survives reconnect during a delayed tab check and hides nonexclusive windows',async()=>{
  let release;
  const opts={device:'1'.repeat(64),wait:new Promise(resolve=>{release=resolve;})};
  const s=service(opts);
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  s.handlers.startup();
  await tick();
  assert.deepEqual(s.sent[0],{type:'hello',device:opts.device,local:true});
  s.socket.close();
  delete opts.wait;
  s.handlers.alarm({name:'reconnect'});
  await tick();
  assert.deepEqual(s.sent.at(-1),{type:'login-state',state:'login'});
  release([]);
  await tick();
  assert.equal(s.sent.at(-1).state,'login');
  s.socket.close();
  opts.visible=[{id:3,type:'normal',focused:true},{id:8,type:'popup'}];
  s.handlers.alarm({name:'reconnect'});
  await tick();
  assert.deepEqual(s.sent.at(-1),{type:'login-state',state:'loading'});
  assert.equal((await s.pair()).status,'busy');
  s.socket.close();
});

test('failed re-pairing preserves the last accepted device',async()=>{
  const opts={}, s=service(opts);
  await s.pair();
  s.socket.close();
  opts.deny=true;
  assert.equal((await s.pair()).status,'denied');
  assert.notEqual(s.sent[0].device,s.sent.at(-1).device);
  opts.deny=false;
  s.handlers.alarm({name:'reconnect'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(s.sent[0].device,s.sent.at(-1).device);
  assert.equal(s.sent.at(-1).code,undefined);
  s.socket.close();
});

test('regular replies keep the session alive and lost replies force reconnect',async()=>{
  const opts={}, s=service(opts);
  await s.pair();
  const first=s.socket;
  for (let n=0;n<4;n++) await s.tick();
  assert.equal(s.socket,first);
  opts.lostPong=true;
  for (let n=0;n<3;n++) await s.tick();
  assert.equal(first.readyState,3);
  assert.notEqual(first,s.socket);
  assert.equal(s.sent[0].device,s.sent.at(-1).device);
  s.socket.close();
});

test('management waits for auto-renewed login and stops retrying non-admin sessions',async()=>{
  for (const renew of [false,true]) {
    const types = {}, timers = [];
    let calls=0, rendered=0;
    const ctx=vm.createContext({
      document:{head:{append(){}},createElement:()=>({})},
      customElements:{define:(name,type)=>{types[name]=type;}},
      HTMLElement:class{},localStorage:{getItem:()=> 'test'},
      fetch:async()=>({ok:++calls>1 && renew,json:async()=>({error:'admin'})}),
      setTimeout:fn=>{timers.push(fn);return 1;},clearTimeout(){},
    });
    vm.runInContext(uiModule.replace(/^export /gm,''),ctx);
    const binding=new types['fn-telegram-binding']();
    binding.isConnected=true;
    binding.row=()=>{rendered++;binding.hidden=false;};
    await binding.refresh();
    assert.equal(binding.hidden,true);
    assert.equal(rendered,0);
    while (timers.length && calls < 8) await timers.shift()();
    assert.equal(calls,renew?2:4);
    assert.equal(rendered,renew?1:0);
    assert.equal(binding.hidden,!renew);
    assert.equal(timers.length,0);
  }
});

test('switching login method after a long pause gets a new loading window, not a longer session', async()=>{
  const types={},queue=[],ops=[];
  let now=1000, page='entry', starts=0, stops=0;
  class El {
    constructor(){this.classList={add(){},remove(){}};this.children=[];this.dataset={};}
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    querySelector(){return !!starts;}
    setAttribute(){}
  }
  const ctx=vm.createContext({
    document:{head:new El(),createElement:()=>new El()},
    customElements:{define:(name,type)=>{types[name]=type;}},
    HTMLElement:El,Date:{now:()=>now},localStorage:{getItem:()=> 'test'},
    setTimeout:fn=>{queue.push(fn);return 1;},clearTimeout(){},
    fetch:async(url,payload)=>{
      const {op}=JSON.parse(payload.body);
      ops.push(op);
      return {ok:true,json:async()=>page==='loading'?{login:page}:
        {login:'login',mode:page,playing:op==='renew'}};
    },
    openStream:()=>{starts++;return ()=>{stops++};},
  });
  vm.runInContext(uiModule.replace(/^export /gm,'')+'\nloginDisplay=openStream;',ctx);
  const binding=new types['fn-telegram-binding']();
  Object.assign(binding,{isConnected:true,body:new El(),note:new El(),dialog:Object.assign(new El(),{open:true})});
  const tick=async(at,state)=>{now=at;page=state;assert.equal(queue.length,1);await queue.shift()();};
  await binding.directLogin();
  await tick(1000,'entry');
  await tick(91000,'entry');
  await tick(92000,'loading');
  assert.equal(stops,1);
  assert.equal(binding.screenOpen,false);
  assert.ok(!binding.body.children.some(x=>x.textContent==='重新连接'));
  await tick(115000,'loading');
  await tick(119000,'qr');
  assert.equal(starts,2);
  assert.equal(ops.at(-1),'interact');
  await tick(120000,'qr');
  await tick(302000,'qr');
  assert.equal(stops,2);
  assert.equal(queue.length,0);
  assert.ok(binding.body.children.some(x=>x.textContent==='重新连接'));
});

test('direct readers can be disabled before, during or after login with no deployment step',()=>{
  const types={};
  class El {
    constructor(tag){this.tag=tag;this.children=[];}
    append(...items){this.children.push(...items);}
    replaceChildren(...items){this.children=items;}
    buttons(){
      return this.tag==='button'?[this]:this.children.flatMap(c=>c.buttons());
    }
  }
  const ctx=vm.createContext({
    document:{head:new El(),createElement:tag=>new El(tag)},
    customElements:{define:(name,type)=>{types[name]=type;}},
    HTMLElement:El,setTimeout:()=>1,clearTimeout(){},
  });
  vm.runInContext(uiModule.replace(/^export /gm,''),ctx);
  for(const login of ['login','password','loading','offline','authorized']){
    const binding=new types['fn-telegram-binding']();
    const status={direct:true,canManage:true,state:'web',online:login!=='offline',login};
    binding.row(status);
    let revoke=false;
    binding.open=(linked,web,disable)=>{revoke=disable;};
    if(login==='authorized') {
      binding.body=new El();
      binding.confirmUnlink=()=>{revoke=true;};
      binding.webLinked(status);
    }
    (binding.body||binding).buttons().find(b=>b.textContent==='停用频道读取').onclick();
    assert.equal(revoke,true);
    assert.ok(!binding.buttons().some(b=>/下载|配对码/.test(b.textContent)));
  }
});
