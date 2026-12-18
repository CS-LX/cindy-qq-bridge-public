'use strict';

const {domainToASCII} = require('node:url');
const {isIP} = require('node:net');
const {publicUrl} = require('./link-preview.cjs');
const {expect, shape, millis} = require('./scoped-state.cjs');

const defaultExplore = Object.freeze({
  enabled: false, dailyQueries: 0, dailyCostMicros: 0, currency: 'CNY', allowedHosts: [], maxPagesPerQuery: 4,
});

function site(value) {
  if (typeof value !== 'string' || value.length > 253 || /[:/\\@\s]/u.test(value)) return '';
  const host = domainToASCII(value).replace(/\.$/u,'').toLowerCase();
  if (!host || isIP(host) || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(host)) return '';
  return publicUrl('https://' + host) ? host : '';
}

function explorePolicy(value) {
  shape(value,Object.keys(defaultExplore));
  const settings = {...defaultExplore,...value};
  expect(typeof settings.enabled === 'boolean' && millis(settings.dailyQueries) && settings.dailyQueries <= 100
    && millis(settings.dailyCostMicros) && typeof settings.currency === 'string' && /^[A-Z]{3}$/u.test(settings.currency)
    && Array.isArray(settings.allowedHosts) && settings.allowedHosts.length <= 30
    && Number.isInteger(settings.maxPagesPerQuery) && settings.maxPagesPerQuery >= 1 && settings.maxPagesPerQuery <= 4);
  const hosts = settings.allowedHosts.map(site);
  expect(hosts.every(Boolean));
  return {...settings,allowedHosts:[...new Set(hosts)]};
}

function canonicalUrl(raw, policy) {
  const url = publicUrl(raw);
  const host = url && site(url.hostname);
  if (!host || policy && !policy.allowedHosts.includes(host)) return null;
  url.hostname = host;
  url.hash = '';
  for (const key of [...url.searchParams.keys()]) {
    if (/(?:^|[_-])(?:token|key|auth|password|secret|signature|session|bearer|credential)(?:$|[_-])/iu.test(key)) return null;
    if (/^(?:utm_.+|fbclid|gclid)$/iu.test(key)) url.searchParams.delete(key);
  }
  url.searchParams.sort();
  return url;
}

module.exports = {defaultExplore, explorePolicy, canonicalUrl};
