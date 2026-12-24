// Runs in Chromium's isolated world for a newly created official WebK tab.
// No Telegram storage, APIs, sign-in fields or session objects are accessed.
async function readTelegramChannel(channel, title, before = 0, limit = 20, deadline = Number.MAX_SAFE_INTEGER) {
  const issue = error => ({error});
  if (!/^[a-z0-9_]{1,32}$/.test(channel) || typeof title !== 'string' ||
      !title.trim() || title.length > 160 || !Number.isInteger(before) || before < 0 ||
      before > 2147483647 || !Number.isInteger(limit) || limit < 1 || limit > 40) return issue('web_mismatch');
  const site = () => location.origin === 'https://web.telegram.org' && location.pathname === '/k/';
  const channelHash = '#@' + channel;
  const route = () => site() && (location.hash.toLowerCase() === channelHash ||
    before > 0 && location.hash.toLowerCase() === channelHash + '?post=' + before);
  const visible = n => n && n.getClientRects().length > 0 && getComputedStyle(n).visibility === 'visible';
  const normalize = s => s.normalize('NFKC').replace(/[\s\u200b\ufe0f\u200e\u200f]/gu,'');
  // WebK loads the channel profile even when its sidebar is collapsed.
  // Compare the primary public link (the row with a QR button) with the
  // requested username. Never trust the URL hash, title or free-text bio alone.
  const sameChannel = peerId => {
    const profiles = [...document.querySelectorAll('#column-right .profile-container .profile-content')]
      .filter(p => p.querySelector('.profile-name .peer-title')?.dataset.peerId === peerId);
    if (profiles.length !== 1) return false;
    const rows = [...profiles[0].querySelectorAll('.row.row-with-icon')]
      .filter(row => row.querySelector('.row-right .btn-icon.qr'));
    return rows.length === 1 &&
      rows[0].querySelector('.row-title')?.textContent.trim().toLowerCase() === 't.me/' + channel;
  };
  const blocked = '.no-forwards,.is-protected,.protected-content,.no-copy,[data-noforwards="true"]';
  const own = (root, selector) => [...root.querySelectorAll(selector)].filter(n => n.closest('.bubble') === root);
  const links = nodes => {
    const items = [];
    for (const node of nodes) {
      const href = node.getAttribute('href') || '';
      if (!visible(node) || href.length > 2048 || !/^(?:https?:\/\/|tg:\/\/resolve\?)/i.test(href)) continue;
      items.push([node.innerText.trim().slice(0,64),href]);
      if (items.length === 24) break;
    }
    return items;
  };
  const thumbnail = image => {
    if (!visible(image) || !image.complete || !image.naturalWidth || !image.naturalHeight) return '';
    try {
      // Only resize a picture already rendered by Telegram, never follow a URL.
      const canvas = document.createElement('canvas');
      const ratio = Math.min(1,240 / image.naturalWidth,340 / image.naturalHeight);
      canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      let data = canvas.toDataURL('image/jpeg',0.76).split(',')[1];
      if (data?.length > 30000) data = canvas.toDataURL('image/jpeg',0.57).split(',')[1];
      return data?.length <= 65536 && data.startsWith('/9j/') ? data : '';
    } catch { return ''; }
  };
  function messageId(post) {
    let id = Number(post.dataset.mid);
    // WebK uses a 2^32 offset for channel-local ids. Reject temporary ids.
    if (id >= 0x100000000) id -= 0x100000000;
    return Number.isInteger(id) && id > 0 && id <= 2147483647 ? id : 0;
  }
  function extract(post) {
    const id = messageId(post);
    let timestamp = Number(post.dataset.timestamp);
    if (timestamp > 1e12) timestamp = Math.floor(timestamp / 1000);
    if (!id || !Number.isInteger(timestamp) ||
        timestamp <= 1300000000 || timestamp > 9999999999) return null;
    const body = own(post,'.bubble-content > .message')[0];
    if (post.querySelector('.spoiler,.spoiler-text,.is-spoiler,.media-spoiler')) return null;
    const copy = body?.cloneNode(true);
    copy?.querySelectorAll('.time,.reactions,.reply,.reply-message,script,style,button').forEach(n => n.remove());
    copy?.querySelectorAll('br').forEach(n => n.replaceWith('\n'));
    copy?.querySelectorAll('img.emoji').forEach(n => n.replaceWith(n.alt || ''));
    const text = (copy?.textContent || '').trim().slice(0,8192);
    const urls = links(own(post,'.bubble-content > .message a.anchor-url[href]'));
    const buttons = links(own(post,'.reply-markup a.reply-markup-button[href]'));
    if (!text && !buttons.length && !urls.length) return null;
    return {id:String(id),timestamp,text,urls,buttons};
  }
  // WebK mounts only a moving window of posts. Keep complete rows in this
  // invocation only, and verify the same peer before every read or scroll.
  const rows = new Map();
  const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
  const started = Date.now();
  // Keep the original navigation deadline. A cold channel can need five
  // consecutive batches of photos, so allow extra time only once positioned.
  if (!Number.isSafeInteger(deadline) || deadline <= started) return issue('web_timeout');
  const until = Math.min(deadline, started + (limit > 20 ? 39000 : 24000));
  const positionUntil = Math.min(until, started + 24000);
  let peer, chat, scroll, last = 'web_empty';
  function frame() {
    if (!site() || (peer && !route())) return issue('web_mismatch');
    if (document.body.classList.contains('has-auth-pages')) {
      if (peer || Date.now() - started > 1300) return issue('web_login');
      return null;
    }
    const roots = document.querySelectorAll('#column-center .chat.active');
    const root = roots.length === 1 ? roots[0] : null;
    const header = root?.querySelector('.topbar .peer-title');
    if (!route() || !visible(root) || !visible(header) || !header.dataset.peerId ||
        normalize(header.textContent) !== normalize(title) || !sameChannel(header.dataset.peerId)) {
      if (peer) return issue('web_mismatch');
      if (visible(header) || !route()) last = 'web_mismatch';
      return null;
    }
    if (peer && (peer !== header.dataset.peerId || chat !== root)) return issue('web_mismatch');
    peer = header.dataset.peerId;
    chat = root;
    const bubbles = chat.querySelector('.bubbles');
    if (chat.matches(blocked) || bubbles?.matches(blocked)) return issue('protected');
    scroll = chat.querySelector('.bubbles .bubbles-scrollable');
    const posts = [...chat.querySelectorAll('.bubbles .bubble.channel-post[data-mid]')].filter(n =>
      visible(n) && n.closest('.chat') === chat && !n.closest('.bubbles-remover') &&
      !n.matches('.service,.is-ad,.sponsored,.is-sponsored'));
    if (posts.some(n => n.dataset.peerId !== peer)) return issue('web_mismatch');
    const batch = [];
    let shareable = false;
    for (const post of posts) {
      if (post.matches(blocked) || !own(post,'.bubble-beside-button.forward').length) continue;
      shareable = true;
      const id = messageId(post);
      if (id) batch.push({post,id});
    }
    if (!batch.length) last = shareable ? 'web_structure' : posts.length ? 'protected' : 'web_empty';
    return batch.sort((a,b) => b.id - a.id);
  }
  function finish(more) {
    const page = [...rows.values()].sort((a,b)=> Number(b.id) - Number(a.id));
    if (page.length > limit) { page.length = limit; more = true; }
    // Keep text ahead of thumbnails. Don't discard every cover just because
    // one unusually large post pushed the response over the wire budget.
    const size = () => new TextEncoder().encode(JSON.stringify(page)).length;
    let bytes = size();
    if (bytes > 1650000) {
      for (const row of [...page].sort((a,b) => (b.photo?.length||0) - (a.photo?.length||0))) {
        if (bytes <= 1650000 || !row.photo) break;
        bytes -= row.photo.length;
        delete row.photo;
      }
      while (page.length && size() > 1650000) { page.pop(); more = true; }
    }
    if (!page.length && (!before || more)) return issue(last);
    const img = chat.querySelector('.topbar .avatar img.avatar-photo');
    const avatar = img?.closest('[data-peer-id]')?.dataset.peerId === peer ? thumbnail(img) : '';
    return {rows:page, more:!!(more && Number(page.at(-1)?.id) > 1), ...(avatar ? {avatar} : {})};
  }

  // Opening the channel can restore an old read position. Use only WebK's
  // own "go down" control outside all messages, never a post or its buttons.
  let jumped = false, stable = 0, newest = 0, positioned = false;
  while (Date.now() < positionUntil) {
    const batch = frame();
    if (batch?.error) return batch;
    if (batch?.length) {
      const now = Date.now();
      if (before) {
        // A history tab opens at the last post of the previous page. Wait
        // until WebK actually mounts that boundary (or both sides if the
        // post was removed). Never use an unrelated restored viewport.
        if (batch[0].id >= before && batch.at(-1).id <= before) {
          if (!stable) stable = now;
          if (now - stable >= 900) { positioned = true; break; }
        } else stable = 0;
        last = 'web_timeout';
        await delay(120);
        continue;
      }
      const down = chat.querySelector('button.bubbles-go-down.bubbles-corner-button');
      const away = chat.classList.contains('is-go-down-visible') ||
        (scroll && scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop > 150);
      if (away) {
        stable = 0;
        if (!jumped && chat.classList.contains('is-go-down-visible') && visible(down) &&
            down.closest('.chat') === chat && !down.closest('.bubble,a,[href]')) {
          down.click();
          jumped = true;
        } else if (scroll) scroll.scrollTop = scroll.scrollHeight;
      } else {
        if (!stable || newest !== batch[0].id) stable = now;
        newest = batch[0].id;
        if (now - stable >= 400) { positioned = true; break; }
      }
    } else stable = 0;
    await delay(120);
  }
  if (!positioned) return issue(last);
  const missing = new Set();
  let oldest = Infinity, advanced = 0, progress = 0, waiting = 0, steps = 0, lastScroll = 0;
  const visited = new Set();
  while (Date.now() < until) {
    const batch = frame();
    if (batch?.error) return batch;
    if (!batch?.length) { await delay(120); continue; }
    const now = Date.now();
    const first = batch.at(-1).id;
    if (first < oldest) {
      oldest = first;
      progress = advanced = now;
      waiting = 0;
    }
    const pending = [];
    for (const {post,id} of batch) {
      if (before && id >= before) continue;
      if (!rows.has(id) && rows.size >= limit) continue;
      if (rows.get(id)?.photo) continue;
      // A WebK attachment is often mounted before its img exists. Wait for
      // the real, decoded picture while this batch is still in the DOM.
      const row = rows.get(id) || extract(post);
      if (!row) continue;
      const images = own(post,'.bubble-content .attachment img.media-photo');
      const image = images.find(n => !n.classList?.contains('thumbnail') && n.complete && n.naturalWidth);
      const photo = thumbnail(image);
      if (photo) {
        row.photo = photo;
        missing.delete(id);
        progress = now;
      } else {
        const attachment = own(post,'.bubble-content .attachment')[0];
        if (attachment) {
          missing.add(id);
          pending.push({id,row,images,attachment});
        }
      }
      rows.set(id,row);
    }
    // Telegram fetches the original pictures in waves, especially on a
    // cold tab. Wait while the batch is progressing, then use a decoded
    // smaller preview if available. Never stall indefinitely on one image.
    if (pending.length && now - progress < 4000 && now - advanced < 8200 && until - now > 500) {
      // A mounted caption can be many screens above the visible photos.
      // Reveal the nearest waiting attachment once, within this chat only.
      if (scroll?.scrollTop > 2 && now - progress >= 700 && now - lastScroll >= 450) {
        const view = scroll.getBoundingClientRect();
        for (const {id,attachment} of pending) {
          if (visited.has(id) || !scroll.contains(attachment)) continue;
          const box = attachment.getBoundingClientRect();
          if (box.height <= 0 || box.bottom > view.top) continue;
          visited.add(id);
          const center = view.top + Math.max(0, (view.height - box.height) / 2);
          scroll.scrollTop = Math.max(1, scroll.scrollTop - (center - box.top));
          lastScroll = now;
          break;
        }
      }
      await delay(150);
      continue;
    }
    for (const {id,row,images} of pending) {
      const small = thumbnail(images.find(n => n.complete && n.naturalWidth));
      if (small) row.photo = small;
      missing.delete(id);
    }
    // The initial post highlight sometimes recenters the list after we have
    // scrolled. Revisit any displaced, still-loading older attachments.
    if (rows.size >= limit && ![...missing].some(id => id < first)) return finish(true);
    if (first === 1) return finish(false);
    if (!scroll) return rows.size ? finish(true) : issue('web_structure');
    if (!waiting) {
      waiting = now;
      steps++;
    } else if (now - waiting > 6500) {
      // Reaching the top of a virtual window does not prove end-of-history.
      // Leave a retry cursor when a slow network never produced a new batch.
      return rows.size ? finish(true) : issue('web_timeout');
    }
    if (waiting === now || (scroll.scrollTop > 2 && now - lastScroll > 550)) {
      scroll.scrollTop = 0;
      lastScroll = now;
    }
    if (steps >= 50) break;
    await delay(130);
  }
  return rows.size && frame()?.length ? finish(true) : issue('web_timeout');
}
if (typeof module !== 'undefined') module.exports = {readTelegramChannel};
