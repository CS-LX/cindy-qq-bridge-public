'use strict';

const {ScopedState, fault, expect, shape, token, millis, finiteRange, scopeOf, sourceOf,
  requestHash, checkRevision, page, safeText} = require('./scoped-state.cjs');
const {reduceEmotion, classifyInbound} = require('./affect-engine.cjs');
const {atomicWrite} = require('./session-buffer.cjs');

const HOUR = 3_600_000;
const moods = ['neutral','teasing','hurt','sad','repair','warm','comfort','task','joy'];
const styles = ['default','brief','clarify','listen'];
const careKinds = ['followup','confide','share'];
const purposes = ['canonical','group','judge','vision','transcription','life','explore','review'];
const careFields = ['id','revision','source','topic','dueAt','expiresAt','kind','state','attempts','lastReceiptId'];
const routeFields = ['agent','agentKind','providerId','model','modelGroup','effort','fastMode','agentDeviceId','label'];
const transitions = {
  open: ['reserved','resolved','paused','expired'],
  reserved: ['open','sent','resolved','paused','expired'],
  sent: ['reserved','resolved','paused','expired'],
  paused: ['open','resolved','expired'],
  resolved: [],
  expired: [],
};
const shanghaiDay = at => new Date(at + 8 * HOUR).toISOString().slice(0, 10);
const groupScope = scope => scope.roomKey.startsWith('group:');
const revision = value => (value?.revision ?? 0) + 1;
const emptyProfile = memberId => ({revision: 0, memberId, trust: 0, lastSeen: 0, traits: [], style: 'default'});
const personFor = (state, memberId) => state.people[JSON.stringify(memberId)] ??
  {emotion: null, profile: emptyProfile(memberId), forgotten: {}, revokedSources: {}};
const storePerson = (state, memberId, person) => { state.people[JSON.stringify(memberId)] = person; };

function memberOf(scope, memberId) {
  expect(typeof memberId === 'string' && /^[1-9]\d{0,15}$/u.test(memberId));
  if (!groupScope(scope) && scope.roomKey !== 'private:' + memberId) throw fault('SCOPE_CHANGED');
  return memberId;
}

function suppliedEvent(event) {
  shape(event, ['v','id','scope','at','type','traceId','source','payload','simulated']);
  expect(event.v === 1 && token(event.id) && token(event.traceId) && millis(event.at)
    && event.type === 'emotion' && typeof event.simulated === 'boolean');
  const scope = scopeOf(event.scope), source = sourceOf(event.source, scope);
  const p = event.payload;
  shape(p, ['eventId','senderId','mood','aboutMe','confidence','directed','method','at','repairOf']);
  memberOf(scope, p.senderId);
  expect(source.kind === 'inbound' && p.eventId === event.id && source.eventId === event.id &&
    source.at === event.at && p.at === event.at && moods.includes(p.mood) && typeof p.aboutMe === 'boolean' &&
    typeof p.directed === 'boolean' && finiteRange(p.confidence, 0, 1) && ['semantic','rules','none'].includes(p.method)
    && (p.repairOf === undefined || token(p.repairOf)));
  if (source.visibility !== (groupScope(scope) ? 'group' : 'private')) throw fault('SCOPE_CHANGED');
  return {scope, source, p};
}

function traitOf(input, source, scope) {
  shape(input, ['id','kind','value','source','confidence','updatedAt','expiresAt','corrected']);
  expect(token(input.id) && ['address','interest','boundary','style'].includes(input.kind)
    && safeText(input.value, 160) && finiteRange(input.confidence, 0, 1) && millis(input.updatedAt)
    && millis(input.expiresAt) && input.expiresAt > input.updatedAt && typeof input.corrected === 'boolean'
    && requestHash(sourceOf(input.source, scope)) === requestHash(source));
  if (input.kind === 'style') expect(styles.slice(1).includes(input.value) && input.expiresAt - input.updatedAt <= 24 * HOUR);
  return {...input, value: input.value.trim()};
}

