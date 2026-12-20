'use strict';

// Only inspect anchors inside one public Telegram post. No link is followed
// by the server, passed to a drive provider, or interpreted as HTML.
const {isIP} = require('node:net');
// Bound an individual message, never the number of pages a user can load.
const maxLinks = 100;
const clean = (value, max) => String(value || '').replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
  .replace(/\s+/g, ' ').trim().slice(0, max);

function publicURL(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(value)) return '';
  // Some Telegram inline buttons use an app deep link. Map only this small
  // public bot-start form to HTTPS. Never hand arbitrary protocols to a client.
  const bot = /^tg:\/\/resolve\?domain=([A-Za-z0-9_]{1,32})&((?:start|startapp)=[\w-]{1,512})$/i.exec(value);
  if (bot) return 'https://t.me/' + bot[1] + '?' + bot[2];
  if (!/^https?:\/\/[^/]/i.test(value)) return '';
  try {
    const url = new URL(value);
    const host = url.hostname.replace(/\.$/, '');
    if (url.username || url.password || !host.includes('.') || host.startsWith('[') || isIP(host) ||
        /\.(?:local|localhost|internal)$/i.test(host) || url.href.length > 2048) return '';
    return url.href;
  } catch {
    return '';
  }
}

function postLinks(id, messageId, buttons, body, cloudLinks) {
  const seen = new Set((cloudLinks || []).map(item => publicURL(item.link)));
  const links = [];
  for (const entries of [buttons, body]) {
    for (const entry of entries) {
      const url = publicURL(entry.href);
      if (!url || seen.has(url)) continue;
      const {hostname, pathname, search} = new URL(url);
      const label = clean(entry.label, 64);
      if (/^(?:www\.)?(?:t\.me|telegram\.me)$/i.test(hostname)) {
        const path = pathname.replace(/^\/(?:s\/)?/i, '').replace(/\/$/, '').toLowerCase();
        if (path === id.toLowerCase() + '/' + messageId ||
            (!search && (path === id.toLowerCase() || label.startsWith('@')))) continue;
      }
      seen.add(url);
      const text = /^https?:\/\//i.test(label) ? '' : label;
      links.push({label: text || '打开链接 ' + (links.length + 1), url, button: entries === buttons});
      if (links.length >= maxLinks) return links;
    }
  }
  return links;
}

// Keep only the preview from this post. Never load an external page or use
// a publisher-provided URL as an image. The browser rechecks cached values.
function postPreview($, owned, item, excerpt) {
  const meta = {};
  const media = owned('.tgme_widget_message_photo_wrap, .tgme_widget_message_video_thumb, .link_preview_image');
  for (const node of media) {
    const style = $(node).attr('style') || '';
    const image = /background-image:\s*url\(['"]?(https:\/\/cdn\d{1,2}\.(?:telesco\.pe|cdn-telegram\.org)\/file\/[\w-]{1,1024}\.(?:jpe?g|webp|png))['"]?\)/i.exec(style);
    if (image) {
      meta.image = image[1];
      break;
    }
  }
  const time = Date.parse(item.pubDate);
  if (Number.isFinite(time)) meta.published = time;
  const body = owned('.tgme_widget_message_text')[0];
  if (body) {
    const text = $(body).clone();
    text.find('.tgme_widget_message, blockquote, a').remove();
    text.find('br').replaceWith('\n');
    const title = clean(item.title, 256).replace(/&amp;/g, '&');
    const lines = [];
    for (const raw of text.text().split('\n')) {
      const line = clean(raw, 220);
      if (!/[\p{L}\p{N}]/u.test(line) || line === title || line === excerpt ||
          /(?:https?|tg|ed2k|magnet):/i.test(line)) continue;
      if (/(?:投稿|搜索|机场|标签|网址|链接|推广|广告|进群|加群|关注|频道|提取码|访问码|密码|口令|播出进度)\s*[:：]/.test(line) ||
          /(?:[:：]\s*(?:none|null|unknown|未知|暂无)?|^#.*)$/i.test(line)) continue;
      if (!lines.includes(line)) lines.push(line);
      if (lines.length === 5) break;
    }
    if (lines.length) meta.description = lines.join('\n').slice(0, 256);
  }
  return meta;
}

function extractLinks($, id, items) {
  const links = new Map();
  const posts = new Map(items.map(item => [String(item.messageId), item]));
  const header = $('.tgme_channel_info_header_username').first().text().trim().toLowerCase();
  $('.tgme_widget_message[data-post]').each((_, element) => {
    const node = $(element);
    const match = /^([a-z0-9_]{1,32})\/(\d{1,20})$/i.exec(node.attr('data-post') || '');
    if (!match || !posts.has(match[2]) || node.parents('.tgme_widget_message').length) return;
    // Telegram can use a different public alias in data-post. Require the
    // requested header and the corresponding post owner before accepting it.
    const owner = match[1].toLowerCase();
    if (owner !== id.toLowerCase() && (header !== '@' + id.toLowerCase() ||
        node.find('a.tgme_widget_message_owner_name').first().attr('href')?.toLowerCase() !== 'https://t.me/' + owner)) return;
    const owned = selector => node.find(selector).toArray()
      .filter(child => $(child).closest('.tgme_widget_message')[0] === element);
    const collect = selector => owned(selector).map(anchor => ({
      href: $(anchor).attr('href'), label: $(anchor).text(),
    }));
    const result = postLinks(id, match[2], collect('a.tgme_widget_message_inline_button[href]'),
      collect('.tgme_widget_message_text a[href]'), posts.get(match[2]).cloudLinks);
    if (!result.length) return;
    // Multiple editions can share a title and URL. Pass only a short plain
    // quote from the same post so the version or episode count stays visible.
    const quote = owned('.tgme_widget_message_text blockquote')[0];
    const excerpt = quote && clean($(quote).text(), 110);
    const show = excerpt && !/(?:https?|tg|ed2k|magnet):/i.test(excerpt);
    links.set(match[2], {links: result, ...(show ? {excerpt} : {}),
      ...postPreview($, owned, posts.get(match[2]), excerpt)});
  });
  return links;
}

module.exports = {publicURL, postLinks, extractLinks};
