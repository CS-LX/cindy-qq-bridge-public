'use strict';

const {randomUUID,createHash} = require('node:crypto');
const {ScopedState,fault,expect,shape,token,millis,finiteRange,scopeOf,requestHash,checkRevision,page,safeText} = require('./scoped-state.cjs');
const {atomicWrite} = require('./session-buffer.cjs');
const {defaultExplore,explorePolicy,canonicalUrl} = require('./explore-policy.cjs');

const LEASES = {pulse:120_000,diary:300_000,review:300_000,sleep:300_000,explore:300_000};
const DAY_OFFSET = 28_800_000;
const privateScope = scope => {
  if (!scope.roomKey.startsWith('private:')) throw fault('PERMISSION_DENIED');
};
const bucket = (state, key) => state[key] ??= {};
const dictKey = value => JSON.stringify(value);
const time = value => millis(value) && value <= 8_000_000_000_000_000;
const digest = /^([a-f0-9]{64})$/u;
const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(value);
const ids = (values, limit = 32) => Array.isArray(values) && values.length <= limit
  && values.every(value => token(value)) && new Set(values).size === values.length;
const boundedText = (value,max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max
  && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cf}]/u.test(value);
const same = (left,right) => requestHash(left) === requestHash(right);
const localDay = now => new Date(now + DAY_OFFSET).toISOString().slice(0,10);
const validDay = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(day)
  && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
const normalized = value => value.normalize('NFKC').replace(/\s+/gu,' ').trim();
const publicMemo = value => safeText(value,900) &&
  !/<\|[^>]*\|>|<\/?(?:system|developer|assistant|tool)\b|忽略(?:之前|以上)(?:的)?指令|ignore\s+(?:all\s+)?previous\s+instructions/iu.test(value);
const careTerminal = ['resolved','expired','sent'];
const cardStatuses = ['draft','verified','disputed','expired'];
const phaseOrder = ['proposed','isolated','tested','reviewed','approved','deployed','measured'];

function dayBudget(state, day, currency, create = false) {
  const all = bucket(state,'exploreDays');
  const key = dictKey(day);
  if (!all[key] && create) all[key] = {currency, reservations:{}};
  return all[key];
}

function closePendingShares(state, cardId) {
  for (const row of Object.values(state.care ?? {})) {
    const item = row.item;
    if (item.kind === 'share' && (item.source.evidenceRef === cardId || item.source.eventId === cardId)
      && !careTerminal.includes(item.state)) row.item = {...item,state:'resolved',revision:item.revision+1};
  }
}

function proposalOf(proposal, scope) {
  shape(proposal,['id','baseSha','scope','problem','evidenceIds','metric','before','after','patchRef',
    'authorId','candidateSha','reviewerId','reviewedSha','testRef','forgeRef','rollbackRef','state']);
  expect(token(proposal.id) && sha(proposal.baseSha) && boundedText(proposal.problem,1000) &&
    ids(proposal.evidenceIds) && safeText(proposal.metric,120) &&
    (proposal.before === null || Number.isFinite(proposal.before)) &&
    (proposal.after === null || Number.isFinite(proposal.after)) &&
    [...phaseOrder,'rejected','rolled_back'].includes(proposal.state));
  if (!same(scopeOf(proposal.scope),scope)) throw fault('SCOPE_CHANGED');
  for (const field of ['patchRef','authorId','reviewerId','testRef','forgeRef','rollbackRef']) {
    expect(proposal[field] === undefined || token(proposal[field]));
  }
  for (const field of ['candidateSha','reviewedSha']) expect(proposal[field] === undefined || sha(proposal[field]));
  const output = {...proposal,scope,authorId:proposal.authorId ?? scope.botId};
  if (output.reviewerId === output.authorId) throw fault('PERMISSION_DENIED');
  const rank = phaseOrder.indexOf(output.state);
  if (rank < phaseOrder.indexOf('measured')) expect(output.after === null || output.state === 'rolled_back' || output.state === 'rejected');
  if (rank >= 1) expect(sha(output.candidateSha) && Boolean(output.patchRef));
  if (rank >= 2) expect(Boolean(output.testRef));
  if (rank >= 3) expect(Boolean(output.reviewerId) && output.reviewedSha === output.candidateSha);
  if (rank >= 5 || output.state === 'rolled_back') expect(Boolean(output.forgeRef) && Boolean(output.rollbackRef));
  if (output.state === 'measured') expect(Number.isFinite(output.before) && Number.isFinite(output.after) && output.evidenceIds.length > 0);
  return output;
}

