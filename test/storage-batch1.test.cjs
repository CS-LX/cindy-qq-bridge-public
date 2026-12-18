'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {CompanionStore} = require('../node/companion-store.cjs');
const {LifeStore} = require('../node/life-store.cjs');
const {createConfigStore} = require('../lib/config-store.cjs');
process.env.QQ_BRIDGE_NO_AUTOSTART = '1';
const {createWorker} = require('../node/worker.cjs');
delete process.env.QQ_BRIDGE_NO_AUTOSTART;
const liveDefaults = require('../defaults.json');

const HOUR = 3_600_000;
const start = Date.parse('2026-01-05T09:00:00+08:00');
const group = {selfId:'42',bindingId:'binding-a',botId:'bot-1',roomKey:'group:123'};
const otherGroup = {...group,roomKey:'group:456'};
const owner = {...group,roomKey:'private:18'};

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qq-store-batch1-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(dir,{recursive:true,force:true});
  });
  return dir;
}

function origin(id, scope = group, at = start) {
  const groupId = scope.roomKey.startsWith('group:') ? scope.roomKey.slice(6) : undefined;
  return {eventId:id,at,kind:'inbound',evidenceRef:'msg-'+id,visibility:groupId?'group':'private',...(groupId?{groupId}:{})};
}

function appraisal(id, mood, {scope = group, member = '19', at = start, ...payload} = {}) {
  return {event:{v:1,id,scope,at,type:'emotion',traceId:'trace-'+id,source:origin(id,scope,at),simulated:false,
    payload:{eventId:id,senderId:member,mood,aboutMe:true,confidence:0.9,directed:true,method:'semantic',at,...payload}}};
}

test('scoped appraisal survives replay, separates same-name members, and repairs an identified incident', async t => {
  const messages = [];
  const dataDir = temp(t);
  let worker = createWorker({home:dataDir,dataDir,write:line => messages.push(JSON.parse(line))});
  t.after(() => worker.close());
  async function rpc(method, params) {
    await worker.rpc(JSON.stringify({jsonrpc:'2.0',id:102,method,params}));
    return messages.findLast(row=>row.id===102);
  }
  const central = appraisal('a1','hurt');
  const initial = (await rpc('emotion/apply',central)).result;
  assert.equal(initial.emotion.phase,'hurt');
  assert.equal(initial.profile.trust,-1);
  assert.equal(Object.hasOwn(initial.emotion.affect,'missingOwner'),false);
  assert.deepEqual((await rpc('emotion/apply',central)).result,{...initial,applied:false});
  assert.equal((await rpc('emotion/apply',appraisal('a1','warm'))).error.data.code,'IDEMPOTENCY_CONFLICT');
  const unrelated = (await rpc('emotion/apply',appraisal('a2','hurt',{aboutMe:false,at:start+HOUR}))).result;
  assert.equal(unrelated.emotion.phase,'hurt');
  assert.equal(unrelated.profile.trust,-1);
  assert.ok(unrelated.emotion.affect.patience > initial.emotion.affect.patience);
  const repeat = (await rpc('emotion/apply',appraisal('a3','hurt',{at:start+2*HOUR}))).result;
  assert.equal(repeat.emotion.phase,'sad');
  assert.equal(repeat.profile.trust,-2);
  assert.deepEqual(repeat.emotion.unresolved,['a1','a3']);
  const crossScope = await rpc('emotion/apply',appraisal('apology-other','repair',{scope:otherGroup,repairOf:'a3'}));
  assert.equal(crossScope.result.emotion.phase,'steady');
  const apology = (await rpc('emotion/apply',appraisal('apology','repair',{at:start+2*HOUR,repairOf:'a3'}))).result;
  assert.equal(apology.emotion.phase,'recovering');
  const thawed = (await rpc('emotion/apply',appraisal('warm','warm',{at:start+3*HOUR}))).result;
  assert.equal(thawed.emotion.phase,'resolved');
  assert.deepEqual(thawed.emotion.unresolved,[]);
  for (const [scope,memberId] of [[{...group,bindingId:'binding-b'},'19'],[group,'20'],[owner,'18']]) {
    assert.deepEqual((await rpc('emotion/read',{scope,memberId})).result,{emotion:null,profile:null});
  }
  worker.close();
  worker = createWorker({home:dataDir,dataDir,write:line => messages.push(JSON.parse(line))});
  assert.deepEqual((await rpc('emotion/read',{scope:group,memberId:'19'})).result, {
    profile:thawed.profile,emotion:thawed.emotion,
  });
  assert.deepEqual((await rpc('emotion/apply',central)).result,{...initial,applied:false});
});

