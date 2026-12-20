// Rendering helpers for CloudSaver's native Vue views. Never interpret post
// text as markup, or a channel/post ID as an arbitrary URL.
const validId = /^[A-Za-z0-9_]{1,32}$/;
const messages = {
  limited: ['无公开预览', '频道存在，Telegram 未提供公开消息预览。请在客户端查看。'],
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

export function summary(groups) {
  if (!groups.length) return '';
  const hits = groups.filter(group => group.list.length).length;
  return ' · ' + groups.length + ' 个频道，' + hits + ' 个有资源';
}

export function count(group) {
  const length = group.list.length;
  const label = !length && messages[group.fnChannel?.state]?.[0];
  return '(' + length + ')' + (label ? ' · ' + label : '');
}

export function pageWarning(page, keyword) {
  const state = page?.fnChannel?.state;
  if (state === 'limited') return messages.limited[1];
  if (state === 'failed' || (!keyword && !page)) return '读取失败，已保留当前内容，请再次点击「加载更多」。';
  return '';
}

export function pageNotice(current, page) {
  if (current.list.length || page.list.length) return undefined;
  const previous = current.fnChannel;
  const next = page.fnChannel;
  if (previous?.state !== 'no_links') return next;
  if (next?.state !== 'no_links') return previous;
  // Keep the latest references first and bound the size of the browser cache.
  const posts = new Map();
  const items = [...(previous.posts || []), ...(next.posts || [])];
  for (const item of items) {
    if (!posts.has(item.messageId)) posts.set(item.messageId, item);
  }
  const duplicates = items.length - posts.size;
  return {...next, count: previous.count + next.count - duplicates, posts: [...posts.values()].slice(0, 100)};
}

export function notice(h, group, loadMore) {
  const meta = group.fnChannel;
  if (group.list.length || !meta || !validId.test(group.id)) return null;
  const url = 'https://t.me/' + group.id;
  const message = messages[meta.state]?.[1] || messages.failed[1];
  const link = (href, text) => h('a', {href, target: '_blank', rel: 'noopener noreferrer',
    style: 'color:var(--el-color-primary,#3287df);overflow-wrap:anywhere'}, text);
  const posts = (meta.posts || []).filter(post => /^\d{1,20}$/.test(post.messageId)).slice(0, 100);
  const children = [
    h('p', {style: 'margin:0 0 6px'}, (meta.state === 'no_links' ? meta.count + ' ' : '') + message),
    link(url, '在 Telegram 打开频道'),
  ];
  if (posts.length) {
    children.push(h('details', {style:'margin-top:8px'}, [
      h('summary', {style:'cursor:pointer'}, '查看公开原帖（' + posts.length + '）'),
      h('ol', {style:'padding-left:1.8em;margin:6px 0'}, posts.map(post =>
        h('li', {style:'margin:4px 0'}, [link(url + '/' + post.messageId, post.title || '打开原帖')]))),
    ]));
  }
  if (loadMore && group.hasMore) {
    children.push(h('button', {type: 'button', disabled: !!group.loading, onClick: loadMore,
      style: 'margin-top:14px;padding:7px 16px;color:inherit;background:transparent;border:1px solid #aaa;border-radius:18px'},
    group.loading ? '正在加载…' : '加载更多'));
  }
  return h('div', {class: 'fn-channel-notice', style: 'padding:16px 20px;line-height:1.7;font-size:14px'},
    children, 16);
}
