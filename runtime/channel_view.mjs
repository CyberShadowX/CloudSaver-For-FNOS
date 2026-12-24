// Rendering helpers for CloudSaver's native Vue views. Treat post text as plain
// text and validate outbound URLs independently of the Telegram post IDs.
import {accountMessage} from './telegram_ui.mjs';
const validId = /^[A-Za-z0-9_]{1,32}$/;
if (typeof document !== 'undefined') {
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = '/_CloudSaver/channel_view.css';
  document.head.append(css);
}
const messages = {
  limited: ['频道存在 · 无公开预览', 'Telegram 只提供频道介绍。管理员可在「搜索频道」扫码绑定 Telegram 账号后刷新。'],
  empty: ['暂无公开消息', '公开预览页暂时没有消息。'],
  failed: ['读取失败', '未能读取公开消息，请刷新重试或在搜索频道中检查网络。'],
  no_links: ['未识别到链接', '条公开消息中没有识别到支持的资源链接。可打开原帖查看评论或入群提示。'],
};

export function complete(groups, channels, keyword) {
  if (keyword || !channels?.length) return groups;
  const existing = new Map(groups.map(group => [group.id, group]));
  const result = [];
  for (const {id, name, index} of channels) {
    if (existing.has(id)) {
      result.push(existing.get(id));
      existing.delete(id);
    } else if (validId.test(id)) {
      result.push({id, index, list: [], hasMore: false, loading: false, displayList: false,
        channelInfo: {name, channelId: id, channelLogo: '', channelUrl: 'https://t.me/' + id},
        fnChannel: {state: 'failed'}});
    }
  }
  return result.concat([...existing.values()]);
}

export function privateSearch(groups) {
  return Boolean(groups?.some(group => group?.fnChannel?.account));
}

// Upstream saves the entire link map on a timer. It can include results
// from an earlier search, even after resources is emptied or replaced.
let hasAccountResults = false;
export function privateLinkCache(groups) {
  if (!hasAccountResults && privateSearch(groups)) {
    hasAccountResults = true;
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem('cloud_link_validity_cache_v1');
  }
  return hasAccountResults;
}

export function remember(key, state, toast) {
  try {
    if (privateSearch(state.resources)) {
      privateLinkCache(state.resources);
      localStorage.removeItem(key);
      sessionStorage.removeItem('cloud_link_validity_cache_v1');
      return;
    }
    localStorage.setItem(key, JSON.stringify({fnView: 4, list: state.resources,
      lastUpdateTime: state.lastUpdateTime, resultMeta: state.resultMeta}));
  } catch {
    // A storage quota or browser setting must never erase the live search.
    toast.warning('结果已显示，浏览器未能缓存本次结果。');
  }
}

export function summary(groups) {
  if (!groups.length) return '';
  if (groups.some(group => group.fnPriorCache)) return ' · 旧版缓存，请点击「最新资源」刷新';
  const hits = groups.filter(group => group.list.length).length;
  const parts = [groups.length + ' 个频道', hits + ' 个有资源'];
  for (const [state, label] of [['external', '仅外链'], ['limited', '无公开预览'],
    ['no_links', '未识别到链接'], ['empty', '暂无消息'], ['failed', '读取失败']]) {
    const n = groups.filter(group => !group.list.length && group.fnChannel?.state === state).length;
    if (n) parts.push(n + ' 个' + label);
  }
  return ' · ' + parts.join('，');
}

// Keep the collapsed totals consistent with the cards in the open group.
// A drive post's extra buttons never represent another post.
function separatePosts(group) {
  const posts = group.fnChannel?.posts;
  if (!Array.isArray(posts) || !posts.length) return [];
  const native = new Set(group.list.map(item => String(item.messageId)));
  return posts.filter(post => /^\d{1,20}$/.test(post?.messageId) && !native.has(String(post.messageId)));
}

export function count(group) {
  const meta = group.fnChannel;
  const extra = separatePosts(group).filter(post =>
    Array.isArray(post.links) && post.links.slice(0,100).some(externalLink)).length;
  if (group.list.length) return extra
    ? ' · ' + group.list.length + ' 条资源 · ' + extra + ' 条仅含外链'
    : '(' + group.list.length + ')';
  if (extra) return ' · ' + extra + ' 条外链帖';
  return meta ? ' · ' + (messages[meta.state] || messages.failed)[0] : '(0)';
}

export function pageWarning(page, keyword) {
  if (page?.fnChannel?.account?.error) return accountMessage(page.fnChannel.account.error);
  const state = page?.fnChannel?.state;
  if (state === 'limited') return messages.limited[1];
  if (state === 'failed' || (!keyword && !page)) return '读取失败，已保留当前内容，请再次点击「加载更多」。';
  return '';
}

