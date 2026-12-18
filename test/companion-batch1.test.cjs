'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {CompanionStore}=require('../node/companion-store.cjs');
const state=require('../lib/companion-state.cjs'),social=require('../lib/social.cjs');
const host=require('../lib/host-im.cjs'),{createLife}=require('../lib/companion-life.cjs');
const hour=3600000,base=Date.UTC(2026,11,16,2);
const scope={selfId:'1301',bindingId:'bound',botId:'bot',roomKey:'group:1101'};
function fixture(t){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'companion-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const clock={at:base},now=()=>clock.at;
  const store=new CompanionStore(root,{now,findInbound:()=>({text:'你就是废物'})});
  const room={people:{}},calls=[];
  const methods={'emotion/apply':'applyEmotion','emotion/read':'readEmotion','profile/patch':'patchProfile','care/put':'putCare','care/due':'dueCare','care/transition':'transitionCare','route/record':'recordRoute'};
  const rpc=async(method,input)=>{
    calls.push([method,input]);
    if(methods[method]) return store[methods[method]](input);
    if(['life/read_arcs','memory/timeline','life/decay_affect','life/write_diary'].includes(method)) return {items:[]};
    throw Error(method);
  };
  async function inbound(id,text,mood='neutral',extra={},overrides={}){
    const e={scope,selfId:'1301',senderId:'1401',senderName:'小蓝',groupId:'1101',messageId:String(id),text,directed:true,timestamp:now(),...extra};
    e.roomKey=e.groupId?'group:'+e.groupId:'private:'+e.senderId;
    const scene={event:e},result={confidence:1,aboutMe:true,mood,...overrides};
    await state.update({rpc,scene,result,room,previous:room.care,traceId:'trace-'+id,now:now()});
    return scene;
  }
  return {store,clock,now,rpc,room,calls,inbound};
}
test('same event applies once, independent hurts accumulate, same member repair and warmth resolve',async t=>{
  const {store,inbound,room}=fixture(t);
  const read=()=>store.readEmotion({scope,memberId:'1401'}).emotion;
  const first=await inbound(1,'你就是废物','hurt');
  assert.equal(read().phase,'hurt');assert.equal(Object.keys(first.affect).length,4);
  await inbound(1,'你就是废物','hurt');assert.equal(read().revision,1);
  await inbound(2,'你真蠢','hurt');assert.equal(read().phase,'sad');assert.equal(room.people['1401'].trust,-2);
  await inbound(3,'对不起','repair',{senderId:'1402'});assert.equal(read().phase,'sad');
  await inbound(4,'对不起','repair');assert.equal(read().phase,'recovering');
  await inbound(5,'谢谢你','warm');assert.equal(read().phase,'resolved');assert.deepEqual(read().unresolved,[]);
});
test('reported speech, comfort, low confidence and third-party attacks do not hurt',async t=>{
  const {store,inbound}=fixture(t);
  for(const [i,[text,e,r]] of [['他说你就是废物'],['他就是废物'],['你别难过'],['你就是废物',{quote:{text:'引用'}}],['你就是废物',{}, {confidence:0.4}],['小明真蠢',{}, {aboutMe:false}]].entries()){
    await inbound(i+1,text,'hurt',e,r);
    assert.equal(store.readEmotion({scope,memberId:'1401'}).emotion.phase,'steady');
  }
});
test('profile address corrected, revoked and expired in one group, identities isolated',async t=>{
  const {inbound,clock}=fixture(t);
  assert.equal((await inbound(1,'叫我小星')).member.address,'小星');
  assert.equal((await inbound(2,'叫我小蓝')).member.address,'小蓝');
  assert.equal((await inbound(3,'嗨','neutral',{senderId:'1402'})).member.address,undefined);
  assert.equal((await inbound(4,'嗨','neutral',{groupId:'1102'})).member.address,undefined);
  const member=(await inbound(5,'别叫我小蓝')).member;
  assert.equal(member.address,undefined);assert.equal(member.boundary,'别叫我小蓝');
  clock.at+=91*24*hour;assert.deepEqual((await inbound(6,'嗨')).member,{});
});
const dm={isOwner:true,groupId:undefined,directed:false};
test('private confiding has private evidence, can be dismissed and cannot be projected into a group',async t=>{
  const {room,inbound,clock,store}=fixture(t);
  await inbound(1,'你就是废物','hurt',dm);
  const scene=await inbound(2,'你真蠢','hurt',dm);
  assert.ok(Number.isFinite(scene.affect.missingOwner));assert.equal(room.care.kind,'confide');
  const priv=room.care.scope;
  await inbound(3,'别再提了','neutral',dm);assert.equal(room.care,undefined);
  clock.at+=6*hour;assert.deepEqual(store.dueCare({scope:priv,now:clock.at,limit:10}).items,[]);
  assert.equal((await inbound(4,'嗨')).affect.missingOwner,undefined);
});
test('private confiding uses a real receipt, releases known failures and never retries uncertain delivery',async t=>{
  for(const mode of ['accepted','unknown','notSent','pressure']){
    const {inbound,clock,now,rpc,room,calls}=fixture(t);
    await inbound(1,'你就是废物','hurt',dm);
    const {event}=await inbound(2,'你真蠢','hurt',dm);
    const ledger={},life={enabled:true,proactiveDmEnabled:true,proactiveMinGapMinutes:30,dailyProactiveLimit:3,quietStartHour:23,quietEndHour:7};
    let attempts=0;
    const control=createLife({state:ledger,config:()=>({life}),now,rpc,save:async()=>{},trace:err=>{if(!err.notSent)throw err;},
      decide:async input=>input.confide?{text:mode==='pressure'?'快哄我':'刚才我有点委屈。'}:{},
      contact:async()=>{attempts++;if(mode==='notSent'&&attempts===1)throw Object.assign(Error('offline'),{notSent:true});
        return [{ok:true,partsSent:1,messageIds:mode==='unknown'?[]:['501']}];}});
    control.observe(event,{...scope,taskId:'task',runId:'r',lane:{routeKey:'qq:dm:1401'}},room.care);
    clock.at+=5*hour;await control.heartbeat(true);clock.at+=hour;await control.heartbeat(true);
    assert.equal(attempts,mode==='pressure'?0:mode==='notSent'?2:1);
    const sent=calls.filter(([m,p])=>m==='care/transition'&&p.to==='sent');
    assert.deepEqual(sent.map(([,p])=>p.receiptId),['pressure','unknown'].includes(mode)?[]:['501']);
  }
});
test('requested models and observed routes are independent and each trace survives persistence',async t=>{
  const {store,rpc}=fixture(t);
  const route={agentKind:'agent',model:'daily',providerId:'p'};
  const config={lifeModelRoute:route,socialModelRoute:{...route,model:'judge'},reviewModelRoute:{...route,model:'review'}};
  for(const [purpose,model] of [['review','review'],['explore','daily'],['judge','judge']])assert.equal(host.routeFor(config,purpose).model,model);
  assert.throws(()=>host.routeFor({lifeModelRoute:{...route,agentDeviceId:'remote'}},'explore'),/REMOTE/);
  for(const [traceId,actualRoute] of [['matched',route],['mismatch',{...route,providerId:'other'}],['unverified',{model:'daily'}]]){
    const observation=host.observation({purpose:'life',scope,traceId,requested:route,started:base,now:base+40,receipt:{actualRoute}});
    assert.equal(observation.verification,traceId);assert.equal(observation.latencyMs,40);
    await rpc('route/record',{observation});
  }
  const {items}=store.listRoutes({scope,limit:10});assert.equal(items.length,3);
  for(const row of items) assert.equal(row.verification,row.traceId);
});
test('diary and review checks run without fresh input between pulses and honor the new interval',async t=>{
  const {now,rpc,clock}=fixture(t);const ledger={last:base,next:base+2*hour,period:2*hour};
  const life={enabled:true,diaryHour:10,reflectionEnabled:true,diaryEnabled:true,pulseMinutes:60};
  let reviewed=0,diaries=0;
  const task=createLife({state:ledger,now,config:()=>({life}),writeStandaloneDiary:async row=>{assert.equal(row.content,'打球');diaries++;},rpc:async(m,p)=>{
    if(m==='memory/timeline')return {items:[{at:base,visibility:'group',content:'打球'}]};
    assert.notEqual(m,'life/write_diary');return rpc(m,p);
  },decide:async()=>({diary:'打球'}),reflect:async()=>{reviewed++;},save:async()=>{}});
  clock.at+=100;await task.heartbeat();await task.heartbeat();
  assert.equal(ledger.next,base+hour);assert.equal(reviewed,1);assert.equal(diaries,1);
});
test('mention questions and sticker requests block reactions but actual pokes still work',()=>{
  for(const text of ['随便发个表情','你为什么没回我','帮我查天气','你错了','能不能发图','斗图','请回答','还好吗？'])assert.ok(social.needsAnswer({text,directed:true},{}),text);
  assert.equal(social.needsAnswer({text:'哈哈哈',directed:true},{}),false);
});