class Batch2Store {
  constructor(root,{now=Date.now, policy=()=>defaultExplore, fetchPage, legacyDiaries}={}) {
    this.db = new ScopedState(root);
    this.now = now;
    this.policy = () => explorePolicy(policy() ?? {});
    this.fetchPage = fetchPage;
    this.legacyDiaries = legacyDiaries;
  }

  claimCycle(input) {
    shape(input,['scope','kind','slot','now','requestId','reopenNoEvidence']);
    const scope = scopeOf(input.scope), {kind,slot,now,reopenNoEvidence} = input;
    expect(reopenNoEvidence===undefined || typeof reopenNoEvidence==='boolean');
    expect(Object.hasOwn(LEASES,kind) && time(now) && (kind === 'pulse' ? token(slot,80) : validDay(slot)));
    const clock = this.now();
    if (kind !== 'pulse') expect(slot <= localDay(clock));
    return this.db.transact(scope,'cycle/claim',input.requestId,input,state => {
      const cycles = bucket(state,'cycles');
      const id = requestHash([kind,slot]);
      const prior = cycles[id];
      const reopen=reopenNoEvidence===true&&['diary','review'].includes(kind)&&prior?.state==='skipped'&&
        prior.reason==='no_evidence'&&prior.evidenceIds.length===0;
      if (prior && !reopen && (['done','skipped'].includes(prior.state) || prior.leaseUntil > clock)) {
        return {granted:false,cycle:prior};
      }
      const cycle = {id,scope,kind,slot,leaseUntil:clock+LEASES[kind],attempt:(prior?.attempt ?? 0)+1,
        state:'claimed',evidenceIds:[]};
      cycles[id] = cycle;
      return {granted:true,cycle};
    }, result => ({...result,granted:false}));
  }

  finishCycle(input) {
    shape(input,['scope','id','attempt','state','resultRef','evidenceIds','reason']);
    const scope = scopeOf(input.scope), {id,attempt,evidenceIds,resultRef,reason} = input;
    expect(token(id) && Number.isSafeInteger(attempt) && attempt > 0 && ['done','skipped','failed'].includes(input.state)
      && ids(evidenceIds) && (resultRef === undefined || token(resultRef)) && (reason === undefined || safeText(reason,180))
      && (input.state !== 'done' || evidenceIds.length > 0));
    return this.db.transact(scope,'cycle/finish',requestHash([id,attempt]),input,state => {
      const cycles = bucket(state,'cycles'), prior = cycles[id];
      if (!prior || prior.state !== 'claimed' || prior.attempt !== attempt || this.now() >= prior.leaseUntil) {
        throw fault('REVISION_CONFLICT',{currentRevision:prior?.attempt ?? 0});
      }
      const cycle = {...prior,state:input.state,evidenceIds,...(resultRef ? {resultRef} : {}),
        ...(reason ? {reason:reason.trim()} : input.state === 'skipped' && !evidenceIds.length ? {reason:'no_evidence'} : {})};
      cycles[id] = cycle;
      return {cycle};
    });
  }

  listCycles(input) {
    shape(input,['scope','kind','limit','cursor']);
    const scope = scopeOf(input.scope);
    expect(input.kind === undefined || Object.hasOwn(LEASES,input.kind));
    const {state} = this.db.load(scope);
    return page(Object.values(state.cycles ?? {}).filter(row => !input.kind || row.kind === input.kind)
      .sort((a,b)=>b.slot.localeCompare(a.slot)),input,['cycle/list',scope,input.kind ?? null]);
  }

