'use strict';

// Adapters for the pinned CloudSaver 0.9.3 modules. Observe only the response
// already fetched by CloudSaver, with its own proxy, timeout and authorization.
const {AsyncLocalStorage} = require('node:async_hooks');
const {extractLinks} = require('./channel_links.cjs');
const telegram = /^https:\/\/(?:t\.me|telegram\.me)\/s\/?$/i;
const username = /^[a-zA-Z0-9_]{1,32}$/;

function previewProfile($, id) {
  if (!username.test(id)) return '';
  const counter = $('.tgme_page_extra').first().text().trim();
  if (!/^[\d\s.,]+[KMB]?\s*subscribers?$/i.test(counter)) return '';
  // Contact pages and groups can have a title and a View in Telegram button.
  // Require a matching public identifier as well as a channel subscriber count.
  const preview = $('.tgme_page_context_link').first().attr('href') || '';
  const action = $('.tgme_page_action a').first().attr('href') || '';
  const key = id.toLowerCase();
  if (preview.toLowerCase() !== '/s/' + key && action.toLowerCase() !== 'tg://resolve?domain=' + key) return '';
  return $('.tgme_page_title').first().text().trim().slice(0, 160);
}

function latestGroup(channel, page, result) {
  if (!username.test(channel.id)) return result;
  const native = Boolean(result?.list.length);
  if (native && !page.fnLinks?.size) return result;
  const {id, name, index} = channel;
  const items = page.items;
  const posts = [];
  for (const item of items) {
    const messageId = String(item.messageId);
    if (!/^\d{1,20}$/.test(messageId)) continue;
    const {links, excerpt} = page.fnLinks?.get(messageId) || {};
    if (native && !links?.length) continue;
    const title = String(item.title || '').replace(/\s+/g, ' ').trim().slice(0, 96);
    posts.push({messageId, title, ...(links?.length ? {links} : {}), ...(excerpt ? {excerpt} : {})});
  }
  const state = posts.some(post => post.links) ? 'external' :
    items.length ? 'no_links' : page.fnState || 'failed';
  const fnChannel = {state, count: items.length, posts};
  if (native) return posts.length ? {...result, fnChannel} : result;
  const more = Boolean(result?.hasMore && Number(result.nextMessageId) > 1);
  return {
    id, index, list: [], ...result,
    channelInfo: {name, channelLogo: page.channelLogo || '', ...result?.channelInfo,
      channelId: id, channelUrl: 'https://t.me/' + id},
    nextMessageId: more ? result.nextMessageId : '', hasMore: more,
    fnChannel,
  };
}

function install(load) {
  const {config} = load('./config');
  const {Searcher} = load('./services/Searcher');
  const {SettingService} = load('./services/SettingService');
  const normalizer = load('./services/search/normalizeResult');
  const factory = load('./shared/http/HttpClientFactory');
  const cheerio = load('cheerio');
  const patterns = config.cloudPatterns;
  const extend = (name, extra) => {
    patterns[name] = new RegExp(patterns[name].source + '|' + extra.source, patterns[name].flags);
  };
  extend('yidong', /https?:\/\/yun\.139\.com\/shareweb\/[^\s<>"]+/);
  extend('hdhive', /https?:\/\/re0\.me\/resource\/[^\s<>"]+/);

  // Detection uses a short-lived client. The searcher can reuse its client
  // across many concurrent channels and replace it after a proxy change.
  const requests = new AsyncLocalStorage();
  const observed = new WeakSet();
  function observe(client) {
    if (!client || observed.has(client)) return client;
    observed.add(client);
    client.interceptors.response.use(response => {
      const context = requests.getStore();
      const html = response.data;
      if (!context || typeof html !== 'string' || response.status !== 200) return response;
      const path = String(response.config.url || '');
      const id = path.split('?')[0].replace(/^\//, '');
      if (context.search && username.test(id) && !/[?&]q=[^&]/.test(path) && html.includes('data-post=')) {
        context.html = html;
        context.id = id;
      }
      if (html.includes('tgme_page_extra') && !html.includes('data-post=')) {
        context.profile = previewProfile(cheerio.load(html), id);
        context.id = id;
      }
      if (html.includes('tgme_channel_info') && !html.includes('data-post=')) context.empty = true;
      return response;
    });
    return client;
  }

  const create = factory.createStandardHttpClient;
  factory.createStandardHttpClient = function (options, ...args) {
    const client = create.call(this, options, ...args);
    return telegram.test(options?.baseURL) ? observe(client) : client;
  };
  if (telegram.test(Searcher.instance?.api?.defaults?.baseURL)) observe(Searcher.instance.api);

  const check = SettingService.prototype.checkSearchChannel;
  SettingService.prototype.checkSearchChannel = async function (...args) {
    const context = {};
    const result = await requests.run(context, () => check.apply(this, args));
    const data = result.data;
    if (data?.reason !== 'invalid' || !context.profile || context.id !== data.channelId) return result;
    return {...result, data: {...data, valid: true, reason: 'preview_unavailable',
      channelName: context.profile, previewAvailable: false,
      message: '频道存在，Telegram 未提供公开消息预览，请在客户端查看。'}};
  };

  const search = Searcher.prototype.searchInWeb;
  Searcher.prototype.searchInWeb = async function (...args) {
    const context = {search: true};
    const result = await requests.run(context, () => search.apply(this, args));
    if (result.items.length) {
      if (!context.html) return result;
      const fnLinks = extractLinks(cheerio.load(context.html), context.id, result.items);
      return fnLinks.size ? {...result, fnLinks} : result;
    }
    return {...result, fnState: context.profile ? 'limited' : context.empty ? 'empty' : 'failed'};
  };

  const normalize = normalizer.normalizeSearchResult;
  normalizer.normalizeSearchResult = function (channel, page, keyword) {
    const result = normalize(channel, page, keyword);
    return keyword ? result : latestGroup(channel, page, result);
  };
}

module.exports = {install, latestGroup, previewProfile};
