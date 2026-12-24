'use strict';
const el = id => document.getElementById(id);
const form = document.querySelector('form');
const btn = form.querySelector('button');
function show(online) {
  el('pairing').hidden = online;
  el('connected').hidden = !online;
  el('one').toggleAttribute('aria-current',!online);
  el('two').toggleAttribute('aria-current',online);
  if (online) el('code').value = '';
}
async function status() {
  const state = await chrome.runtime.sendMessage({type:'state'}).catch(()=>null);
  if (state && !btn.disabled) show(state.online === true);
}
form.onsubmit = async event => {
  event.preventDefault();
  const code = el('code').value.toUpperCase().replace(/[\s-]/g,'');
  if (!/^[A-Z2-9]{12}$/.test(code)) {
    el('error').textContent = '请核对 12 位配对码。';
    return;
  }
  el('error').textContent = '';
  btn.disabled = true;
  btn.textContent = '正在连接…';
  const reply = await chrome.runtime.sendMessage({type:'pair',code}).catch(()=>null);
  btn.disabled = false;
  btn.textContent = '连接这台 NAS';
  if (reply?.status === 'ready') show(true);
  else el('error').textContent = reply?.status === 'denied' ? '配对码无效或已过期，请回到 CloudSaver 重新生成。' :
    '连接失败，请确认本机 CloudSaver 正在运行，Docker 网络能访问宿主机 8008 端口。';
};
status();
setInterval(status,4000);