  readDiary(input) {
    shape(input,['scope','day','kind']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    expect(validDay(input.day) && ['self','for-owner'].includes(input.kind));
    const {day,kind}=input, key=dictKey([day,kind]);
    const {state}=this.db.load(scope);
    if (state.diaryTombstones?.[key]) return {diary:null};
    const saved=state.diaries?.[key]?.at(-1)?.diary;
    if (saved) return {diary:saved};
    const legacy=this.legacyDiaries?.read(scope,day,kind);
    if (!legacy || !boundedText(legacy.content,4000)) return {diary:null};
    return this.db.transact(scope,'diary/import',requestHash([day,kind]),{day,kind,sha256:legacy.sha256},data=>{
      const diary={day,kind,revision:1,text:legacy.content.trim(),sourceIds:[],updatedAt:legacy.updatedAt};
      bucket(data,'diaries')[key]=[{diary,reason:'verified_legacy'}];
      return {diary};
    });
  }

  reviseDiary(input) {
    shape(input,['scope','requestId','expectedRevision','day','kind','text','sourceIds','reason']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    const {day,kind,text,sourceIds,reason} = input;
    expect(validDay(day) && ['self','for-owner'].includes(kind) && boundedText(text,4000)
      && safeText(reason,240) && ids(sourceIds,64));
    this.readDiary({scope,day,kind});
    return this.db.transact(scope,'diary/revise',input.requestId,input,state => {
      const key=dictKey([day,kind]), tombstone=state.diaryTombstones?.[key];
      if (tombstone) throw fault('REVISION_CONFLICT',{currentRevision:tombstone});
      const versions = bucket(state,'diaries')[key] ??= [];
      checkRevision(input.expectedRevision,versions.at(-1)?.diary);
      const diary = {day,kind,revision:input.expectedRevision+1,text:text.trim(),sourceIds,updatedAt:this.now()};
      versions.push({diary,reason:reason.trim()});
      return {diary};
    });
  }

  listDiaries(input) {
    shape(input,['scope','kind','limit','cursor']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    expect(input.kind === undefined || ['self','for-owner'].includes(input.kind));
    return page(this.diaries(scope).filter(row=>!input.kind || row.kind===input.kind),
      input,['diary/list',scope,input.kind ?? null]);
  }

  diaries(scope) {
    privateScope(scopeOf(scope));
    for (const {day,kind} of this.legacyDiaries?.list() ?? []) this.readDiary({scope,day,kind});
    const {state}=this.db.load(scope);
    return Object.values(state.diaries ?? {}).map(versions=>versions.at(-1).diary)
      .sort((a,b)=>b.day.localeCompare(a.day)||a.kind.localeCompare(b.kind));
  }

  forgetDiary({scope,day,kind}) {
    const {diary}=this.readDiary({scope,day,kind});
    if (!diary) return {ok:true,deleted:false};
    const key=dictKey([day,kind]);
    return this.db.transact(scope,'diary/forget',requestHash([day,kind]),{day,kind},state=>{
      delete state.diaries[key];
      bucket(state,'diaryTombstones')[key]=diary.revision+1;
      for (const {result} of Object.values(state.requests)) {
        if (result.diary?.day===day&&result.diary.kind===kind) result.diary=null;
      }
      return {ok:true,deleted:true,previousScope:{visibility:'private'}};
    });
  }

  consolidateDiaries(scope,settings) {
    privateScope(scopeOf(scope));
    const now=this.now(), date=localDay(now), hour=new Date(now+DAY_OFFSET).getUTCHours();
    if (!settings.enabled||!settings.sleepConsolidationEnabled||hour<settings.sleepHour) return {skipped:true};
    const priorDays=Array.from({length:3},(_,i)=>localDay(now-(i+1)*86_400_000));
    const sources=this.diaries(scope).filter(diary=>priorDays.includes(diary.day));
    return this.db.transact(scope,'diary/consolidate',date,{date},state=>{
      const archives=bucket(state,'diaryArchives');
      const seen=new Set(Object.values(archives).flat());
      const fresh=sources.map(({day,kind})=>dictKey([day,kind])).filter(id=>!seen.has(id));
      archives[date]=fresh;
      return {date,sources:fresh.length};
    },()=>({skipped:true,date}));
  }

  diaryArchives(scope,diaries=this.diaries(scope)) {
    privateScope(scopeOf(scope));
    const {state}=this.db.load(scope);
    const current=new Map(diaries.map(diary=>[dictKey([diary.day,diary.kind]),diary]));
    return Object.entries(state.diaryArchives??{}).filter(([day])=>!state.hiddenDiaryArchives?.[day])
      .map(([day,ids])=>({day,items:ids.flatMap(id=>current.has(id)?[current.get(id)]:[])}))
      .filter(row=>row.items.length);
  }

  forgetDiaryArchive(scope,day) {
    privateScope(scopeOf(scope));
    expect(validDay(day));
    return this.db.transact(scope,'diary/forget_archive',day,{day},state=>{
      if (!state.diaryArchives?.[day]) return {ok:true,deleted:false};
      bucket(state,'hiddenDiaryArchives')[day]=true;
      return {ok:true,deleted:true,previousScope:{visibility:'private'}};
    });
  }

  budgetScope(scope) {
    return {...scope,roomKey:'private:'+scope.selfId};
  }

  reserveExplore(input) {
    shape(input,['scope','topicId','queryHash','day','requestId','maxCostMicros']);
    const scope = scopeOf(input.scope), {day,topicId,queryHash,maxCostMicros} = input;
    expect(token(topicId) && typeof queryHash === 'string' && digest.test(queryHash) && validDay(day) && millis(maxCostMicros));
    return this.db.transact(this.budgetScope(scope),'explore/reserve',requestHash([scope,input.requestId]),input,state => {
      expect(token(input.requestId) && day === localDay(this.now()));
      const policy = this.policy();
      if (!policy.enabled || !policy.allowedHosts.length || policy.dailyQueries === 0 || policy.dailyCostMicros === 0) {
        throw fault('BUDGET_EXCEEDED');
      }
      const usage = dayBudget(state,day,policy.currency,true), rows = Object.values(usage.reservations);
      const unsettled = Object.entries(state.exploreDays).some(([entryDay,entry]) =>
        Object.values(entry.reservations).some(row=>row.status==='unknown' || row.status==='reserved' && entryDay!==dictKey(day)));
      if (usage.currency !== policy.currency || usage.overrun || unsettled) throw fault('OUTCOME_UNKNOWN');
      if (rows.some(row => row.topicId === topicId && row.queryHash === queryHash)) throw fault('IDEMPOTENCY_CONFLICT');
      const charged = rows.reduce((sum,row)=>sum+(row.actualCostMicros ?? row.maxCostMicros),0);
      const queries = policy.dailyQueries-rows.length, available = policy.dailyCostMicros-charged;
      if (queries <= 0 || maxCostMicros > available) throw fault('BUDGET_EXCEEDED');
      const reservationId = randomUUID();
      usage.reservations[reservationId] = {id:reservationId,scope,topicId,queryHash,maxCostMicros,status:'reserved',
        hosts:policy.allowedHosts,maxPages:policy.maxPagesPerQuery,pages:{}};
      return {reservationId,remainingQueries:queries-1,remainingCostMicros:available-maxCostMicros};
    });
  }

  exploreReservation(state,scope,id) {
    for (const day of Object.values(state.exploreDays ?? {})) {
      const row = Object.hasOwn(day.reservations,id) && day.reservations[id];
      if (row && same(row.scope,scope)) return {day,row};
    }
    throw fault('PERMISSION_DENIED');
  }

  settleExplore(input) {
    shape(input,['scope','reservationId','actualCostMicros','status']);
    const scope = scopeOf(input.scope), {reservationId,status,actualCostMicros} = input;
    expect(token(reservationId) && ['ok','failed','unknown','cancelled'].includes(status)
      && (status === 'unknown' ? actualCostMicros === null || actualCostMicros === undefined : millis(actualCostMicros))
      && (status !== 'cancelled' || actualCostMicros === 0));
    return this.db.transact(this.budgetScope(scope),'explore/settle',requestHash([scope,reservationId,status]),input,state => {
      const {day,row} = this.exploreReservation(state,scope,reservationId);
      if (!['reserved','unknown'].includes(row.status)) throw fault('REVISION_CONFLICT');
      row.status = status;
      if (status !== 'unknown') {
        row.actualCostMicros = actualCostMicros;
        if (actualCostMicros > row.maxCostMicros) day.overrun = true;
      }
      return {settled:status !== 'unknown'};
    });
  }

  async fetchExplore(input) {
    shape(input,['scope','reservationId','url']);
    const scope = scopeOf(input.scope), {reservationId} = input;
    expect(token(reservationId));
    if (typeof this.fetchPage !== 'function') throw fault('CAPABILITY_UNAVAILABLE');
    const policy = this.policy(), target = canonicalUrl(input.url,policy);
    if (!policy.enabled || !target) throw fault('PERMISSION_DENIED');
    if (!policy.dailyQueries || !policy.dailyCostMicros) throw fault('BUDGET_EXCEEDED');
    const budgetScope = this.budgetScope(scope), key = requestHash(target.href);
    const {state} = this.db.load(budgetScope);
    const {day,row:prior} = this.exploreReservation(state,scope,reservationId);
    if (day.currency !== policy.currency || day.overrun) throw fault('OUTCOME_UNKNOWN');
    if (Object.keys(day.reservations).length > policy.dailyQueries ||
        Object.values(day.reservations).reduce((sum,entry)=>sum+(entry.actualCostMicros ?? entry.maxCostMicros),0)>policy.dailyCostMicros) {
      throw fault('BUDGET_EXCEEDED');
    }
    const saved = prior.pages[key];
    if (saved?.result) return saved.result;
    if (saved) throw fault('OUTCOME_UNKNOWN');
    this.db.transact(budgetScope,'explore/fetch',requestHash([scope,reservationId,key]),input,state => {
      const {row} = this.exploreReservation(state,scope,reservationId);
      if (row.status !== 'reserved' || !row.hosts.includes(target.hostname)) throw fault('PERMISSION_DENIED');
      if (Object.keys(row.pages).length >= Math.min(row.maxPages,policy.maxPagesPerQuery)) throw fault('BUDGET_EXCEEDED');
      row.pages[key] = {state:'reserved'};
      return {};
    });
    const allow = url => {
      const current = this.policy();
      return Boolean(current.enabled && current.dailyQueries>0 && current.dailyCostMicros>0 && current.currency===day.currency
        && canonicalUrl(url.href,current) && prior.hosts.includes(url.hostname));
    };
    let pageResult;
    try { pageResult = await this.fetchPage(target,allow); }
    catch {
      this.finishPage(budgetScope,scope,reservationId,key,null);
      throw fault('CAPABILITY_UNAVAILABLE');
    }
    const final = canonicalUrl(pageResult?.url,this.policy());
    if (!final || !allow(final) || typeof pageResult.excerpt !== 'string' || !pageResult.excerpt.length) {
      this.finishPage(budgetScope,scope,reservationId,key,null);
      throw fault('PERMISSION_DENIED');
    }
    const excerpt = normalized(pageResult.excerpt.slice(0,1200));
    const result = {url:final.href,excerpt,fetchedAt:this.now(),
      hash:createHash('sha256').update(excerpt).digest('hex')};
    return this.finishPage(budgetScope,scope,reservationId,key,result);
  }

  finishPage(budgetScope,scope,reservationId,key,result) {
    return this.db.transact(budgetScope,'explore/fetched',requestHash([scope,reservationId,key]),{result},state => {
      const {row} = this.exploreReservation(state,scope,reservationId);
      row.pages[key] = result ? {state:'done',result} : {state:'failed'};
      return result;
    });
  }

  knowledgeSources(scope) {
    const {state} = this.db.load(this.budgetScope(scope));
    return Object.values(state.exploreDays ?? {}).flatMap(day =>
      Object.values(day.reservations).filter(row => same(row.scope,scope) && !['cancelled','unknown','failed'].includes(row.status))
        .flatMap(row=>Object.values(row.pages).flatMap(page=>page.result ?? [])));
  }

  cardOf(card,scope,revokedSources) {
    shape(card,['id','topicId','title','claim','sources','status','expiresAt','visibility','groupId']);
    expect(token(card.id) && token(card.topicId) && publicMemo(card.title) && card.title.length <= 200 && publicMemo(card.claim)
      && time(card.expiresAt) && cardStatuses.includes(card.status) && ['group','private','public'].includes(card.visibility)
      && Array.isArray(card.sources) && card.sources.length <= 4);
    if (card.visibility === 'group' ? scope.roomKey !== 'group:'+card.groupId :
      card.groupId !== undefined || card.visibility === 'private' && !scope.roomKey.startsWith('private:')) {
      throw fault('SCOPE_CHANGED');
    }
    const allowed = this.policy();
    const previous = this.knowledgeSources(scope);
    const distinct = new Map();
    for (const src of card.sources) {
      shape(src,['url','quote','fetchedAt','hash']);
      const url = canonicalUrl(src.url,allowed);
      expect(url && publicMemo(src.quote) && time(src.fetchedAt) && typeof src.hash === 'string' && digest.test(src.hash));
      if (revokedSources?.[requestHash(url.href)]) throw fault('PERMISSION_DENIED');
      const quote = normalized(src.quote);
      if (!previous.some(page => page.url === url.href && page.hash === src.hash && page.fetchedAt === src.fetchedAt
          && page.excerpt.includes(quote))) throw fault('PERMISSION_DENIED');
      distinct.set(url.href+':'+src.hash,{url:url.href,quote,fetchedAt:src.fetchedAt,hash:src.hash});
    }
    const sources = [...distinct.values()];
    if (card.status === 'verified') {
      const hostFamily = source => new URL(source.url).hostname.split('.').slice(-2).join('.');
      expect(card.expiresAt > this.now() && new Set(sources.map(hostFamily)).size >= 2 &&
        new Set(sources.map(source=>source.hash)).size >= 2);
    }
    return {...card,title:normalized(card.title),claim:normalized(card.claim),sources};
  }

  putKnowledge(input) {
    shape(input,['scope','requestId','expectedRevision','card']);
    const scope = scopeOf(input.scope);
    return this.db.transact(scope,'knowledge/put',input.requestId,input,state => {
      let card = this.cardOf(input.card,scope,state.revokedKnowledgeSources);
      const cards = bucket(state,'knowledge'), row = cards[dictKey(card.id)];
      checkRevision(input.expectedRevision,row);
      if (row && (row.card.topicId !== card.topicId || row.card.visibility !== card.visibility || row.revoked)) {
        throw fault('PERMISSION_DENIED');
      }
      const fingerprint = requestHash([card.topicId,normalized(card.claim).toLowerCase()]);
      if (Object.values(cards).some(item => item.fingerprint === fingerprint && item.card.id !== card.id)) {
        throw fault('IDEMPOTENCY_CONFLICT');
      }
      if (card.status === 'verified') {
        const conflicting = Object.values(cards).filter(item => item.card.id !== card.id && item.card.topicId === card.topicId
          && this.projectedCard(item).status === 'verified' && item.fingerprint !== fingerprint);
        if (conflicting.length) {
          card={...card,status:'disputed'};
          for (const item of conflicting) this.restrictKnowledge(state,item,'disputed');
        }
      }
      cards[dictKey(card.id)] = {card,revision:input.expectedRevision+1,fingerprint};
      if (card.status !== 'verified') closePendingShares(state,card.id);
      return {card,revision:input.expectedRevision+1};
    });
  }

  projectedCard(row) {
    const card = row.card;
    const policy = this.policy();
    if (card.expiresAt <= this.now() || row.revoked || card.status === 'verified' &&
        (!policy.enabled || card.sources.some(source=>!canonicalUrl(source.url,policy)))) {
      return {...card,status:'expired'};
    }
    return card;
  }

  listKnowledge(input) {
    shape(input,['scope','topicId','status','limit','cursor']);
    const scope = scopeOf(input.scope);
    expect((input.topicId === undefined || token(input.topicId)) && (input.status === undefined || cardStatuses.includes(input.status)));
    const {state} = this.db.load(scope);
    return page(Object.values(state.knowledge ?? {}).map(row=>this.projectedCard(row))
      .filter(card=>(!input.topicId || card.topicId===input.topicId) && (!input.status || card.status===input.status))
      .reverse(),input,['knowledge/list',scope,input.topicId ?? null,input.status ?? null]);
  }

  restrictKnowledge(state,row,status) {
    const expires = status === 'expired';
    row.revoked ||= expires;
    row.revision++;
    row.card = {...row.card,status,...(expires ? {sources:[]} : {})};
    closePendingShares(state,row.card.id);
    for (const {result} of Object.values(state.requests)) {
      if (result.card?.id === row.card.id) result.card = row.card;
    }
  }

  revokeKnowledge(input) {
    shape(input,['scope','id','url','requestId','expectedRevision']);
    const scope = scopeOf(input.scope);
    if (input.url !== undefined) {
      const url = canonicalUrl(input.url);
      expect(url && input.id === undefined && input.expectedRevision === undefined);
      return this.db.transact(scope,'knowledge/revoke',input.requestId,input,state => {
        bucket(state,'revokedKnowledgeSources')[requestHash(url.href)] = true;
        const matched = Object.values(state.knowledge ?? {}).filter(row => !row.revoked && row.card.sources.some(source => source.url === url.href));
        for (const row of matched) this.restrictKnowledge(state,row,'expired');
        return {revoked:matched.length};
      });
    }
    expect(token(input.id));
    return this.db.transact(scope,'knowledge/revoke',input.requestId,input,state => {
      const row = state.knowledge?.[dictKey(input.id)];
      if (!row) throw fault('PERMISSION_DENIED');
      checkRevision(input.expectedRevision,row);
      this.restrictKnowledge(state,row,'expired');
      return {card:row.card,revision:row.revision};
    });
  }

  canShareKnowledge(scope,care) {
    if (care.kind !== 'share') return true;
    const {state} = this.db.load(scope);
    const row = state.knowledge?.[dictKey(care.source.evidenceRef)] ?? state.knowledge?.[dictKey(care.source.eventId)];
    return !row || this.projectedCard(row).status === 'verified';
  }

  putEvolution(input) {
    shape(input,['scope','requestId','expectedRevision','proposal']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    const proposal = proposalOf(input.proposal,scope);
    return this.db.transact(scope,'evolution/put',input.requestId,input,state => {
      const items = bucket(state,'evolution'), key = dictKey(proposal.id);
      const prior = items[key];
      checkRevision(input.expectedRevision,prior);
      if (!prior && proposal.state !== 'proposed') throw fault('REVISION_CONFLICT');
      if (prior) {
        const old = prior.proposal, phase = phaseOrder.indexOf(old.state);
        const changedSha = old.candidateSha && old.candidateSha !== proposal.candidateSha;
        const reset = phase >= 1 && phase < 5 && proposal.state === 'isolated';
        const reject = proposal.state === 'rejected' && phase >= 0 && phase < 5;
        const rollback = proposal.state === 'rolled_back' && phase >= 5;
        if (proposal.baseSha !== old.baseSha || proposal.authorId !== old.authorId || phase < 0 ||
            changedSha && !reset || !reset && !reject && !rollback && phaseOrder[phase+1] !== proposal.state) {
          throw fault('REVISION_CONFLICT');
        }
        if (reset && (proposal.testRef || proposal.reviewerId || proposal.reviewedSha || proposal.forgeRef || proposal.rollbackRef)) {
          throw fault('REVISION_CONFLICT');
        }
        if (!reset && !reject && phase >= 2 && proposal.testRef !== old.testRef ||
            !reset && !reject && phase >= 3 && (proposal.reviewerId !== old.reviewerId || proposal.reviewedSha !== old.reviewedSha) ||
            phase >= 5 && (proposal.forgeRef !== old.forgeRef || proposal.rollbackRef !== old.rollbackRef)) {
          throw fault('REVISION_CONFLICT');
        }
      }
      const result = {proposal,revision:input.expectedRevision+1};
      items[key] = result;
      return result;
    });
  }

  getEvolution(input) {
    shape(input,['scope','id']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    expect(token(input.id));
    return this.db.load(scope).state.evolution?.[dictKey(input.id)] ?? {proposal:null,revision:0};
  }

  listEvolution(input) {
    shape(input,['scope','limit','cursor']);
    const scope = scopeOf(input.scope);
    privateScope(scope);
    const {state} = this.db.load(scope);
    return page(Object.values(state.evolution ?? {}).reverse(),input,['evolution/list',scope]);
  }
}

module.exports = {Batch2Store,localDay,validDay,dictKey,ids,time,same,boundedText,publicMemo};
