'use strict';

const {isDeepStrictEqual} = require('node:util');
const {record, qqId} = require('./session-buffer.cjs');
const {expect, shape, scopeOf, token, requestHash, fault, page, safeText} = require('./scoped-state.cjs');

const lifeKeys = ['interests','workMode','diaryEnabled','reflectionEnabled','curiosityEnabled','diaryHour','sleepHour',
  'activeStartHour','activeEndHour','pulseMinutes','exploreIntervalMinutes','proactiveDmEnabled','proactiveGroupEnabled',
  'dailyProactiveLimit','proactiveMinGapMinutes','quietStartHour','quietEndHour','proactiveGroupDailyLimit',
  'proactiveGroupCooldownMinutes'];
const routeKeys = ['defaultModelRoute','socialModelRoute','lifeModelRoute','exploreModelRoute','reviewModelRoute',
  'stickerVisionModelRoute','transcriptionModel'];
const groupFields = ['mode','modelRoute'];
const isLife = key => key.startsWith('life.') && lifeKeys.includes(key.slice(5));
const allow = (key, actor) => actor === 'owner' || isLife(key) && (
  actor === 'scheduler' ? ['life.exploreIntervalMinutes'].includes(key)
    : lifeKeys.slice(0,11).some(field => key === 'life.' + field));

function auditOf(raw) {
  shape(raw, ['actor','scope','reason','requestId']);
  expect(['owner','companion','scheduler'].includes(raw.actor) && token(raw.requestId));
  return {actor:raw.actor, scope:scopeOf(raw.scope), requestId:raw.requestId,
    reason:safeText(raw.reason, 160) ? raw.reason.trim() : '更新伙伴偏好'};
}

function auditValues(config) {
  const values = {};
  for (const field of [...lifeKeys,'explore']) if (Object.hasOwn(config.life ?? {}, field)) values['life.' + field] = config.life[field];
  for (const field of routeKeys) if (Object.hasOwn(config, field)) values[field] = config[field];
  for (const field of ['maxBubbles','allowGuestPrivate','allowOwnerPrivate','allowMemberAt']) {
    if (Object.hasOwn(config, field)) values[field] = config[field];
  }
  for (const [id, policy] of Object.entries(config.groupPolicies ?? {})) {
    if (!qqId(id) || !record(policy)) continue;
    for (const key of groupFields) if (Object.hasOwn(policy,key)) values['groupPolicies.' + id + '.' + key] = policy[key];
  }
  return values;
}

function verifyAuditActor(metadata, previous, next) {
  if (!metadata || metadata.actor === 'owner') return;
  const {life:beforeLife = {},...before} = previous;
  const {life:afterLife = {},...after} = next;
  if (!isDeepStrictEqual(before,after) || [...new Set([...Object.keys(beforeLife),...Object.keys(afterLife)])]
      .some(key => !isDeepStrictEqual(beforeLife[key],afterLife[key]) && !allow('life.' + key,metadata.actor))) {
    throw fault('PERMISSION_DENIED');
  }
}

function safeValue(value) {
  if (value == null || typeof value === 'boolean' || Number.isFinite(value)) return true;
  if (typeof value === 'string') return value === '' || safeText(value, 180) ||
    /^[\w.-]+\/[\w.-]+$/u.test(value);
  if (Array.isArray(value)) return value.length <= 10 && value.every(safeValue);
  return record(value) && Object.values(value).every(safeValue);
}

function emptyAudit() { return {changes:[], stamps:{}, requests:{}}; }

function auditRequest(history, operation, metadata, data) {
  if (!metadata) return {};
  const id = requestHash([operation, metadata.scope, metadata.requestId]);
  const mark = requestHash(data);
  const previous = history.requests[id];
  if (previous && previous.mark !== mark) throw fault('IDEMPOTENCY_CONFLICT');
  return {id, mark, previous};
}

function prepareAudit(history, current, next, metadata, request, undoOf) {
  const before = auditValues(current.config), after = auditValues(next.config);
  const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter(key => !isDeepStrictEqual(before[key], after[key]));
  verifyAuditActor(metadata,current.config,next.config);
  const audit = structuredClone(history);
  for (const key of changed) audit.stamps[key] = next.configVersion;
  const keys = changed.filter(key => safeValue(before[key]) && safeValue(after[key]));
  // A missing key is encoded by omission, preserving the difference from a null route.
  const select = values => Object.fromEntries(keys.filter(key => Object.hasOwn(values, key)).map(key => [key,values[key]]));
  if (metadata && keys.length) {
    audit.changes.push({id:request.id, scope:metadata.scope, actor:metadata.actor, at:Date.now(),
      fromVersion:current.configVersion, toVersion:next.configVersion,
      keys, before:select(before), after:select(after), reason:metadata.reason, ...(undoOf ? {undoOf} : {})});
  }
  if (request.id) audit.requests[request.id] = {mark:request.mark, version:next.configVersion};
  return audit;
}

function listAudit(history, input) {
  shape(input, ['scope','limit','cursor']);
  const scope = scopeOf(input.scope);
  const items = history.changes.filter(change => isDeepStrictEqual(change.scope, scope)).toReversed();
  return page(items, input, ['config/audit',scope]);
}

function undoConfig(history, input, current, actor) {
  expect(token(input.changeId));
  const change = history.changes.find(item => item.id === input.changeId);
  if (!change || !isDeepStrictEqual(change.scope, input.scope) || actor !== 'owner' && change.actor !== actor ||
      change.keys.some(key => !allow(key, actor))) throw fault('PERMISSION_DENIED');
  if (change.keys.some(key => history.stamps[key] !== change.toVersion)) {
    throw fault('REVISION_CONFLICT', {currentVersion:current.configVersion});
  }
  const config = structuredClone(current.config);
  for (const key of change.keys) {
    const parts = key.split('.');
    const field = parts.pop();
    const entry = parts.reduce((item, part) => item[part] ??= {}, config);
    if (Object.hasOwn(change.before, key)) entry[field] = structuredClone(change.before[key]);
    else delete entry[field];
  }
  return config;
}

module.exports = {auditOf, emptyAudit, auditRequest, prepareAudit, listAudit, undoConfig};
