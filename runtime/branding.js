(() => {
  'use strict';
  const originalNames = new Set(['Cloud Saver', 'CloudSaver', 'CloudSaver For FNOS']);
  const newName = 'CloudSaver';
  const upstreamLink = /^(https:\/\/github\.com\/jiangrui1994\/)cloudsaver(?=\/|[?#]|$)/i;
  const projectLink = /^(https:\/\/github\.com\/CyberShadowX\/)cloudsaver(?:-for-fnos)?(?=\/|[?#]|$)/i;
  let images = [];
  let headings = [];
  let links = [];

  const refresh = () => {
    for (const image of images) {
      const alt = image.getAttribute('alt');
      if (originalNames.has(alt)) {
        if (alt !== newName) image.setAttribute('alt', newName);
      } else if (alt && alt.endsWith(' Logo') && originalNames.has(alt.slice(0, -5))) {
        if (alt !== `${newName} Logo`) image.setAttribute('alt', `${newName} Logo`);
      }
    }
    for (const heading of headings) {
      if (originalNames.has(heading.textContent) && heading.textContent !== newName) heading.textContent = newName;
    }
    for (const link of links) {
      const href = link.getAttribute('href');
      if (href === null) continue;
      const normalized = href.replace(upstreamLink, '$1CloudSaver')
        .replace(projectLink, '$1CloudSaver-For-FNOS');
      if (normalized !== href) link.setAttribute('href', normalized);
    }
    if (originalNames.has(document.title) && document.title !== newName) document.title = newName;
  };

  // Accounts come from the fnOS install wizard; the upstream sign-up tab and its
  // registration codes are not used (the gateway also refuses the sign-up API).
  const loginHint = '请使用安装 CloudSaver 时在安装向导中设置的用户名和密码登录。'
    + '忘记密码可在飞牛「应用中心 → CloudSaver → 设置」中重设。';
  let accountMessage = '';
  let accountChecks = 0;
  let accountTimer = null;
  const checkAccount = () => {
    if (typeof fetch !== 'function' || accountChecks >= 40) return;
    accountChecks += 1;
    fetch('/_CloudSaver/account', {cache: 'no-store', credentials: 'same-origin'})
      .then((response) => (response.ok ? response.json() : null))
      .then((status) => {
        if (!status || typeof status.message !== 'string') return;
        accountMessage = status.message;
        addHints();
        if (status.state === 'pending' && accountTimer === null) {
          accountTimer = window.setTimeout(() => { accountTimer = null; checkAccount(); }, 3000);
        }
      })
      .catch(() => {});
  };
  const loginForms = () => {
    const forms = Array.from(document.querySelectorAll('#pane-login form'));
    if (!forms.length) {
      const mobile = document.querySelector('form.login__form');
      if (mobile) forms.push(mobile);
    }
    return forms;
  };
  const hideRegistration = () => {
    for (const tab of document.querySelectorAll('#tab-register, #pane-register')) {
      if (tab.style.display !== 'none') tab.style.display = 'none';
    }
    for (const tab of document.querySelectorAll('.van-tab')) {
      if (tab.textContent.trim() !== '注册') continue;
      if (tab.style.display !== 'none') tab.style.display = 'none';
      // Vant positions its underline for two tabs; with one tab left it would sit off-centre.
      const line = tab.parentElement && tab.parentElement.querySelector('.van-tabs__line');
      if (line && line.style.display !== 'none') line.style.display = 'none';
    }
  };
  const addHints = () => {
    hideRegistration();
    for (const form of loginForms()) {
      let hint = form.querySelector(':scope > .cloudsaver-login-hint');
      if (!hint) {
        hint = document.createElement('p');
        hint.className = 'cloudsaver-login-hint';
        hint.style.cssText = 'margin:0 0 12px;font-size:12px;line-height:1.6;color:#606266;';
        form.insertBefore(hint, form.firstChild);
        if (accountChecks === 0) checkAccount();
      }
      const text = accountMessage ? accountMessage + ' ' + loginHint : loginHint;
      if (hint.textContent !== text) hint.textContent = text;
      const warning = accountMessage && !accountMessage.startsWith('正在');
      hint.style.color = warning ? '#e6a23c' : '#606266';
    }
  };

  const observer = new MutationObserver(refresh);
  const discover = () => {
    addHints();
    observer.disconnect();
    images = Array.from(document.querySelectorAll('img.logo__image, img.login__logo'));
    const selected = new Set(document.querySelectorAll('h1.login__title'));
    for (const image of images) {
      if (!image.classList.contains('logo__image')) continue;
      const container = image.closest('div');
      const heading = container && container.querySelector(':scope > h1');
      if (heading) selected.add(heading);
    }
    headings = Array.from(selected);
    links = Array.from(document.querySelectorAll('a.github-link'));
    refresh();
    for (const image of images) {
      observer.observe(image, {attributes: true, attributeFilter: ['alt']});
    }
    for (const heading of headings) {
      observer.observe(heading, {childList: true, characterData: true, subtree: true});
    }
    for (const link of links) {
      observer.observe(link, {attributes: true, attributeFilter: ['href']});
    }
    const title = document.querySelector('title');
    if (title) observer.observe(title, {childList: true, characterData: true, subtree: true});
  };

  discover();
  // Selector-only discovery handles Vue route remounts. The observer watches
  // the fixed brand elements above, never the application/resource subtree.
  window.setInterval(discover, 1000);
})();