export function pageNotice(current, page) {
  const account = page.fnChannel?.account || current.fnChannel?.account;
  const result = mergedNotice(current, page);
  return account ? {state:'native', ...result, account} : result;
}

export function appendItems(current, page) {
  const seen = new Set(current.list.map(row => String(row.messageId)));
  for (const item of page.list) {
    const id = String(item.messageId);
    if (item.messageId != null && seen.has(id)) continue;
    seen.add(id);
    current.list.push(item);
  }
}

function mergedNotice(current, page) {
  const previous = current.fnChannel;
  const next = page.fnChannel;
  const native = current.list.length || page.list.length;
  const posts = new Map();
  const items = [...(previous?.posts || []), ...(next?.posts || [])];
  for (const item of items) {
    if (!posts.has(item.messageId) || !posts.get(item.messageId).links?.length) posts.set(item.messageId, item);
  }
  const duplicates = items.length - posts.size;
  const count = (previous?.count || 0) + (next?.count || 0) - duplicates;
  const external = [...posts.values()].filter(post => post.links?.length);
  // Keep ordinary links even when another page also has native resources.
  if (external.length) {
    const available = native ? external : [...posts.values()];
    return {state: 'external', count, posts: available};
  }
  if (native) return undefined;
  if (!previous?.posts?.length) return next;
  if (!next?.posts?.length) return previous;
  return {...next, count, posts: [...posts.values()]};
}

const primary = 'var(--el-color-primary,#1989fa)';
const anchorProps = {target: '_blank', rel: 'noopener noreferrer', referrerpolicy: 'no-referrer'};

// API data can also have come from an older or edited browser cache.
function externalLink(entry) {
  if (typeof entry?.url !== 'string' || entry.url.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(entry.url)) return null;
  let url;
  try { url = new URL(entry.url); } catch { return null; }
  const host = url.hostname.replace(/\.$/, '');
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !host.includes('.') ||
      host.startsWith('[') || /(?:^\d+\.\d+\.\d+\.\d+$|\.(?:local|localhost|internal)$)/i.test(host)) return null;
  const label = String(entry.label || '打开链接').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 64);
  return {href: url.href, host: url.host, label};
}

function outbound(h, {href, label, host}) {
  return h('a', {...anchorProps, class:'fn-external-link', href,
    title:href, dir:'ltr', 'aria-label':label + ' · ' + host}, [
    h('span', {dir:'auto'}, label), h('span', {class:'fn-link-host'}, host + ' ↗'),
  ]);
}

// A message can contain both a supported drive link and a publisher's
// buttons. Keep its native actions intact and show secondary URLs only once.
export function relatedLinks(h, group, item) {
  const id = String(item?.messageId);
  if (!validId.test(group?.id || '') || !/^\d{1,20}$/.test(id) || !Array.isArray(group.fnChannel?.posts)) return null;
  const post = group.fnChannel.posts.find(p => String(p?.messageId) === id);
  if (!Array.isArray(post?.links)) return null;
  const links = post.links.slice(0,100).map(externalLink).filter(Boolean);
  if (!links.length) return null;
  return h('details', {class:'fn-card-links', onClick:event => event.stopPropagation()}, [
    h('summary', {}, '附加链接（' + links.length + '）'),
    h('div', {class:'fn-post-links'}, [
      h('a', {...anchorProps, href:'https://t.me/' + group.id + '/' + id}, '查看原帖 ↗'),
      ...links.map(entry => outbound(h, entry)),
    ]),
  ]);
}

export const CardLinks = {
  props: ['makeNode', 'group', 'item'],
  render() { return relatedLinks(this.makeNode, this.group, this.item); },
};

