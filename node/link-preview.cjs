const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const {BlockList, isIP} = require('node:net');
const {clip, invalid} = require('./session-buffer.cjs');

const BODY_BYTES = 512 * 1024;
const TIMEOUT = 6000;
const CACHE_TTL = 15 * 60_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const nonPublic = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) {
  nonPublic.addSubnet(address, prefix, 'ipv4');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  nonPublic.addSubnet(address, prefix, 'ipv6');
}

function publicIp(address) {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, 'ipv4');
  return family === 6 && globalV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6');
}

function hostnameOf(url) {
  return url.hostname.replace(/^\[|\]$/g, '');
}

function publicUrl(value, base) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2100) return null;
  const authority = value.trim().replace(/[\t\r\n]/g, '').match(/^(?:https?:)?[/\\]{2,}([^/\\?#]*)/i)?.[1];
  if (authority?.includes('@')) return null;
  let url;
  try { url = new URL(value, base); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      (url.port && !['80', '443'].includes(url.port)) || url.href.length > 2100) return null;
  const host = hostnameOf(url).replace(/\.$/, '').toLowerCase();
  if (isIP(host) ? !publicIp(host) : !host.includes('.') || /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/.test(host)) return null;
  return url;
}

const entities = new Map(Object.entries({amp: '&', apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', copy: '©'}));
function decodeEntities(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (matched, name) => {
    if (!name.startsWith('#')) return entities.get(name.toLowerCase()) ?? matched;
    const hex = name[1].toLowerCase() === 'x';
    const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
  });
}

// Quoted attribute values may contain literal angle brackets.
const attributesPattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
function attributes(value) {
  const result = Object.create(null);
  for (const [, key, double, single, bare] of value.matchAll(attributesPattern)) {
    result[key.toLowerCase()] ??= decodeEntities(double ?? single ?? bare ?? '');
  }
  return result;
}

function cleanText(value, size) {
  return clip(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim(), size);
}

function visibleText(value, size) {
  return cleanText(decodeEntities(value.replace(/<\/?[a-z](?:"[^"]*"|'[^']*'|[^"'<>])*>/gi, ' ')), size);
}

function summarize(bytes, contentType) {
  const charset = contentType.match(/\bcharset\s*=\s*["']?([^"'\s;]+)/i)?.[1] ||
    bytes.subarray(0, 2048).toString('latin1').match(/<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i)?.[1];
  let source;
  try { source = new TextDecoder(charset || 'utf-8').decode(bytes); }
  catch { source = bytes.toString('utf8'); }
  if (/^text\/plain(?:\s*;|$)/i.test(contentType)) return {title: '', description: '', excerpt: cleanText(source, 1200), siteName: ''};

  const html = source.replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .replace(/<(script|style|template|noscript|iframe|svg)\b(?:"[^"]*"|'[^']*'|[^"'<>])*>[\s\S]*?(?:<\/\1\s*>|$)/gi, ' ');
  const properties = new Map();
  for (const [, tag] of html.matchAll(/<meta\b((?:"[^"]*"|'[^']*'|[^"'<>])*)>/gi)) {
    const {name, property, content} = attributes(tag);
    const key = (property || name || '').toLowerCase();
    if (content && !properties.has(key)) properties.set(key, visibleText(content, 1200));
  }
  const title = html.match(/<title\b[^<>]*>([\s\S]*?)(?:<\/title\s*>|$)/i)?.[1] || '';
  const body = html.match(/<body\b[^<>]*>([\s\S]*)/i)?.[1] ?? html.replace(/<head\b[^<>]*>[\s\S]*?(?:<\/head\s*>|$)/i, ' ');
  const main = body.match(/<main\b[^<>]*>([\s\S]*?)(?:<\/main\s*>|$)/i)?.[1] ??
    body.match(/<article\b[^<>]*>([\s\S]*?)(?:<\/article\s*>|$)/i)?.[1] ?? body;
  return {title: clip(properties.get('og:title') || visibleText(title, 300), 300),
    description: properties.get('og:description') || properties.get('description') || '',
    excerpt: visibleText(main.replace(/<title\b[^<>]*>[\s\S]*?(?:<\/title\s*>|$)/gi, ' '), 1200),
    siteName: clip(properties.get('og:site_name'), 150)};
}

function requestPage(url, address, signal, imageLimit) {
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    // Keep the hostname for Host and TLS. The socket may only use the address already checked for this hop.
    const request = transport.get(url, {signal, agent: false, autoSelectFamily: false,
      headers: {accept: imageLimit ? 'image/png,image/jpeg,image/webp,image/gif' : 'text/html, application/xhtml+xml, text/plain', 'accept-encoding': 'identity', 'user-agent': 'CindyQQLinkPreview/3.5'},
      lookup: (_hostname, options, callback) => options.all ? callback(null, [address]) : callback(null, address.address, address.family)
    }, response => {
      const status = response.statusCode;
      const {location, 'content-type': type, 'content-encoding': encoding} = response.headers;
      const contentType = clip(type, 200);
      response.on('error', reject);
      if (REDIRECTS.has(status) && location) {
        resolve({location});
        response.destroy();
        return;
      }
      if (status < 200 || status >= 300 || (imageLimit ? !/^image\/(?:png|jpeg|webp|gif)(?:\s*;|$)/i.test(contentType) : contentType && !/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:\s*;|$)/i.test(contentType)) ||
          (encoding && encoding.toLowerCase() !== 'identity')) {
        reject(invalid('网页响应状态或正文格式不适合生成预览。'));
        response.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      const finish = () => resolve({contentType, bytes: Buffer.concat(chunks, size)});
      response.on('data', chunk => {
        if (imageLimit && size + chunk.length > imageLimit) {
          reject(invalid('网图超过大小限制')); response.destroy(); return;
        }
        const part = imageLimit ? chunk : chunk.subarray(0, BODY_BYTES - size);
        chunks.push(part);
        size += part.length;
        if (!imageLimit && size === BODY_BYTES) { finish(); response.destroy(); }
      });
      response.on('end', finish);
    });
    request.on('error', reject);
  });
}

class LinkPreview {
  constructor({lookup = dns.lookup, now = Date.now} = {}) {
    this.lookup = lookup;
    this.now = now;
    this.cache = new Map();
    this.pending = new Map();
  }

  async fetch({url: value}) {
    const url = publicUrl(value);
    if (!url) throw invalid('网页预览只接受公开 HTTP(S) 地址。');
    url.hash = '';
    const key = url.href;
    const cached = this.cache.get(key);
    this.cache.delete(key);
    if (cached?.expires > this.now()) {
      this.cache.set(key, cached);
      return cached.result;
    }
    if (this.pending.has(key)) return this.pending.get(key);
    const job = this.load(url).then(result => {
      this.cache.set(key, {result, expires: this.now() + CACHE_TTL});
      if (this.cache.size > 64) this.cache.delete(this.cache.keys().next().value);
      return result;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, job);
    return job;
  }

  fetchImage(value, limit) {
    const url = publicUrl(value);
    if (!url) throw invalid('网图需要公开 HTTP(S) 地址');
    return this.load(url,limit);
  }

  async load(url, imageLimit, allowUrl) {
    const controller = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(invalid('网页预览超时。'));
        controller.abort();
      }, TIMEOUT);
    });
    try { return await Promise.race([this.follow(url, controller.signal,imageLimit,allowUrl), deadline]); }
    catch (error) {
      if (error.rpcCode) throw error;
      throw invalid('无法读取公开网页。');
    } finally { clearTimeout(timer); }
  }

  async follow(url, signal,imageLimit,allowUrl) {
    for (let hop = 0; hop <= 3; hop++) {
      if (allowUrl && !allowUrl(url)) throw invalid('网页来源未获允许。');
      const host = hostnameOf(url);
      const family = isIP(host);
      const addresses = family ? [{address: host, family}] : await this.lookup(host, {all: true, verbatim: true});
      signal.throwIfAborted();
      if (!addresses.length || addresses.some(({address, family}) => !publicIp(address) || isIP(address) !== family)) {
        throw invalid('网页域名解析到非公开 IP 地址。');
      }
      const page = await requestPage(url, addresses.find(address => address.family === 4) || addresses[0], signal,imageLimit);
      if (imageLimit && !page.location) return page;
      if (!page.location) return {ok: true, url: url.href, ...summarize(page.bytes, page.contentType), contentType: page.contentType};
      if (hop === 3) throw invalid('网页重定向超过 3 次。');
      url = publicUrl(page.location, url);
      if (!url) throw invalid('网页重定向指向非公开地址。');
      url.hash = '';
    }
  }
}

module.exports = {LinkPreview, publicUrl, decodeEntities, attributes};