function summarizeStyle(profile, at) {
  const style = profile.traits.filter(t => t.kind === 'style' && t.expiresAt > at)
    .toSorted((a,b) => b.updatedAt - a.updatedAt)[0];
  delete profile.styleUntil;
  profile.style = style?.value ?? 'default';
  if (style) profile.styleUntil = style.expiresAt;
}

function careOf(care, scope) {
  shape(care, careFields);
  const source = sourceOf(care.source, scope);
  expect(token(care.id) && millis(care.revision) && safeText(care.topic, 200) && millis(care.dueAt)
    && millis(care.expiresAt) && care.expiresAt > care.dueAt && care.dueAt >= source.at
    && careKinds.includes(care.kind) && care.state === 'open' && care.attempts === 0
    && care.lastReceiptId === undefined);
  if (care.kind === 'confide' && (groupScope(scope) || source.visibility !== 'private')) throw fault('PERMISSION_DENIED');
  if (care.kind === 'share' && source.visibility === 'private') throw fault('PERMISSION_DENIED');
  return {...care, source, topic: care.topic.trim()};
}

function observationOf(value) {
  shape(value, ['id','traceId','scope','purpose','at','requested','actual','verification','fallbackReason',
    'latencyMs','status','runId','source','stages']);
  const scope = scopeOf(value.scope);
  expect(token(value.id) && token(value.traceId) && purposes.includes(value.purpose) && millis(value.at) &&
    millis(value.latencyMs) && ['ok','timeout','error','unsupported'].includes(value.status)
    && ['run','response','none'].includes(value.source) && (value.runId === undefined || token(value.runId)));
  let requested = value.requested ?? null;
  const identifier = value => token(value) && safeText(value, 160) || typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,60}\/[a-z0-9._-]{1,100}$/iu.test(value);
  if (requested !== null && typeof requested === 'object') {
    shape(requested, routeFields);
    requested = Object.fromEntries(Object.entries(requested).filter(([key, item]) =>
      key !== 'label' && (item === null || item === '' || (
        key === 'fastMode' ? [true,false,'ultrafast'].includes(item) : identifier(item)))));
  } else expect(requested === null || identifier(requested));
  const actualInput = value.actual ?? {};
  shape(actualInput, ['providerId','model','agentKind']);
  const actual = {providerId: identifier(actualInput.providerId) ? actualInput.providerId : null,
    model: identifier(actualInput.model) ? actualInput.model : null};
  if (token(actualInput.agentKind)) actual.agentKind = actualInput.agentKind;
  if (value.source === 'none') Object.assign(actual, {providerId: null, model: null});
  const comparable = actual.providerId && actual.model && requested && requested !== 'plugin-default'
    && (typeof requested === 'string' || requested.model && requested.providerId);
  const matches = typeof requested === 'string' ? requested === actual.model :
    requested?.model === actual.model && requested?.providerId === actual.providerId &&
      (!requested?.agentKind || !actual.agentKind || requested.agentKind === actual.agentKind);
  const verification = !comparable ? 'unverified' : matches ? 'matched' : 'mismatch';
  const keys = ['inbound','preprocess','queue','inference','fetch','deliver'];
  const inputStages = value.stages ?? {};
  shape(inputStages, keys);
  const stages = Object.fromEntries(keys.map(key => [key, millis(inputStages[key]) ? inputStages[key] : null]));
  return {id:value.id, traceId:value.traceId, scope, purpose:value.purpose, at:value.at, requested, actual,
    verification, fallbackReason: token(value.fallbackReason, 80) && safeText(value.fallbackReason, 80) ? value.fallbackReason :
      verification === 'mismatch' ? 'ROUTE_MISMATCH' : null, latencyMs:value.latencyMs, status:value.status,
    ...(value.runId ? {runId:value.runId} : {}), source:value.source, stages};
}

