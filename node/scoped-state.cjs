'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {atomicWrite, record, qqId} = require('./session-buffer.cjs');

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const token = (value, max = 160) => typeof value === 'string' && value.length <= max &&
  /^[\p{L}\p{N}_@.+:-]+$/u.test(value);
const millis = value => Number.isSafeInteger(value) && value >= 0;
const finiteRange = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const errors = {
  INVALID_INPUT: '请求字段无效。',
  REVISION_CONFLICT: '记录已更新，请重新读取。',
  IDEMPOTENCY_CONFLICT: '该请求编号已用于不同内容。',
  SCOPE_CHANGED: '会话范围已改变。',
  PERMISSION_DENIED: '当前会话无权执行此操作。',
  BUDGET_EXCEEDED: '已达到主人允许的探索额度。',
  OUTCOME_UNKNOWN: '操作结果需要先对账。',
  CAPABILITY_UNAVAILABLE: '当前环境无法执行此能力。',
};

function fault(code, extra = {}) {
  return Object.assign(Error(errors[code] ?? '操作不可用。'), {
    code, rpcCode: code === 'INVALID_INPUT' ? -32602 : -32000, definite: true, rpcData: {code, ...extra},
  });
}

function expect(valid) {
  if (!valid) throw fault('INVALID_INPUT');
}

function shape(value, keys) {
  expect(record(value) && Object.keys(value).every(key => keys.includes(key)));
}

function scopeOf(value) {
  shape(value, ['selfId', 'bindingId', 'botId', 'roomKey']);
  const {selfId, bindingId, botId, roomKey} = value;
  const parts = typeof roomKey === 'string' && /^(?:group|private):(\d{1,16})$/u.exec(roomKey);
  expect(typeof selfId === 'string' && qqId(selfId) && token(bindingId) && token(botId) && parts && qqId(parts[1]));
  return {selfId, bindingId, botId, roomKey};
}

function sourceOf(value, scope) {
  shape(value, ['eventId', 'at', 'kind', 'visibility', 'groupId', 'evidenceRef']);
  expect(token(value.eventId) && millis(value.at) && token(value.evidenceRef)
    && ['inbound', 'receipt', 'verified', 'correction', 'web'].includes(value.kind)
    && ['private', 'group', 'public'].includes(value.visibility));
  const group = scope.roomKey.startsWith('group:') ? scope.roomKey.slice(6) : null;
  if ((value.visibility === 'private' && group) ||
      (value.visibility === 'group' ? !group || value.groupId !== group : value.groupId !== undefined)) {
    throw fault('SCOPE_CHANGED');
  }
  return value;
}

const controls = /[\p{Cc}\p{Cf}]/u;
const privateText = /(?:[a-z]+:\/\/|[\\/]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:token|password|secret|api[_-]?key|密钥|口令|密码|令牌)\s*[:=：]|\b(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,})/iu;
const safeText = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.trim().length <= max && !controls.test(value) && !privateText.test(value);

function checkRevision(input, current) {
  expect(millis(input));
  if (input !== (current?.revision ?? 0)) throw fault('REVISION_CONFLICT', {currentRevision: current?.revision ?? 0});
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!record(value)) return value;
  return Object.fromEntries(Object.keys(value).toSorted().map(key => [key, canonical(value[key])]));
}

function requestHash(value) {
  return hash(canonical(value));
}

function page(rows, {limit = 40, cursor}, query) {
  expect(Number.isInteger(limit) && limit >= 1 && limit <= 100);
  const key = requestHash(query);
  let offset = 0;
  if (cursor !== undefined && cursor !== null) {
    const match = typeof cursor === 'string' && /^([a-f0-9]{64}):(\d{1,9})$/u.exec(cursor);
    expect(match && match[1] === key);
    offset = Number(match[2]);
  }
  const items = rows.slice(offset, offset + limit);
  return {items, nextCursor: offset + limit < rows.length ? key + ':' + (offset + limit) : null};
}

class ScopedState {
  constructor(root, {simulated = false} = {}) {
    this.directory = path.join(root, simulated ? 'companion-simulated' : 'companion');
  }

  load(scope) {
    const normalized = scopeOf(scope);
    const file = path.join(this.directory, hash(Object.values(normalized)) + '.json');
    const dir = fs.lstatSync(this.directory, {throwIfNoEntry: false});
    if (dir && !dir.isDirectory()) throw fault('INVALID_INPUT');
    const info = fs.lstatSync(file, {throwIfNoEntry: false});
    if (info && !info.isFile()) throw fault('INVALID_INPUT');
    const state = info ? JSON.parse(fs.readFileSync(file, 'utf8')) :
      {format: 1, scope: normalized, requests: {}, people: {}, care: {}, routes: {}};
    if (state.format !== 1 || !isDeepStrictEqual(state.scope, normalized)) throw fault('SCOPE_CHANGED');
    return {file, state};
  }

  transact(scope, operation, requestId, params, apply, replay = result => result) {
    expect(token(requestId));
    const {file, state} = this.load(scope);
    const id = hash([operation, requestId]);
    const fingerprint = requestHash(params);
    const seen = state.requests[id];
    if (seen) {
      if (seen.fingerprint !== fingerprint) throw fault('IDEMPOTENCY_CONFLICT');
      return replay(structuredClone(seen.result));
    }
    const result = apply(state);
    state.requests[id] = {fingerprint, result};
    atomicWrite(file, JSON.stringify(state), {durable:true});
    return structuredClone(result);
  }
}

module.exports = {ScopedState, fault, expect, shape, token, millis, finiteRange, scopeOf, sourceOf,
  requestHash, checkRevision, page, safeText};
