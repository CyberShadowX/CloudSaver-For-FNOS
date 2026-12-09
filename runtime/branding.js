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

  // First-run help on the upstream login page. Upstream defaults: the administrator code only
  // works while no administrator exists; later users need the code their administrator sets.
  const hints = {
    'pane-login': '首次使用？请点上方「注册/重置」创建账号，第一个管理员使用注册码 230713。',
    'pane-register': '第一个管理员使用注册码 230713（创建管理员后自动失效）；其他用户请使用管理员提供的注册码（默认 9527，可在「系统设置 → 注册码设置」修改或关闭注册）。',
  };
  const addHints = () => {
    for (const [pane, text] of Object.entries(hints)) {
      const form = document.querySelector(`#${pane} form`);
      if (!form || form.querySelector(':scope > .cloudsaver-register-hint')) continue;
      const hint = document.createElement('p');
      hint.className = 'cloudsaver-register-hint';
      hint.textContent = text;
      hint.style.cssText = 'margin:0 0 12px;font-size:12px;line-height:1.6;color:#606266;';
      form.insertBefore(hint, form.firstChild);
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
