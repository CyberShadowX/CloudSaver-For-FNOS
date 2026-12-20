'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {install, previewProfile, latestGroup} = require('../runtime/channels.cjs');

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
