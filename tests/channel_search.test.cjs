'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {install, previewProfile, latestGroup} = require('../runtime/channels.cjs');
const {publicURL, postLinks, extractLinks} = require('../runtime/channel_links.cjs');

test('URLs open only as public HTTP(S) links, including Telegram bot buttons', () => {
  const article = 'https://telegra.ph/中文-02-27';
  assert.equal(publicURL(article), encodeURI(article));
  assert.equal(publicURL('https://t.me/Example_bot/webapp'), 'https://t.me/Example_bot/webapp');
  assert.equal(publicURL('https://example.org/register?code=ABC#next'), 'https://example.org/register?code=ABC#next');
  assert.equal(publicURL('tg://resolve?domain=Example_bot&start=ABC_12-3'), 'https://t.me/Example_bot?start=ABC_12-3');
  for (const url of ['javascript:alert(1)', '/s/profile', '//example.org/a', 'file:///dev/null', 'data:text/html,hi',
    'https://good.example@evil.example/', 'https://bad.example\\@good.example','https://localhost/service',
    'https://127.0.0.1/', 'tg://resolve?domain=../evil', 'tg://resolve?domain=bot&start=ok&more=bad',
    'tg://join?invite=abc', 'https://invalid.example/\nspoof', 'https://test.example/' + 'a'.repeat(2050)]) {
    assert.equal(publicURL(url), '', url);
  }
});

test('post links prefer keyboard buttons and exclude boilerplate, duplicates and known cloud links', () => {
  const article = 'https://telegra.ph/Example-01-01';
  const cloud = 'https://pan.quark.cn/s/example';
  const anchor = (label, href) => ({label, href});
  const links = postLinks('sample', '51', [
    anchor('查看资源', article), anchor('打开应用', 'https://t.me/sample_bot/app'),
    anchor('站点', 'https://example.org/register?code=x'), anchor('invalid', 'javascript:x'),
  ], [
    anchor('重复', article), anchor('原帖', 'https://t.me/Sample/51'), anchor('#标签', '?q=tag'),
    anchor('@author', 'https://t.me/author'), anchor('网盘', cloud), anchor('<简介>', 'https://example.net/item'),
  ], [{link: cloud}]);
  assert.deepEqual(links.map(l => l.label), ['查看资源', '打开应用', '站点', '<简介>']);
  assert.equal(links[0].url, article);
  assert.equal(links[2].url, 'https://example.org/register?code=x');
  assert.equal(links[0].button, true);
  assert.ok(!links.at(-1).button);
  assert.equal(postLinks('sample','51',[], Array.from({length: 66}, (_, i) =>
    anchor('x', 'https://example.org/' + i)), []).length, 66);
  assert.equal(postLinks('sample','51',[], Array.from({length: 150}, (_, i) =>
    anchor('x', 'https://example.org/' + i)), []).length, 100);
});

// Minimal selector fixture. Keep tests independent of the vendor's Cheerio.
function publicPost({header = '@primary', owner = 'alias', quote = 'Series 2\n   12 episodes'} = {}) {
  const root = {};
  const child = (href, label, parent = root) => ({
    attr: () => href, text: () => label, closest: () => [parent],
  });
  const fields = {
    'a.tgme_widget_message_owner_name': [child('https://t.me/' + owner)],
    'a.tgme_widget_message_inline_button[href]': [child('https://example.org/item', 'Details')],
    '.tgme_widget_message_text a[href]': [
      child('https://example.org/other', 'Another'),
      child('https://example.org/nested', 'Nested', {}),
    ],
    '.tgme_widget_message_text blockquote': [child('', quote)],
  };
  root.attr = () => 'alias/98';
  root.parents = () => [];
  root.find = selector => ({first: () => fields[selector][0], toArray: () => fields[selector]});
  return selector => {
    if (selector === '.tgme_channel_info_header_username') return {first: () => child('', header)};
    if (selector === '.tgme_widget_message[data-post]') return {each: fn => fn(0, root)};
    return selector;
  };
}

test('extract only the matching post and keep its external links separate from native results', () => {
  const items = [{messageId: '98', title: 'Series', cloudLinks: []}];
  const channel = {id: 'Primary', name: 'Group', index: 0};
  const fnLinks = extractLinks(publicPost(), channel.id, items);
  assert.equal(fnLinks.size, 1);
  const direct = {list: [{messageId: '98', cloudLinks: [{link: 'https://pan.quark.cn/s/test'}]}]};
  for (const source of [direct, {list: []}]) {
    const group = latestGroup(channel, {items, fnLinks}, source);
    assert.equal(group.list, source.list);
    assert.equal(group.fnChannel.state, 'external');
    assert.equal(group.fnChannel.posts[0].excerpt, 'Series 2 12 episodes');
    assert.deepEqual(group.fnChannel.posts[0].links.map(link => link.label), ['Details', 'Another']);
    assert.doesNotMatch(JSON.stringify(group.list), /example.org/);
  }
  assert.equal(extractLinks(publicPost({owner: 'unrelated'}), channel.id, items).size, 0);
  assert.equal(extractLinks(publicPost({header: '@other'}), channel.id, items).size, 0);
  assert.equal(extractLinks(publicPost(), channel.id, [{messageId: '99'}]).size, 0);
  const urlQuote = extractLinks(publicPost({quote: 'https://example.org/extra'}), channel.id, items);
  assert.equal(urlQuote.get('98').excerpt, undefined);
});