test('traits use CAS, expiry, source scope and tombstones after restart', t => {
  const dataDir = temp(t);
  let now = start;
  let store = new CompanionStore(dataDir,{now:()=>now});
  const source = origin('trait-source');
  const candidate = {id:'nickname',kind:'address',value:'阿禾',source,confidence:1,
    updatedAt:start,expiresAt:start+7*24*HOUR,corrected:false};
  const add = {scope:group,memberId:'19',op:'add',expectedRevision:0,requestId:'a',source,trait:candidate};
  const added = store.patchProfile(add);
  assert.equal(added.profile.traits[0].value,'阿禾');
  assert.deepEqual(store.patchProfile({...add}),added);
  assert.throws(() => store.patchProfile({...add,trait:{...candidate,value:'另一个人'}}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.throws(() => store.patchProfile({...add,scope:otherGroup}),{code:'SCOPE_CHANGED'});
  const correction = origin('fixed',group,start+1);
  const correct = {scope:group,memberId:'19',op:'correct',traitId:'nickname',expectedRevision:1,requestId:'b',
    source:correction,trait:{...candidate,value:'小禾',source:correction,updatedAt:start+1,corrected:true}};
  assert.equal(store.patchProfile(correct).profile.traits[0].value,'小禾');
  assert.throws(() => store.patchProfile({...correct,requestId:'b2'}),{code:'REVISION_CONFLICT'});
  const forgotten = store.patchProfile({scope:group,memberId:'19',op:'forget',traitId:'nickname',expectedRevision:2,
    requestId:'f',source:origin('forgotten',group,start+2)});
  assert.deepEqual(forgotten.profile.traits,[]);
  assert.deepEqual(store.patchProfile({...add}).profile.traits,[]);
  assert.deepEqual(store.patchProfile({...correct}).profile.traits,[]);
  store = new CompanionStore(dataDir,{now:()=>now});
  assert.throws(() => store.patchProfile({...add,expectedRevision:3,requestId:'replay'}),{code:'REVISION_CONFLICT'});
  assert.throws(() => store.patchProfile({...add,trait:{...candidate,id:'new-id'},expectedRevision:3,requestId:'replay'}),{code:'REVISION_CONFLICT'});
  const style = origin('style');
  store.patchProfile({...add,requestId:'style',expectedRevision:3,source:style,
    trait:{...candidate,id:'style',kind:'style',value:'listen',source:style,expiresAt:start+HOUR}});
  assert.equal(store.readEmotion({scope:group,memberId:'19'}).profile.style,'listen');
  now += 2*HOUR;
  assert.equal(store.readEmotion({scope:group,memberId:'19'}).profile.style,'default');
  assert.equal(store.readEmotion({scope:group,memberId:'20'}).profile,null);
  assert.equal(store.readEmotion({scope:otherGroup,memberId:'19'}).profile,null);
});

test('care reserves once, releases a proven preflight failure, and stops after two delivered follow-ups', t => {
  const dataDir = temp(t);
  let now = start;
  const openDb = () => new CompanionStore(dataDir,{now:()=>now,minGap:()=>60});
  let store = openDb();
  const care = {id:'care-1',revision:0,source:origin('agree',owner),topic:'问纸灯挂上了吗',
    dueAt:start,expiresAt:start+10*HOUR,kind:'followup',state:'open',attempts:0};
  const put = {scope:owner,expectedRevision:0,requestId:'put',care};
  let current = store.putCare(put).care;
  assert.deepEqual(store.putCare(put).care,current);
  assert.throws(() => store.putCare({...put,requestId:'second-id',care:{...care,id:'other'}}),{code:'IDEMPOTENCY_CONFLICT'});
  const due = scope => store.dueCare({scope,now,limit:1}).items;
  const transition = (to,extra = {}) => {
    const input = {scope:owner,id:current.id,from:current.state,to,expectedRevision:current.revision,
      requestId:'step-'+current.revision,...extra};
    current = store.transitionCare(input).care;
    assert.deepEqual(store.transitionCare(input).care,current);
    return current;
  };
  assert.deepEqual(due(owner),[current]);
  assert.deepEqual(due(group),[]);
  transition('reserved');
  store = openDb();
  assert.deepEqual(due(owner),[]);
  transition('open');
  transition('reserved');
  transition('sent',{receiptId:'delivered-1'});
  assert.equal(current.attempts,1);
  assert.equal(current.dueAt,start+2*HOUR);
  assert.deepEqual(due(owner),[]);
  now += 2*HOUR;
  assert.deepEqual(due(owner),[current]);
  transition('reserved');
  transition('sent',{receiptId:'delivered-2'});
  assert.equal(current.attempts,2);
  now += 5*HOUR;
  assert.deepEqual(due(owner),[]);
  assert.throws(() => transition('reserved'),{code:'PERMISSION_DENIED'});
  transition('resolved');
  assert.deepEqual(due(owner),[]);
});

test('route diagnostics require receipt fields and bind pagination to the query scope', t => {
  const store = new CompanionStore(temp(t));
  const request = {agentKind:'acp',providerId:'acp-plugin:one',model:'gemini'};
  const observation = {id:'route-1',traceId:'trace-1',scope:group,purpose:'group',at:start,requested:request,
    actual:{providerId:'provider-other',model:'gemini'},verification:'matched',fallbackReason:null,
    latencyMs:670,status:'ok',runId:'run-1',source:'run',stages:{deliver:null}};
  assert.deepEqual(store.recordRoute({observation}),{stored:true});
  assert.deepEqual(store.recordRoute({observation}),{stored:false});
  assert.throws(() => store.recordRoute({observation:{...observation,latencyMs:77}}),{code:'IDEMPOTENCY_CONFLICT'});
  store.recordRoute({observation:{...observation,id:'route-2',traceId:'trace-2',actual:{}}});
  const first = store.listRoutes({scope:group,limit:1});
  assert.equal(first.items[0].verification,'unverified');
  assert.deepEqual(first.items[0].actual,{providerId:null,model:null});
  const older = store.listRoutes({scope:group,limit:1,cursor:first.nextCursor});
  assert.equal(older.items[0].verification,'mismatch');
  assert.equal(older.items[0].stages.deliver,null);
  assert.equal(older.items[0].fallbackReason,'ROUTE_MISMATCH');
  assert.throws(() => store.listRoutes({scope:otherGroup,limit:1,cursor:first.nextCursor}),{code:'INVALID_INPUT'});
  assert.deepEqual(store.listRoutes({scope:otherGroup}),{items:[],nextCursor:null});
});

test('configuration audit and settings persist atomically with CAS, invalid routes, and scoped undo', t => {
  const dataDir = temp(t);
  const route = {agent:'acp',agentKind:'acp',providerId:'acp-plugin:antigravity',model:'gemini-3-pro',
    modelGroup:'plugin-route',effort:'medium',fastMode:false,agentDeviceId:'share:fixture'};
  fs.writeFileSync(path.join(dataDir,'config.json'), JSON.stringify({
    format:1,configVersion:5,config:{groupPolicies:{123:{modelRoute:{effort:'medium'}}},
      life:{pulseMinutes:9}},
  }));
  let store = createConfigStore({dataDir,defaults:liveDefaults});
  assert.equal(store.load().config.life.pulseMinutes,120);
  assert.equal(store.snapshot().config.groupPolicies['123'].modelRoute,undefined);
  const audit = {scope:owner,actor:'owner',reason:'调整心流与群模型',requestId:'update-1'};
  const patch = {life:{pulseMinutes:180}, groupPolicies:{123:{modelRoute:route}}};
  const updated = store.patch(5,patch,{audit});
  assert.equal(updated.configVersion,6);
  assert.deepEqual(store.patch(5,patch,{audit}),updated);
  assert.throws(() => store.patch(5,{life:{pulseMinutes:240}},{audit}),{code:'IDEMPOTENCY_CONFLICT'});
  assert.throws(() => store.patch(null,{life:{pulseMinutes:240}}),{code:'CONFIG_VERSION_CONFLICT'});
  assert.throws(() => store.patch(6,{life:{pulseMinutes:59}}),/伙伴设置字段无效/u);
  store = createConfigStore({dataDir,defaults:liveDefaults});
  assert.deepEqual(store.load().config.groupPolicies['123'].modelRoute,route);
  const list = store.audit({scope:owner,limit:1});
  assert.deepEqual(list.items[0].keys,['life.pulseMinutes','groupPolicies.123.modelRoute']);
  assert.equal(list.items[0].before['life.pulseMinutes'],120);
  assert.deepEqual(store.audit({scope:group}).items,[]);
  assert.throws(() => store.undo({scope:group,changeId:list.items[0].id,requestId:'wrong',expectedConfigVersion:6}),{code:'PERMISSION_DENIED'});
  const reverted = store.undo({scope:owner,changeId:list.items[0].id,requestId:'undo',expectedConfigVersion:6});
  assert.equal(reverted.configVersion,7);
  assert.equal(reverted.config.life.pulseMinutes,120);
  assert.equal(reverted.config.groupPolicies['123'].modelRoute,undefined);
  assert.equal(store.audit({scope:owner}).items[0].undoOf,list.items[0].id);

  const companion = {...audit,actor:'companion',requestId:'p',reason:'token=secret-marker'};
  assert.throws(() => store.patch(7,{wsUrl:'ws://localhost:4000'},{audit:companion}),{code:'PERMISSION_DENIED'});
  store.patch(7,{life:{pulseMinutes:160}},{audit:companion});
  const latest = store.audit({scope:owner}).items[0];
  store.patch(8,{life:{pulseMinutes:200}});
  store.patch(9,{life:{pulseMinutes:160}});
  assert.throws(() => store.undo({scope:owner,changeId:latest.id,requestId:'refuse',expectedConfigVersion:10}),{code:'REVISION_CONFLICT'});
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir,'config.json'),'utf8'));
  assert.equal(saved.configVersion,10);
  assert.doesNotMatch(JSON.stringify(saved.audit),/secret-marker/u);
});