class CompanionStore {
  constructor(root, {now = Date.now, minGap = () => 180, careEligible = () => true, findInbound = () => null, findDecisionInbound = () => null} = {}) {
    this.live = new ScopedState(root);
    this.simulated = new ScopedState(root, {simulated: true});
    this.now = now;
    this.minGap = minGap;
    this.careEligible = careEligible;
    this.findInbound = findInbound;
    this.findDecisionInbound = findDecisionInbound;
  }

  reserveClassification(input) {
    shape(input, ['scope','source','memberId','requestId']);
    const scope = scopeOf(input.scope), source = sourceOf(input.source, scope);
    const member = memberOf(scope,input.memberId);
    expect(token(input.requestId) && source.kind === 'inbound' &&
      source.eventId === 'qq:' + scope.roomKey + ':' + source.evidenceRef &&
      source.visibility === (groupScope(scope) ? 'group' : 'private'));
    const row = this.findDecisionInbound(scope,source,member);
    if (!row || typeof row.text !== 'string' || !row.text.trim()) return {reserved:false,reason:'unavailable'};
    const reservation = this.live.transact(scope,'emotion/reserve',source.eventId,{source,member},state => {
      const person = personFor(state,member);
      if (Object.hasOwn(state.requests,requestHash(['emotion/apply',source.eventId])) ||
          person.emotion?.lastSource?.eventId === source.eventId ||
          source.at < Math.max(person.emotion?.at ?? 0,person.classification?.at ?? 0)) return {reserved:false,reason:'stale'};
      person.classification = {id:input.requestId,eventId:source.eventId,at:source.at,revision:person.emotion?.revision ?? 0};
      storePerson(state,member,person);
      return {reserved:true};
    },() => ({reserved:false,reason:'duplicate'}));
    return reservation.reserved ? {...reservation,text:row.text.slice(0,500)} : reservation;
  }

  applyEmotion(input) {
    shape(input, ['event','reservation']);
    const {event} = input;
    const {scope, source, p} = suppliedEvent(event);
    const db = event.simulated ? this.simulated : this.live;
    const {reservation} = input;
    expect(reservation === undefined || (!event.simulated && token(reservation)));
    // A delivery trace can change on retransmission without changing the appraisal.
    const {traceId, ...effective} = event;
    return db.transact(scope, 'emotion/apply', event.id, effective, state => {
      const person = personFor(state, p.senderId);
      if (reservation && (person.classification?.id !== reservation || person.classification.eventId !== event.id ||
          person.classification.revision !== (person.emotion?.revision ?? 0) || source.at < (person.emotion?.at ?? 0) ||
          !this.findDecisionInbound(scope,source,p.senderId))) return {applied:false,stale:true};
      let app = p;
      if (p.method === 'none' || p.method === 'semantic' && p.confidence < 0.7) {
        const inbound = event.simulated ? null : this.findInbound(scope, source, p.senderId);
        app = inbound ? {...p, ...classifyInbound(inbound.text, p.directed || !groupScope(scope))}
          : {...p, mood:'neutral', confidence:0, aboutMe:false, method:'none', repairOf:undefined};
      }
      const result = reduceEmotion(person.emotion, person.profile, app, source, {group:groupScope(scope)});
      person.emotion = {...result.emotion, revision:revision(person.emotion), memberId:p.senderId, lastSource:source};
      person.profile = {...person.profile, revision:revision(person.profile), trust:result.trust,
        lastSeen:Math.max(person.profile.lastSeen, p.at)};
      summarizeStyle(person.profile, person.profile.lastSeen);
      storePerson(state, p.senderId, person);
      return {applied:true, emotion:person.emotion, profile:person.profile};
    }, result => ({...result, applied:false}));
  }

  readEmotion(input) {
    shape(input, ['scope','memberId']);
    const scope = scopeOf(input.scope), member = memberOf(scope, input.memberId);
    const {state} = this.live.load(scope);
    const person = state.people[JSON.stringify(member)];
    if (!person) return {emotion:null,profile:null};
    const profile = {...person.profile};
    summarizeStyle(profile, this.now());
    return {emotion:person.emotion, profile};
  }

