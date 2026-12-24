'use strict';

const http = require('node:http');
const {AsyncLocalStorage} = require('node:async_hooks');
const {publicURL} = require('./channel_links.cjs');

const current = new AsyncLocalStorage();
const header = 'x-cloudsaver-search';
const wrapped = Symbol('cloudsaver.request');

function bind(server) {
  if (server[wrapped] || !process.env.CLOUDSAVER_NATIVE_PORT) return;
  server[wrapped] = true;
  const emit = server.emit;
  server.emit = function (event, ...args) {
    if (event !== 'request') return emit.call(this, event, ...args);
    const request = args[0];
    const key = request.headers[header];
    delete request.headers[header];
    const eligible = request.method === 'GET' && /^\/search(?:\?|$)/.test(request.url) &&
      typeof key === 'string' && /^[A-Za-z0-9_-]{43}$/.test(key);
    return current.run(eligible ? key : null, () => emit.call(this, event, ...args));
  };
}

// The key is minted per authenticated search by our gateway. No Telegram
// credentials or session strings ever cross into the official Node process.
async function history(channel, title) {
  const key = current.getStore();
  const port = Number(process.env.CLOUDSAVER_NATIVE_PORT);
  if (!key || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  try {
    const result = await new Promise((resolve, reject) => {
      const req = http.request({host: '127.0.0.1', port, method: 'POST', agent: false,
        path: '/_CloudSaver/telegram/fallback', signal: AbortSignal.timeout(46000),
        headers: {[header]:key, 'Content-Type':'application/json'}}, res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => {
          data += chunk;
          if (data.length > 2_000_000) res.destroy(new Error('Oversize history'));
        });
        res.on('error', reject);
        res.on('end', () => {
          try { resolve(JSON.parse(data)); } catch { reject(new Error('Unavailable')); }
        });
      });
      req.on('error', reject);
      req.end(JSON.stringify({channel, title}));
    });
    if (result.error === 'admin') return null;
    if (result.error) return {error: result.error};
    if (result.channel !== channel.toLowerCase() || !Array.isArray(result.rows)) return null;
    return result;
  } catch {
    return {error: 'network'};
  }
}

function escape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Feed only message-local text, validated links and dates into the same upstream
// parser as a public page. No publisher-provided markup, styles or scripts.
function markup(id, rows) {
  if (!/^[a-zA-Z0-9_]{1,32}$/.test(id)) return '';
  // Telegram HTML is oldest first. The native parser reverses it for the UI.
  return [...rows].reverse().map(row => {
    if (!/^[1-9]\d{0,10}$/.test(row.id)) return '';
    const known = new Set();
    const link = ([label, raw], button = false) => {
      const url = publicURL(raw);
      if (!url || known.has(url)) return '';
      known.add(url);
      return '<a href="' + escape(url) + '"' + (button ? ' class="tgme_widget_message_inline_button"' : '') +
        '>' + escape(label || url) + '</a>';
    };
    let body = '';
    for (const piece of row.text.split(/(https?:\/\/[^\s<>"'，。；、（）【】]+)/ig)) {
      body += /^https?:\/\//i.test(piece) && publicURL(piece) ? link(['', piece]) : escape(piece).replace(/\n/g, '<br>');
    }
    for (const entry of row.urls) body += link(entry);
    const buttons = row.buttons.map(entry => link(entry, true)).join('');
    // CloudSaver 0.9.3 inspects body anchors for native cloud links.
    const targets = row.buttons.map(([,raw]) => publicURL(raw)).filter(Boolean)
      .map(url => '<a href="' + escape(url) + '">' + escape(url) + '</a>').join('');
    return '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message" data-post="' +
      id + '/' + row.id + '"><div class="tgme_widget_message_text js-message_text">' +
      (body || '频道消息') + targets + '</div>' + buttons +
      '<a class="tgme_widget_message_date"><time datetime="' + escape(row.date) +
      '"></time></a></div></div>';
  }).join('');
}

module.exports = {bind, history, markup, active: () => Boolean(current.getStore())};
