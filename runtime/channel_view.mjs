// Rendering helpers for CloudSaver's native Vue views. Treat post text as plain
// text and validate outbound URLs independently of the Telegram post IDs.
const validId = /^[A-Za-z0-9_]{1,32}$/;
const messages = {
  limited: ['频道存在 · 无公开预览', 'Telegram 只提供频道介绍，无法读取公开消息。可在客户端查看。'],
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

export function remember(key, state, toast) {
  try {
    localStorage.setItem(key, JSON.stringify({fnView: 2, list: state.resources,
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

export function count(group) {
  if (group.list.length) return '(' + group.list.length + ')';
  const meta = group.fnChannel;
  if (meta?.state === 'external' && Array.isArray(meta.posts)) {
    return ' · ' + meta.posts.filter(post => post?.links?.length).length + ' 条外链帖';
  }
  return meta ? ' · ' + (messages[meta.state] || messages.failed)[0] : '(0)';
}

export function pageWarning(page, keyword) {
  const state = page?.fnChannel?.state;
  if (state === 'limited') return messages.limited[1];
  if (state === 'failed' || (!keyword && !page)) return '读取失败，已保留当前内容，请再次点击「加载更多」。';
  return '';
}

export function pageNotice(current, page) {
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
const divider = '1px solid var(--el-border-color-lighter,rgba(127,127,127,.20))';

// API data can also have come from an older or edited browser cache.
function externalLink(h, entry) {
  if (typeof entry?.url !== 'string' || entry.url.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(entry.url)) return null;
  let url;
  try { url = new URL(entry.url); } catch { return null; }
  const host = url.hostname.replace(/\.$/, '');
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !host.includes('.') ||
      host.startsWith('[') || /(?:^\d+\.\d+\.\d+\.\d+$|\.(?:local|localhost|internal)$)/i.test(host)) return null;
  const label = String(entry.label || '打开链接').replace(/[\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 64);
  return h('a', {...anchorProps, class: 'fn-external-link', href: url.href, title: url.href, dir: 'ltr',
    style: 'display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:2px 10px;' +
      'padding:5px 0;line-height:1.5;overflow-wrap:anywhere;color:' + primary}, [
    h('span', {style: 'font-weight:500;unicode-bidi:isolate'}, label),
    h('span', {style: 'font-size:12px;color:var(--el-text-color-secondary,#818999)'}, url.host + ' ↗'),
  ]);
}

function postCard(h, post, url) {
  const links = post.links.slice(0, 100).map(entry => externalLink(h, entry)).filter(Boolean);
  if (!links.length) return null;
  const visible = Math.min(3, post.links.filter(entry => entry?.button).length || 3);
  const children = [
    h('div', {style: 'display:flex;align-items:baseline;justify-content:space-between;gap:10px;' +
      'padding-bottom:7px;margin-bottom:3px;border-bottom:' + divider}, [
      h('strong', {dir:'auto',style:'overflow-wrap:anywhere;font-weight:600'}, String(post.title || '公开消息')),
      h('a', {...anchorProps, href: url + '/' + post.messageId,
        style:'color:' + primary + ';font-size:12px;white-space:nowrap'}, '原帖 ↗'),
    ]),
  ];
  if (post.excerpt) children.push(h('p', {dir: 'auto',
    style: 'font-size:13px;line-height:1.55;overflow-wrap:anywhere;margin:8px 0;color:var(--el-text-color-regular,inherit)'},
    String(post.excerpt).slice(0, 110)));
  children.push(...links.slice(0, visible));
  if (links.length > visible) {
    children.push(h('details', {style:'margin-top:3px'}, [
      h('summary', {style:'cursor:pointer;font-size:13px'}, '更多链接（' + (links.length - visible) + '）'),
      ...links.slice(visible),
    ]));
  }
  return h('article', {key: post.messageId, class:'fn-external-post',
    style: 'padding:12px 14px;border-radius:10px;border:' + divider + ';min-width:0;text-align:left'}, children);
}

// Give this dynamic subtree its own Vue render scope. The upstream compiled
// block otherwise updates the header count but skips newly appended posts.
export const ChannelNotice = {
  props: ['makeNode', 'group', 'loadMore'],
  render() { return notice(this.makeNode, this.group, this.loadMore); },
};

export function notice(h, group, loadMore) {
  const meta = group.fnChannel;
  if (!meta || !validId.test(group.id)) return null;
  const url = 'https://t.me/' + group.id;
  const link = (href, text) => h('a', {...anchorProps, href,
    style: 'color:' + primary + ';overflow-wrap:anywhere'}, String(text));
  const posts = (Array.isArray(meta.posts) ? meta.posts : []).filter(post => /^\d{1,20}$/.test(post?.messageId));
  const cards = posts.filter(post => Array.isArray(post.links) && post.links.length)
    .map(post => postCard(h, post, url)).filter(Boolean);
  const mixed = group.list.length > 0;
  if (mixed && !cards.length) return null;
  const children = [];
  if (cards.length) {
    const grid = h('section', {class:'fn-external-posts', style:'display:grid;gap:12px;margin-top:10px;' +
      'grid-template-columns:repeat(auto-fill,minmax(min(100%,310px),1fr))'}, cards);
    const label = cards.length + ' 条帖子含外链，仅可打开，不能一键转存';
    if (mixed) {
      children.push(h('details', {}, [h('summary', {style:'cursor:pointer'}, label), grid]));
    } else {
      children.push(h('div', {style:'display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap'}, [
        h('span', {}, label), link(url, '在 Telegram 打开频道'),
      ]), grid);
    }
  } else {
    const state = meta.state === 'external' ? 'no_links' : meta.state;
    const message = (messages[state] || messages.failed)[1];
    children.push(h('p', {style:'margin:0 0 6px'}, (state === 'no_links' ? meta.count + ' ' : '') + message),
      link(url, '在 Telegram 打开频道'));
  }
  if (posts.length && !mixed) {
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
  return h('div', {class: 'fn-channel-notice', style: 'padding:12px 16px;line-height:1.6;font-size:14px;white-space:normal'},
    children);
}