function postCard(h, post, url, imageSrc) {
  const links = post.links.slice(0, 100).map(externalLink).filter(Boolean);
  if (!links.length) return null;
  const [first, ...others] = links;
  const title = String(post.title || '公开消息').slice(0, 96);
  const main = [];
  if (post.fnCover && typeof post.image === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(post.image)) {
    main.push(h('img', {class:'fn-post-cover', src:post.image, alt:'', loading:'lazy', decoding:'async',
      onError: event => { event.currentTarget.hidden = true; }}));
  }
  // The upstream helper follows the user's direct/proxy image setting. Only
  // a fixed Telegram CDN file path may reach it, including after cache edits.
  if (typeof post.image === 'string' &&
      /^https:\/\/cdn\d{1,2}\.(?:telesco\.pe|cdn-telegram\.org)\/file\/[\w-]{1,1024}\.(?:jpe?g|webp|png)$/i.test(post.image)) {
    const src = imageSrc ? imageSrc(post.image) : post.image;
    main.push(h('img', {class:'fn-post-cover', key:src, src, alt:'', loading:'lazy', decoding:'async',
      referrerpolicy:'no-referrer', onError: event => { event.currentTarget.hidden = true; }}));
  }
  const meta = [];
  if (Number.isSafeInteger(post.published) && post.published > 0 && post.published < 8640000000000000) {
    const date = new Date(post.published);
    const pad = value => String(value).padStart(2, '0');
    meta.push(h('time', {datetime:date.toISOString(), title:date.toLocaleString()},
      pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())));
  }
  meta.push(h('span', {}, links.length + ' 个外链'),
    h('span', {class:'fn-post-host', dir:'ltr', title:first.host}, first.host));
  const info = [h('strong', {class:'fn-post-title', dir:'auto', title}, title), h('div', {class:'fn-post-meta'}, meta)];
  if (post.excerpt) info.push(h('p', {class:'fn-post-excerpt', dir:'auto'}, String(post.excerpt).slice(0, 110)));
  if (post.description) info.push(h('p', {class:'fn-post-description', dir:'auto'}, String(post.description).slice(0, 256)));
  main.push(h('div', {class:'fn-post-info'}, info));

  const open = entry => outbound(h, entry);
  const actions = [
    h('a', {...anchorProps, class:'fn-post-original', href:url + '/' + post.messageId}, '查看原帖'),
    open(first),
  ];
  if (others.length) actions.push(h('details', {class:'fn-post-more'}, [
    h('summary', {}, '更多链接 (' + others.length + ')'),
    h('div', {class:'fn-post-links'}, others.map(open)),
  ]));
  return h('article', {key:post.messageId, class:'fn-external-post'}, [
    h('div', {class:'fn-post-main'}, main),
    h('div', {class:others.length ? 'fn-post-actions has-more' : 'fn-post-actions'}, actions),
  ]);
}

// Give this dynamic subtree its own Vue render scope. The upstream compiled
// block otherwise updates the header count but skips newly appended posts.
export const ChannelNotice = {
  props: ['makeNode', 'group', 'loadMore', 'imageSrc'],
  render() { return notice(this.makeNode, this.group, this.loadMore, this.imageSrc); },
};

export function notice(h, group, loadMore, imageSrc) {
  const meta = group.fnChannel;
  if (!meta || !validId.test(group.id)) return null;
  const url = 'https://t.me/' + group.id;
  const link = (href, text) => h('a', {...anchorProps, href,
    style: 'color:' + primary + ';overflow-wrap:anywhere'}, String(text));
  const posts = separatePosts(group);
  const cards = posts.filter(post => Array.isArray(post.links) && post.links.length)
    .map(post => postCard(h, post, url, imageSrc)).filter(Boolean);
  const mixed = group.list.length > 0;
  if (mixed && !cards.length && !meta.account) return null;
  const children = [];
  if (meta.account?.handle) {
    children.push(h('fn-telegram-source', {key:meta.account.handle, group},
      meta.account.source === 'web' ? '来自 NAS 上的 Telegram Web · 每页最多 40 条原帖' : '通过已绑定的 Telegram 账号读取'));
  }
  if (cards.length) {
    const grid = h('section', {class:'fn-external-posts'}, cards);
    const label = cards.length + ' 条帖子仅含外链 · 可直接打开';
    if (mixed) {
      children.push(h('details', {}, [h('summary', {style:'cursor:pointer'}, label), grid]));
    } else {
      children.push(h('div', {class:'fn-post-heading'}, [
        h('span', {}, label), link(url, '打开频道 ↗'),
      ]), grid);
    }
  } else if (!mixed) {
    const state = meta.state === 'external' ? 'no_links' : meta.state;
    const message = meta.account?.error ? accountMessage(meta.account.error) :
      meta.account && state === 'empty' ? '此账号未读到频道消息。' : (messages[state] || messages.failed)[1];
    children.push(h('p', {style:'margin:0 0 6px'}, (state === 'no_links' ? meta.count + ' ' : '') + message),
      link(url, '在 Telegram 打开频道'));
  }
  if (posts.length > cards.length && !mixed) {
    children.push(h('details', {style:'margin-top:8px'}, [
      h('summary', {style:'cursor:pointer'}, '查看公开原帖（' + posts.length + '）'),
      h('ol', {style:'padding-left:1.8em;margin:6px 0'}, posts.map(post =>
        h('li', {style:'margin:4px 0'}, [link(url + '/' + post.messageId, post.title || '打开原帖')]))),
    ]));
  }
  if (!mixed && loadMore && group.hasMore) {
    children.push(h('button', {type: 'button', disabled: !!group.loading, onClick: loadMore,
      style: 'margin-top:14px;padding:7px 16px;color:inherit;background:transparent;border:1px solid #aaa;border-radius:18px'},
    group.loading ? '正在加载…' : '加载更多'));
  }
  return h('div', {class: 'fn-channel-notice'},
    children);
}