test('timeline excludes roster-only rows while retaining substantive experiences and editable impressions', t => {
  const now = start;
  const store = new LifeStore(temp(t),{now:()=>now});
  for (const userId of ['11','12','13','14','15','16','17']) {
    store.touchMember({groupId:'123',userId,displayName:'群友'+userId});
  }
  assert.equal(store.readMembers({groupId:'123'}).members.length,7);
  store.upsertMemory({kind:'memory',content:'搭纸灯时试了两次并整理了材料清单',visibility:'group',
    sourceType:'member',sourceGroupId:'123'});
  const first = store.queryTimeline({filter:'memory',groupId:'123',limit:1});
  assert.equal(first.total,1);
  assert.match(first.items[0].content,/材料清单/u);
  store.correctMemory({id:'member:123:11',kind:'impression',content:'擅长修灯罩'});
  assert.ok(store.queryTimeline({filter:'memory',groupId:'123'}).items.some(row => /擅长修灯罩/u.test(row.content)));
  store.forgetMemory({id:'member:123:11',kind:'impression'});
  assert.equal(store.queryTimeline({filter:'impression',groupId:'123'}).items.length,0);
});

test('model picker clears incomplete initial state and preserves the complete ACP route', async t => {
  const channel = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = undefined;
  t.after(() => { globalThis.BroadcastChannel = channel; delete globalThis.window; });
  let options;
  const pluginRoute = {agentKind:'acp',agent:'acp',providerId:'acp-plugin:antigravity',model:'gemini',
    modelGroup:'routing-group',agentDeviceId:'share:demo',effort:'medium',fastMode:false};
  globalThis.window = {location:{hostname:'localhost',search:''}, cindyUI:{
    async pickModel(input) { options = input; return {ok:true,route:pluginRoute}; },
  }};
  const {pickLocalModel} = await import('../ui-src/src/lib/bridge.ts');
  const {formatModelName} = await import('../ui-src/src/lib/format.ts');
  assert.deepEqual(await pickLocalModel(null,{effort:'medium'},'跟随默认模型',true),{ok:true,route:pluginRoute});
  assert.deepEqual(options,{allowRemote:true});
  window.cindyUI.supportsClearOption = true;
  await pickLocalModel(null,{modelGroup:'routing-group'},'跟随默认模型',true);
  assert.deepEqual(options.initial,{modelGroup:'routing-group'});
  assert.deepEqual(options.clearOption,{label:'跟随默认模型',selected:false});
  assert.match(formatModelName(pluginRoute),/gemini.*antigravity.*共享来源/u);
  assert.equal(formatModelName({effort:'medium'}),'跟随默认模型');
  window.cindyUI.pickModel = async () => ({ok:false,errorCode:'INVALID_REQUEST'});
  await assert.rejects(pickLocalModel(null),/模型选择参数无效/u);
  window.cindyUI.pickModel = async () => { throw {errorCode:'UNAVAILABLE'}; };
  await assert.rejects(pickLocalModel(null),/当前设备无法打开模型选择器/u);
  window.cindyUI.pickModel = async () => ({ok:false,errorCode:'CANCELLED'});
  assert.deepEqual(await pickLocalModel(null),{ok:false,cancelled:true});
});
