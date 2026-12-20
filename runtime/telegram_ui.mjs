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
};
export const accountMessage = code => messages[code] || messages.unavailable;

async function call(action, body = {}) {
  const token = localStorage.getItem('token');
  if (!token) throw new Error('admin');
  const response = await fetch('/_CloudSaver/telegram/' + action, {
    method: 'POST', mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store',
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
    disconnectedCallback() { this.stop(); }
    async refresh() {
      try {
        const result = await call('status');
        if (this.isConnected) this.row(result);
      } catch (e) {
        if (this.isConnected && e.message !== 'admin') this.row({state:'idle',error:'unavailable'});
      }
    }
    row(result) {
      this.hidden = false;
      const linked = result.state === 'linked';
      const other = result.state === 'other';
      const panel = node('div', '', 'panel');
      const info = node('div', '', 'info');
      const heading = node('div', '', 'heading');
      heading.append(node('strong', 'Telegram 账号'), node('span',
        linked ? '已绑定' : other ? '其他管理员已绑定' : '可选', linked ? 'linked' : 'badge'));
      info.append(heading, node('p', linked ? '仅在已启用的频道没有公开预览时读取。请刷新「最新资源」查看。' :
        '优先使用公开网页。扫码后，可读取没有公开预览的频道。'));
      if (result.error) info.append(node('p', accountMessage(result.error), 'error'));
      panel.append(info);
      if (!other && result.canManage === true) {
        panel.append(button(linked ? '退出登录' : '扫码登录', () => this.open(linked), !linked));
      } else if (!other && result.canManage === false) {
        info.append(node('p', accountMessage('secure'), 'error'));
      }
      this.replaceChildren(panel);
    }
    open(linked) {
      if (this.dialog?.open) return;
      const dlg = this.dialog = node('dialog', '', 'dialog');
      dlg.setAttribute('aria-label',linked ? '退出 Telegram 登录' : 'Telegram 扫码登录');
      const header = node('div', '', 'head');
      const close = button('×', () => dlg.close());
      close.setAttribute('aria-label','关闭');
      header.append(node('h2',linked ? '退出 Telegram 登录' : 'Telegram 扫码登录'), close);
      this.body = node('div', '', 'body');
      this.note = node('p', '', 'error');
      this.note.setAttribute('role','status');
      dlg.append(header, this.body, this.note);
      dlg.onclose = () => { this.stop(); dlg.remove(); this.refresh(); };
      this.append(dlg);
      if (linked) {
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
      const ads = call('sponsored',{key}).catch(() => null);
      const covers = new Map();
      for (const row of [...group.list, ...(group.fnChannel.posts || [])]) {
        if (!row.fnCover || row.image?.startsWith('data:')) continue;
        if (!covers.has(row.fnCover)) covers.set(row.fnCover, []);
        covers.get(row.fnCover).push(row);
      }
      const queue = [...covers];
      const worker = async () => {
        while (this.isConnected && this.data === group && queue.length) {
          const [ticket, rows] = queue.shift();
          try {
            const ans = await call('cover',{key:ticket});
            if (/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(ans.image))
              for (const row of rows) row.image = ans.image;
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