function page({subscribers = '10 123 subscribers', name = 'Sample', id = 'demo_1'} = {}) {
  const nodes = {
    '.tgme_page_extra': subscribers, '.tgme_page_title': name,
    '.tgme_page_context_link': '/s/' + id,
    '.tgme_page_action a': 'tg://resolve?domain=' + id,
  };
  return selector => ({text: () => nodes[selector] || '', attr: () => nodes[selector], first() { return this; }});
}

test('a matching subscriber profile is different from a contact, group or unrelated channel', () => {
  assert.equal(previewProfile(page(), 'DEMO_1'), 'Sample');
  for (const data of [{subscribers: '123 members'}, {subscribers: '123 monthly users'},
    {subscribers: ''}, {name: ''}, {id: 'other_1'}]) {
    assert.equal(previewProfile(page(data), 'demo_1'), '');
  }
});

function vendor() {
  const config = {cloudPatterns: {
    yidong: /https?:\/\/caiyun\.139\.com\/[^\s<>"]+/g,
    hdhive: /https?:\/\/hdhive\.(?:online|com)\/[^\s<>"]+/g,
  }};
  const factory = {
    createStandardHttpClient({baseURL}) {
      const handlers = [];
      return {
        interceptors: {response: {use: fn => handlers.push(fn)}},
        async get(url) {
          if (url.includes('offline')) throw new Error('disconnected');
          const data = url.includes('demo_1') ? 'tgme_page_extra' : 'contact';
          let response = {data, config: {url, baseURL}, status: 200};
          await new Promise(resolve => setImmediate(resolve));
          for (const fn of handlers) response = await fn(response);
          return response;
        },
      };
    },
  };
  class SettingService {
    async checkSearchChannel(userId, role, channelId) {
      if (role !== 1) throw new Error('admin only');
      const client = factory.createStandardHttpClient({baseURL: 'https://telegram.me/s/'});
      const data = {channelId, valid: false, reason: 'invalid'};
      try { await client.get(channelId); } catch { data.reason = 'timeout'; }
      return {data};
    }
  }
  class Searcher {
    constructor() {
      this.api = factory.createStandardHttpClient({baseURL: 'https://t.me/s'});
    }
    async searchInWeb(url) {
      try { await this.api.get(url); } catch { /* upstream converts errors to empty pages */ }
      return {items: [], hasMore: false, nextMessageId: '', channelLogo: ''};
    }
  }
  const normalizer = {normalizeSearchResult: () => null};
  const modules = {
    './config': {config}, './services/Searcher': {Searcher},
    './services/SettingService': {SettingService},
    './shared/http/HttpClientFactory': factory,
    './services/search/normalizeResult': normalizer,
    cheerio: {load: () => page()},
  };
  install(id => modules[id]);
  return {config, normalizer, service: new SettingService(), search: new Searcher()};
}

test('check results are request-local and preserve the original authorization and timeouts', async () => {
  const {service} = vendor();
  const [profile, missing, timeout] = await Promise.all(['demo_1', 'absent', 'offline']
    .map(id => service.checkSearchChannel(42, 1, id)));
  assert.equal(profile.data.valid, true);
  assert.equal(profile.data.previewAvailable, false);
  assert.equal(profile.data.channelName, 'Sample');
  assert.equal(missing.data.reason, 'invalid');
  assert.equal(timeout.data.reason, 'timeout');
  await assert.rejects(() => service.checkSearchChannel(42, 2, 'demo_1'), /admin only/);
});

test('only real share paths count on new hosts, including the mobile share fragment', () => {
  const {config: {cloudPatterns: p}} = vendor();
  const match = (url, type) => url.match(p[type]);
  for (const url of ['https://yun.139.com/shareweb/#/w/i/xyz', 'https://caiyun.139.com/x']) {
    assert.deepEqual(match(url, 'yidong'), [url]);
  }
  for (const url of ['https://re0.me/resource/1234', 'https://hdhive.com/resource/x',
    'https://hdhive.online/resource/x']) assert.deepEqual(match(url, 'hdhive'), [url]);
  for (const url of ['https://re0.me/user/123', 'https://re0.me.evil.example/resource/x',
    'https://re0.me/resource/', 'https://yun.139.com/login', 'https://yun.139.com.evil.example/shareweb/#/w/i/x']) {
    for (const type of ['yidong', 'hdhive']) assert.equal(match(url, type), null);
  }
});

test('latest retains groups even without a cursor; keyword results still omit empty groups', async () => {
  const {search, normalizer} = vendor();
  const channels = Array.from({length: 31}, (_, i) => ({
    id: ['demo_1', 'offline'][i] || 'demo_' + (i + 10), name: 'demo', index: i,
  }));
  const result = await Promise.all(channels.map(async channel => {
    const source = await search.searchInWeb('/' + channel.id + '?');
    assert.equal(normalizer.normalizeSearchResult(channel, source, 'keyword'), null);
    return normalizer.normalizeSearchResult(channel, source, '');
  }));
  assert.deepEqual(result.map(r => r.id), channels.map(c => c.id));
  assert.equal(result[0].fnChannel.state, 'limited');
  assert.equal(result[1].fnChannel.state, 'failed');
  assert.equal(result[0].hasMore, false);
  assert.equal(result[0].list.length, 0);
  assert.equal(result[0].channelInfo.channelUrl, 'https://t.me/demo_1');
});

test('public post references do not become transfer links or disclose arbitrary message data', () => {
  const channel = {id:'testChannel', name:'Demo', index:7};
  const empty = {id:channel.id, list:[], channelInfo:{name:channel.name}, nextMessageId:'200', hasMore:true};
  const source = {items: [{messageId:'210', title:'<test>', content:'private', image:'http://example.com'},
    {messageId:'../../x', title:'bad'}], nextMessageId:'200', hasMore:true};
  const r = latestGroup(channel, source, empty);
  assert.equal(r.fnChannel.state, 'no_links');
  assert.equal(r.fnChannel.count, 2);
  assert.deepEqual(r.fnChannel.posts, [{messageId:'210',title:'<test>'}]);
  assert.deepEqual(r.list, []);
  assert.equal(r.nextMessageId, '200');
  assert.equal(r.hasMore, true);
  const hit = {...empty, list:[{messageId:'210'}]};
  assert.equal(latestGroup(channel, source, hit), hit);
  assert.equal(latestGroup(channel, source, {...empty, nextMessageId:'1'}).hasMore, false);
});

test('refresh order is the plan order, a failed progressive request remains visible only on refresh', async () => {
  const view = await import('../runtime/channel_view.mjs');
  const plan = ['first', 'second', 'third'].map((id, index) => ({id, index, name: id}));
  const groups = [{id: 'third', list: [{}]}, {id: 'first', list: [{}]}];
  const result = view.complete(groups, plan, '');
  assert.deepEqual(result.map(g => g.id), plan.map(c => c.id));
  assert.equal(result[1].fnChannel.state, 'failed');
  assert.match(view.count(result[1]), /读取失败/);
  assert.match(view.summary(result), /3 个频道，2 个有资源/);
  assert.equal(view.complete(groups, plan, 'keyword'), groups);
  assert.equal(view.complete(groups, undefined, ''), groups);
  assert.equal(groups.length, 2);
});

test('failed pagination keeps the cursor and previous posts available for a retry', async () => {
  const {pageWarning, pageNotice} = await import('../runtime/channel_view.mjs');
  const source = {list: [], fnChannel: {state: 'no_links', count: 2,
    posts: [{messageId: '101'}, {messageId: '100'}]}, hasMore: true, nextMessageId: '100'};
  const failed = {list: [], fnChannel: {state: 'failed'}, hasMore: false};
  assert.match(pageWarning(failed, ''), /读取失败/);
  assert.match(pageWarning(undefined, ''), /读取失败/);
  assert.equal(pageWarning(undefined, 'keyword'), '');
  assert.equal(pageNotice(source, failed), source.fnChannel);
  assert.equal(pageNotice(source, {list: [], fnChannel: {state: 'empty'}}), source.fnChannel);
  const more = {list: [], fnChannel: {state: 'no_links', count: 2,
    posts: [{messageId: '100'}, {messageId: '99'}]}};
  assert.equal(pageWarning(more, ''), '');
  const merged = pageNotice(source, more);
  assert.deepEqual(merged.posts.map(p => p.messageId), ['101', '100', '99']);
  assert.equal(merged.count, 3);
  assert.equal(source.fnChannel.posts.length, 2);
  assert.equal(source.nextMessageId, '100');
  assert.equal(pageNotice(source, {list: [{}]}), undefined);
  assert.equal(pageNotice({list: [{}]}, more), undefined);
});

test('render plain post titles and only fixed public Telegram URLs', async () => {
  const view = await import('../runtime/channel_view.mjs');
  const h = (tag, props, children) => ({tag, props, children});
  const metadata = {state: 'no_links', count: 2, posts: [
    {messageId: '3', title: '<b>test</b>'}, {messageId: '3?x=1', title: 'ignored'},
  ]};
  const group = {id: 'public_feed', list: [], fnChannel: metadata, hasMore: true};
  const node = view.notice(h, group, () => {});
  const details = node.children.find(child => child.tag === 'details');
  const posts = details.children.find(child => child.tag === 'ol').children;
  assert.equal(posts.length, 1);
  const a = posts[0].children[0];
  assert.equal(a.props.href, 'https://t.me/public_feed/3');
  assert.equal(a.props.rel, 'noopener noreferrer');
  assert.equal(a.children, '<b>test</b>');
  assert.ok(!('innerHTML' in a.props));
  assert.equal(node.children.at(-1).tag, 'button');
  assert.equal(view.notice(h, {...group, list: [{}]}), null);
  assert.equal(view.notice(h, {...group, id: '//example.com'}), null);
  const limited = view.notice(h, {...group, hasMore: false, fnChannel: {state: 'limited'}}, () => {});
  assert.deepEqual(limited.children.map(n => n.tag), ['p', 'a']);
});

const h = (tag, props, children) => ({tag, props, children});
function flatten(node) {
  return [node, ...(Array.isArray(node.children) ? node.children.flatMap(flatten) : [])];
}

test('external links from cache are checked before rendering, with plain text and no transfer actions', async () => {
  const {notice, summary} = await import('../runtime/channel_view.mjs');
  const links = ['javascript:foo()', 'https://127.0.0.1/', 'https://name@host.example/', 'file:///tmp/x',
    'https://example.org/a?x=1#id', 'https://example.org/b'].map(url => ({url, label: '<img onerror=bad>'}));
  const group = {id: 'demo', list: [], fnChannel: {state: 'external', posts: [
    {messageId: '18', title: '<b>title</b>', excerpt: '<script>bad</script>', links}]}};
  const nodes = flatten(notice(h, group));
  const linksOut = nodes.filter(n => n.props.class === 'fn-external-link');
  assert.deepEqual(linksOut.map(l => l.props.href), links.slice(-2).map(l => l.url));
  for (const link of linksOut) {
    assert.equal(link.props.rel, 'noopener noreferrer');
    assert.equal(link.props.referrerpolicy, 'no-referrer');
    assert.equal(link.children[0].children, '<img onerror=bad>');
    assert.match(link.children[1].children, /example\.org/);
  }
  assert.ok(nodes.some(n => n.children === '<script>bad</script>'));
  assert.ok(!nodes.some(n => n.tag === 'button' || 'innerHTML' in n.props));
  assert.match(summary([group, {...group, list: [{}]}, {list: [], fnChannel: {state: 'limited'}}]),
    /3 个频道，1 个有资源，1 个仅外链，1 个无公开预览/);
  assert.match(summary([{...group, fnPriorCache: true}]), /旧版缓存/);
});

test('a sixth page of new links survives older pages, native results and cache round trips', async t => {
  const view = await import('../runtime/channel_view.mjs');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  });
  let cached;
  const storage = {setItem: (_, data) => { cached = JSON.parse(data); }};
  Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: storage});
  for (const allExternal of [false, true]) {
    const group = {id: 'demo', list: []};
    for (let page = 0; page < 6; page++) {
      const external = allExternal || page === 5;
      const posts = Array.from({length: 20}, (_, i) => {
        const messageId = String(150 - page * 20 - i);
        return {messageId, links: external ? [{url: 'https://example.org/' + messageId}] : []};
      });
      group.fnChannel = view.pageNotice(group, {list: [], fnChannel: {
        state: external ? 'external' : 'no_links', posts, count: 20,
      }});
    }
    view.remember('cache', {resources: [group]}, {warning: assert.fail});
    assert.equal(cached.fnView, 2);
    assert.equal(cached.list[0].fnChannel.posts.length, 120);
    assert.equal(cached.list[0].fnChannel.posts.at(-1).messageId, '31');
    assert.equal(view.count(group), ' · ' + (allExternal ? 120 : 20) + ' 条外链帖');
    for (const testGroup of [cached.list[0], {...group, list: [{}],
      fnChannel: view.pageNotice(group, {list: [{}]})}]) {
      const nodes = flatten(view.ChannelNotice.render.call({makeNode: h, group: testGroup}));
      assert.ok(nodes.some(n => n.props.href === 'https://example.org/31'));
    }
  }
  storage.setItem = () => { throw new Error('quota'); };
  let warning;
  view.remember('cache', {resources: cached.list}, {warning: msg => { warning = msg; }});
  assert.match(warning, /未能缓存/);
});