  patchProfile(input) {
    shape(input, ['scope','requestId','expectedRevision','memberId','op','traitId','trait','source']);
    const scope = scopeOf(input.scope), memberId = memberOf(scope, input.memberId);
    const source = sourceOf(input.source, scope), {op, trait, traitId} = input;
    expect(['add','correct','forget'].includes(op) && (op === 'add' ? traitId === undefined : token(traitId))
      && (op === 'forget' ? trait === undefined : trait != null));
    if (groupScope(scope) && source.visibility !== 'group') throw fault('SCOPE_CHANGED');
    const candidate = trait == null ? null : traitOf(trait, source, scope);
    if (op === 'correct') expect(candidate.id === traitId);
    return this.live.transact(scope, 'profile/patch', input.requestId, input, state => {
      const person = personFor(state, memberId);
      const profile = {...person.profile, traits:[...person.profile.traits]};
      checkRevision(input.expectedRevision, profile);
      const current = profile.traits.find(item => item.id === (traitId ?? candidate.id));
      const key = JSON.stringify(traitId ?? candidate.id);
      if (op === 'add' && (current || Object.hasOwn(person.forgotten,key) || person.revokedSources[JSON.stringify(source.eventId)])) {
        throw fault('REVISION_CONFLICT', {currentRevision:profile.revision});
      }
      if (op !== 'add' && !current) throw fault('REVISION_CONFLICT', {currentRevision:profile.revision});
      if (current) {
        profile.traits = profile.traits.filter(item => item.id !== current.id);
        if (op === 'forget' || current.source.eventId !== source.eventId) {
          person.revokedSources[JSON.stringify(current.source.eventId)] = true;
        }
        // Replay ledgers also hold earlier snapshots. A removed value must never be recovered from them.
        for (const row of Object.values(state.requests)) {
          const snapshot = row.result.profile;
          if (snapshot?.memberId === memberId) {
            snapshot.traits = snapshot.traits.filter(trait => trait.id !== current.id);
            summarizeStyle(snapshot, this.now());
          }
        }
      }
      if (op === 'forget') person.forgotten[key] = source.at;
      else {
        expect(profile.traits.length < 64);
        profile.traits.push({...candidate, corrected:op === 'correct'});
      }
      profile.revision += 1;
      summarizeStyle(profile, this.now());
      person.profile = profile;
      storePerson(state, memberId, person);
      return {profile};
    });
  }

  putCare(input) {
    shape(input, ['scope','requestId','expectedRevision','care']);
    const scope = scopeOf(input.scope), care = careOf(input.care, scope);
    return this.live.transact(scope, 'care/put', input.requestId, input, state => {
      const key = JSON.stringify(care.id), previous = state.care[key];
      checkRevision(input.expectedRevision, previous?.item);
      expect(care.revision === input.expectedRevision);
      const topic = care.topic.normalize('NFKC').toLowerCase().replace(/\s+/gu,' ');
      const identity = requestHash([care.source.eventId, topic, shanghaiDay(care.source.at)]);
      if (Object.values(state.care).some(row => row.identity === identity && row.item.id !== care.id)) {
        throw fault('IDEMPOTENCY_CONFLICT');
      }
      if (previous && previous.item.state !== 'open') throw fault('REVISION_CONFLICT', {currentRevision:previous.item.revision});
      const item = {...care, revision:revision(previous?.item)};
      state.care[key] = {identity, item};
      return {care:item};
    });
  }

