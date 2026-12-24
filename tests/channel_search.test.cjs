'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {install, previewProfile, latestGroup, fillLatest} = require('../runtime/channels.cjs');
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
function publicPost({header = '@primary', owner = 'alias', quote = 'Series 2\n   12 episodes',
  image = '', text = ''} = {}) {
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
    '.tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb, .link_preview_image': [
      child("background-image:url('https://cdn5.telesco.pe/file/nested.jpg')", '', {}),
      child("width:500px;background-image:url('" + image + "')"),
    ],
    '.tgme_widget_message_text': [{...child('', text), clone() {
      return {text: () => text, find: selector => selector === 'br'
        ? {replaceWith: value => assert.equal(value, '\n')} : {remove() {}}};
    }}],
  };
  root.attr = () => 'alias/98';
  root.parents = () => [];
  root.find = selector => ({first: () => fields[selector]?.[0], toArray: () => fields[selector] || []});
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

test('external preview uses the same owner, an approved CDN and short plain message fields only', () => {
  const item = {messageId: '98', title: 'Season &amp; Episode', cloudLinks: [],
    pubDate:'2026-12-20T06:25:38+00:00', content: '<img src="https://example.net/track">'};
  const image = 'https://cdn4.telesco.pe/file/ABcd2_3-xyz.jpg';
  const text = ['Season & Episode','评分：7.7','类型：剧情','主演：甲 / 乙','链接：https://site.example/item',
    '标签: #剧集','投稿：@somebot','出生地：None','📢 👥 🔍','机场：example'].join('\n');
  const details = extractLinks(publicPost({image, text}), 'Primary', [item]);
  const {fnChannel} = latestGroup({id:'Primary'}, {items:[item], fnLinks:details}, {list:[]});
  const [preview] = fnChannel.posts;
  assert.equal(preview.image, image);
  assert.equal(preview.published, Date.parse(item.pubDate));
  assert.equal(preview.description, '评分：7.7\n类型：剧情\n主演：甲 / 乙');
  assert.equal(preview.title, 'Season & Episode');
  assert.equal(preview.excerpt, 'Series 2 12 episodes');
  assert.equal(preview.content, undefined);
  for (const bad of ['', 'https://evil.example/track.jpg', 'https://cdn1.telesco.pe.evil.example/file/abc.jpg',
    'https://user@cdn1.telesco.pe/file/t.jpg', 'https://cdn1.telesco.pe/file/../../private.jpg',
    'https://cdn1.telesco.pe/file/img.svg', 'http://cdn1.telesco.pe/file/file.jpg']) {
    const result = extractLinks(publicPost({image:bad}), 'Primary', [item]).get('98');
    assert.equal(result.image, undefined);
    assert.equal(result.links.length, 2);
  }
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

function vendor(publicHtml) {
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
          const data = publicHtml?.(url) ?? (url.includes('demo_1') ? 'tgme_page_extra' : 'contact');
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

function publicBatch(start, length = 20) {
  const items = Array.from({length}, (_,i) => ({messageId:String(start - i)}));
  const nextMessageId = items.at(-1).messageId;
  return {items, nextMessageId, hasMore:true,
    fnLinks:new Map(items.map(({messageId})=>[messageId, {links:[{url:'https://example.org/' + messageId}]}]))};
}

test('latest public results collect 40 original messages and resume just before the last included post', async () => {
  const requests = [];
  const load = async path => {
    requests.push(path);
    return publicBatch(Number(path.split('=')[1])-1);
  };
  const a = await fillLatest('/news?q=', publicBatch(101), load);
  assert.equal(a.items.length,40);
  assert.equal(a.fnLinks.size,40);
  assert.equal(a.nextMessageId,'62');
  assert.deepEqual(requests,['news?before=82']);
  const b = await fillLatest('news?before=62',publicBatch(61,21),load);
  assert.equal(b.nextMessageId,'22');
  assert.equal(b.hasMore,true);
  assert.equal(b.fnLinks.has('21'),false);
  assert.deepEqual([...a.items,...b.items].map(x=>+x.messageId),Array.from({length:80},(_,i)=>101-i));
});

test('sparse previews keep moving past four pages and resume at the clipped message',async()=>{
  const requests=[];
  const read=async path=>{
    requests.push(path);
    return publicBatch(Number(path.split('=')[1])-1,3);
  };
  const first=await fillLatest('news',publicBatch(120,12),read);
  assert.equal(first.items.length,40);
  assert.equal(first.nextMessageId,'81');
  assert.equal(requests.length,10);
  const second=await fillLatest('news?before=81',publicBatch(80,3),read);
  assert.equal(second.nextMessageId,'41');
  assert.equal(requests.length,23);
  assert.deepEqual([...first.items,...second.items].map(r=>+r.messageId),Array.from({length:80},(_,i)=>120-i));
});

test('a sparse channel retains a retry cursor at both request and time limits',async()=>{
  const load=async path=>publicBatch(Number(path.split('=')[1])-1,1);
  const page=await fillLatest('news',publicBatch(120,1),load);
  assert.equal(page.items.length,20);
  assert.equal(page.nextMessageId,'101');
  assert.equal(page.hasMore,true);
  const expired=await fillLatest('news',publicBatch(120,3),load,Date.now()-1);
  assert.equal(expired.items.length,3);
  assert.equal(expired.nextMessageId,'118');
  assert.equal(expired.hasMore,true);
});

test('a pending last request cannot make the frontend lose the collected preview',async()=>{
  const first=publicBatch(63,12);
  const slow=()=>new Promise(resolve=>setTimeout(()=>resolve(publicBatch(51,3)),110));
  const partial=await fillLatest('news',first,slow,Date.now()+40);
  assert.equal(partial.items.length,12);
  assert.equal(partial.nextMessageId,'52');
  assert.equal(partial.hasMore,true);
});

test('latest deduplicates overlapping pages and keeps a retry cursor on failed extra requests',async()=>{
  const first=publicBatch(100);
  const result=await fillLatest('news?',first, async p=>p.endsWith('81')?publicBatch(81):publicBatch(62));
  assert.equal(result.items.length,40);
  assert.equal(result.nextMessageId,'61');
  for(const read of [async()=>{throw new Error('test timeout');},async()=>({items:[],fnState:'failed'})]) {
    const partial=await fillLatest('news',first,read);
    assert.equal(partial.items.length,20);
    assert.equal(partial.nextMessageId,first.nextMessageId);
    assert.equal(partial.hasMore,true);
  }
  const done = await fillLatest('news',first,async()=>({items:[],fnState:'empty'}));
  assert.equal(done.hasMore,false);
  const repeated = await fillLatest('news',first,async()=>first);
  assert.equal(repeated.hasMore,false);
  let calls = 0;
  const read = async()=>{calls++;return publicBatch(79);};
  for (const path of ['news?q=film','https://example.org/','news?before=s','news?other=n']) {
    assert.equal(await fillLatest(path,first,read),first);
  }
  const privatePage = {...first,fnAccount:{source:'web'}};
  assert.equal(await fillLatest('news',privatePage,read),privatePage);
  assert.equal(calls,0);
});

test('mixed posts retain transfer links once and show only secondary links under the matching card',async()=>{
  const view=await import('../runtime/channel_view.mjs');
  const h=(tag,props,children)=>({tag,props,children});
  const drive={messageId:27,cloudLinks:[{link:'https://pan.quark.cn/s/example',cloudType:'quark'}]};
  const post={messageId:'27',links:[{url:'https://t.me/example_bot',label:'机器人'},{url:'javascript:bad'}]};
  const group={id:'news',list:[drive],fnChannel:{state:'external',posts:[post]}};
  assert.equal(view.count(group),'(1)');
  assert.equal(view.notice(h,group),null);
  const details=view.relatedLinks(h,group,drive);
  assert.equal(details.props.class,'fn-card-links');
  assert.equal(details.children[0].children,'附加链接（1）');
  assert.deepEqual(details.children[1].children.map(x=>x.props.href),['https://t.me/news/27','https://t.me/example_bot']);
  assert.equal(drive.cloudLinks.length,1);
  assert.equal(view.relatedLinks(h,group,{messageId:26}),null);
  assert.equal(view.relatedLinks(h,{...group,id:'../'},drive),null);
  const page={list:[drive,{messageId:'26'}],fnChannel:{state:'external',
    posts:[{...post,messageId:'25',links:[{url:'https://telegra.ph/example',label:'查看资源'}]}]}};
  group.fnChannel=view.pageNotice(group,page);
  view.appendItems(group,page);
  assert.equal(group.list.length,2);
  assert.equal(view.count(group),' · 2 条资源 · 1 条仅含外链');
  group.fnChannel.posts.push({messageId:'24',links:[{url:'javascript:bad'}]});
  assert.equal(view.count(group),' · 2 条资源 · 1 条仅含外链');
  const notice=view.notice(h,group);
  assert.match(notice.children[0].children[0].children,/^1 条帖子仅含外链/);
  assert.doesNotMatch(JSON.stringify(notice),/example_bot/);
  assert.equal(view.relatedLinks(h,group,drive).tag,'details');
});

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

test('image rendering honors the existing proxy toggle and ignores tampered cached posters', async () => {
  const {notice} = await import('../runtime/channel_view.mjs');
  const original = 'https://cdn5.telesco.pe/file/cover.jpg';
  const calls = [];
  const imageSrc = src => { calls.push(src); return '/api/tele-images/?url=' + encodeURIComponent(src); };
  const show = image => flatten(notice(h, {id:'demo', list:[], fnChannel:{state:'external', posts:[{
    messageId:'7', title:'Example', published:Date.parse('2026-12-20T12:02:10Z'), description:'<b>plain text</b>',
    image, links:[{label:'查看资源',url:'https://telegra.ph/example'}, {label:'更多', url:'https://example.org'}],
  }]}}, null, imageSrc));
  const nodes = show(original);
  const picture = nodes.find(n => n.tag === 'img');
  assert.equal(picture.props.src, '/api/tele-images/?url=' + encodeURIComponent(original));
  assert.equal(picture.props.referrerpolicy, 'no-referrer');
  assert.equal(picture.props.loading, 'lazy');
  const element = {hidden:false};
  picture.props.onError({currentTarget:element});
  assert.equal(element.hidden, true);
  assert.ok(nodes.some(n => n.tag === 'time' && n.props.datetime === '2026-12-20T12:02:10.000Z'));
  assert.ok(nodes.some(n => n.tag === 'p' && n.children === '<b>plain text</b>'));
  assert.ok(nodes.some(n => n.props.href === 'https://t.me/demo/7'));
  assert.ok(nodes.some(n => n.tag === 'summary' && n.children.includes('更多链接')));
  assert.ok(!nodes.some(n => 'innerHTML' in n.props));
  for (const value of [null, 'data:image/svg+xml,x', 'https://127.0.0.1/a.jpg', 'https://evil.example/photo.jpg',
    original + '?next=https://site.example/', original + '#fragment', 'https://cdn1.telesco.pe/file/../bad.jpg']) {
    const fallback = show(value);
    assert.ok(!fallback.some(n => n.tag === 'img'));
    assert.equal(fallback.filter(n => n.props.class === 'fn-external-link').length, 2);
  }
  assert.deepEqual(calls, [original]);
});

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
    assert.equal(cached.fnView, 4);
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

test('only a verified profile without an unfiltered preview triggers the account', async t => {
  const bridge = require('../runtime/telegram_bridge.cjs');
  const history = t.mock.method(bridge, 'history', async () => ({error: 'network'}));
  const {search, service, normalizer} = vendor();
  await search.searchInWeb('/demo_1?');
  t.mock.method(bridge, 'active', () => true);
  await service.checkSearchChannel(42, 1, 'demo_1');
  await Promise.all(['/absent', '/offline', '/demo_11?'].map(path => search.searchInWeb(path)));
  const publicSource = vendor(url => url.includes('?') ? 'tgme_page_extra' : 'data-post="demo_1/5"');
  await publicSource.search.searchInWeb('/demo_1?q=nohit');
  await publicSource.search.searchInWeb('/demo_1?before=4');
  for (const html of ['tgme_channel_info', 'data-post="demo_1/5"', 'tgme_page_extra data-post=']) {
    await vendor(() => html).search.searchInWeb('/demo_1?');
  }
  assert.equal(history.mock.callCount(), 0);
  const view = await import('../runtime/channel_view.mjs');
  for (const keyword of ['', 'term']) {
    const page = await search.searchInWeb('/demo_1?q=' + keyword);
    const result = normalizer.normalizeSearchResult({id:'demo_1',name:'Channel'}, page, keyword);
    assert.equal(result.fnChannel.account.error, 'network');
    assert.match(view.pageWarning(result, keyword), /Telegram/);
  }
  assert.deepEqual(history.mock.calls.map(call => call.arguments), [['demo_1','Sample'], ['demo_1','Sample']]);
});

test('account messages enter the official parser as escaped text with validated buttons', () => {
  const {markup} = require('../runtime/telegram_bridge.cjs');
  const row = {id:'31', date:'2026-01-01T00:00:00Z', text:'Title\n<script>test</script>\nhttps://pan.quark.cn/s/X',
    urls:[['<svg>', 'javascript:test'], ['news', 'https://example.org/?n=2&a=3']],
    buttons:[['Details', 'https://telegra.ph/abc'], ['private','http://localhost/']]};
  assert.equal(markup('bad/channel', [row]), '');
  assert.equal(markup('channel', [{...row,id:'bad'}]), '');
  const html = markup('demo', [row, {...row, id:'22'}]);
  assert.ok(html.indexOf('demo/22') < html.indexOf('demo/31'));
  assert.match(html, /&lt;script&gt;test&lt;\/script&gt;/);
  assert.match(html, /href="https:\/\/pan.quark.cn\/s\/X"/);
  assert.match(html, /inline_button">Details/);
  assert.match(html, /n=2&amp;a=3/);
  assert.doesNotMatch(html, /localhost|<script|javascript:|<svg/);
});

test('private results stay out of both stores even after public refresh and pagination', async t => {
  const view = await import('../runtime/channel_view.mjs?private');
  const changed = [];
  const oldLocal = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const oldSession = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  t.after(() => {
    for (const [name, old] of [['localStorage',oldLocal], ['sessionStorage',oldSession]]) {
      if (old) Object.defineProperty(globalThis, name, old);
      else delete globalThis[name];
    }
  });
  for (const db of ['localStorage','sessionStorage']) Object.defineProperty(globalThis, db, {
    configurable:true, value:{removeItem:k=>changed.push(k),setItem:()=>assert.fail('unexpected persistent write')},
  });
  const account = {handle:'internal'};
  const group = {list:[{}], fnChannel:{state:'native',account}};
  assert.equal(view.privateLinkCache([]), false);
  view.remember('last_resource_list', {resources:[group]});
  assert.deepEqual(new Set(changed), new Set(['last_resource_list','cloud_link_validity_cache_v1']));
  assert.equal(view.privateLinkCache([]), true);
  assert.equal(view.privateLinkCache([{list:[{}]}]), true);
  assert.deepEqual(view.pageNotice(group, {list:[{}]}).account, account);
});