  dueCare(input) {
    shape(input, ['scope','now','limit','cursor']);
    const scope = scopeOf(input.scope);
    expect(millis(input.now));
    const {file,state} = this.live.load(scope);
    const items = [];
    let expired = false;
    for (const row of Object.values(state.care)) {
      const previous = row.item;
      if (previous.expiresAt <= input.now && !['resolved','expired'].includes(previous.state)) {
        row.item = {...previous, state:'expired', revision:revision(previous)};
        expired = true;
      }
      if (['open','sent'].includes(row.item.state) && row.item.dueAt <= input.now && row.item.attempts < 2 &&
          this.careEligible(scope, row.item, input.now)) items.push(row.item);
    }
    const result = page(items.sort((a,b) => a.dueAt - b.dueAt || a.id.localeCompare(b.id)), input, ['care/due', scope, input.now]);
    if (expired) atomicWrite(file, JSON.stringify(state));
    return result;
  }

  listCare(input) {
    const scope=scopeOf(input.scope);
    if(groupScope(scope))throw fault('PERMISSION_DENIED');
    const {state}=this.live.load(scope), now=this.now();
    return Object.values(state.care??{}).map(({item})=>({
      id:item.id,revision:item.revision,topic:item.topic,dueAt:item.dueAt,attempts:item.attempts,
      state:item.expiresAt<=now&&!['resolved','expired'].includes(item.state)?'expired':item.state
    })).sort((a,b)=>b.dueAt-a.dueAt).slice(0,30);
  }

  transitionCare(input) {
    shape(input, ['scope','requestId','expectedRevision','id','from','to','receiptId','nextDueAt']);
    const scope = scopeOf(input.scope), {from,to,id,receiptId,nextDueAt} = input;
    expect(token(id) && Object.hasOwn(transitions, from) && transitions[from].includes(to)
      && (to === 'sent' ? token(receiptId) : receiptId === undefined)
      && (nextDueAt === undefined || millis(nextDueAt) && ['open','sent','paused'].includes(to)));
    return this.live.transact(scope, 'care/transition', input.requestId, input, state => {
      const row = state.care[JSON.stringify(id)], previous = row?.item;
      checkRevision(input.expectedRevision, previous);
      if (!previous || previous.state !== from) throw fault('REVISION_CONFLICT', {currentRevision:previous?.revision ?? 0});
      const now = this.now();
      if (to === 'reserved' && (previous.expiresAt <= now || previous.dueAt > now || previous.attempts >= 2
          || !this.careEligible(scope, previous, now))) throw fault('PERMISSION_DENIED');
      if (to === 'expired') expect(previous.expiresAt <= now);
      const receipts = state.careReceipts ??= {};
      if (receiptId && Object.hasOwn(receipts,JSON.stringify(receiptId))) throw fault('IDEMPOTENCY_CONFLICT');
      const care = {...previous, revision:revision(previous), state:to};
      if (to === 'sent') {
        care.attempts++;
        care.lastReceiptId = receiptId;
        receipts[JSON.stringify(receiptId)] = care.id;
        const gap = Math.max(1, this.minGap()) * 60_000 * 2 ** care.attempts;
        care.dueAt = Math.max(now + gap, nextDueAt ?? 0);
        // A delivered receipt remains sent even when subsequent follow-ups are suppressed.
      } else if (nextDueAt !== undefined) {
        expect(nextDueAt >= now && nextDueAt < care.expiresAt);
        care.dueAt = nextDueAt;
      }
      row.item = care;
      return {care};
    });
  }

  recordRoute(input) {
    shape(input, ['observation']);
    const observation = observationOf(input.observation);
    return this.live.transact(observation.scope,'route/record',observation.id,input,state => {
      state.routes[JSON.stringify(observation.id)] = observation;
      return {stored:true};
    }, () => ({stored:false}));
  }

  listRoutes(input) {
    shape(input, ['scope','purpose','limit','cursor']);
    const scope = scopeOf(input.scope);
    expect(input.purpose === undefined || purposes.includes(input.purpose));
    const {state} = this.live.load(scope);
    const items = Object.values(state.routes).filter(row => !input.purpose || row.purpose === input.purpose).reverse();
    return page(items, input, ['route/list',scope,input.purpose ?? null]);
  }
}

module.exports = {CompanionStore};
