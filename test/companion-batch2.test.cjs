'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Batch2Store}=require('../node/batch2-store.cjs'),{JobStore}=require('../node/job-store.cjs');
const {createCycles,day}=require('../lib/companion-cycles.cjs');
const {createExplore,hash}=require('../lib/companion-explore.cjs');
const {createJobs}=require('../lib/companion-jobs.cjs');
const {createEvolution,assess}=require('../lib/companion-evolution.cjs');
const scope={selfId:'1301',bindingId:'b',botId:'bot',roomKey:'private:1401'};
const base=Date.UTC(2026,11,12,4),DAY=86400000;
function fixture(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-companion-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const clock={time:base},now=()=>clock.time,policy={enabled:true,dailyQueries:1,dailyCostMicros:100,currency:'CNY',allowedHosts:['example.org','example.com'],maxPagesPerQuery:4};
  const body='这是一份经过独立来源核验的游戏设计资料';
  const store=new Batch2Store(dir,{now,policy:()=>policy,fetchPage:async url=>({url:url.href,excerpt:body+url.hostname})});
  const jobs=new JobStore(dir,{now}),calls=[];
  const rpc=async(method,p)=>{
    calls.push([method,p]);const [name,verb]=method.split('/');
    if(method==='delivery/dispatch'){
      const {receipt}=jobs.prepareDelivery(p);jobs.markFragment(p.scope,p.id,0);
      if(clock.timeout)throw Error('timeout');
      jobs.recordFragment(p.scope,p.id,0,'500');
      return jobs.settleDelivery({scope:p.scope,id:receipt.id,state:'accepted',messageIds:['500']});
    }
    const source=['job','artifact','delivery'].includes(name)?jobs:store;
    const fn=({ 'cycle/list':'listCycles','delivery/list':'listDeliveries','diary/revise':'reviseDiary'})[method]||verb+name[0].toUpperCase()+name.slice(1);
    return source[fn](p);
  };
  const options={rpc,now,state:{},scope:()=>scope,save:async()=>{}};
  return {options,clock,now,rpc,policy,store,calls,body,cycles:createCycles(options)};
}
test('concurrent schedules cannot both run, lease expires and restarted process resumes one missed date at a time',async t=>{
  const {options,clock,cycles,store}=fixture(t);let count=0;
  const action=async()=>{count++;return {evidenceIds:['fact']};};
  await Promise.all([cycles.run('pulse','123',action),createCycles({...options,state:{}}).run('pulse','123',action)]);assert.equal(count,1);
  const {cycle}=store.claimCycle({scope,kind:'diary',slot:day(base),now:base,requestId:'old'});
  clock.time+=3*DAY;const replay=createCycles({...options,state:{}});
  const first=await replay.daily('diary',day(clock.time),async()=>({reason:'no_evidence'}));
  assert.equal(first.cycle.attempt,2);assert.equal(first.cycle.state,'skipped');
  assert.throws(()=>store.finishCycle({scope,id:cycle.id,attempt:1,state:'done',evidenceIds:['bad']}));
  assert.equal(await replay.daily('diary',day(clock.time),action),undefined);
  clock.time+=31000;assert.equal((await replay.daily('diary',day(clock.time),action)).cycle.slot,day(base+DAY));
});
test('diary requires a reason and compare-and-swap, stale revision cannot overwrite a repair',async t=>{
  const {cycles}=fixture(t),input={day:day(base),kind:'self',text:'私密日记',expectedRevision:0};
  await assert.rejects(cycles.diary(input,'bad'));await cycles.diary({...input,reason:'补写'},'good');
  await assert.rejects(cycles.diary({...input,reason:'覆盖'},'late'),/REVISION/);
  assert.equal((await cycles.diary({day:input.day,kind:'self'})).diary.text,input.text);
});
test('no budget no search, quoted sources are exact, conflicts and revoked sources stay out of context',async t=>{
  const {options,policy,store,body,clock}=fixture(t);let searches=0,conflict=false;
  const settings={interests:['游戏设计'],explore:policy};
  const api=createExplore({...options,config:()=>({life:settings}),pickTopic:async()=>0,search:async({query})=>{
    searches++;assert.doesNotMatch(query,/私聊|账号/);return {actualCostMicros:5,urls:['https://example.org/a','https://example.com/b','file:///x']};
  },assess:async()=>({claim:conflict?'不一致的说法':'游戏设计有多种方法',conflict,supported:true,quotes:[body,body]})});
  const run=()=>api.explore(day(clock.time),['私聊账号谈到游戏设计'],()=>{});
  policy.dailyQueries=0;await run();assert.equal(searches,0);policy.dailyQueries=1;
  const row=await run();assert.equal((await api.cards()).length,1);
  await assert.rejects(run());assert.equal(searches,1);
  store.revokeKnowledge({scope,id:row.resultRef,expectedRevision:1,requestId:'revoke'});assert.deepEqual(await api.cards(),[]);
  conflict=true;clock.time+=DAY;await run();assert.deepEqual(await api.cards(),[]);
});
test('unknown charges prevent subsequent searches even if the topic changes',async t=>{
  const {options,policy}=fixture(t);policy.dailyQueries=4;let topic='游戏设计',attempts=0;
  const settings={explore:policy,get interests(){return [topic];}};
  const api=createExplore({...options,config:()=>({life:settings}),pickTopic:async()=>0,search:async()=>{attempts++;throw Error('timeout');}});
  await assert.rejects(api.explore(day(base),[],()=>{}));topic='独立游戏开发';await assert.rejects(api.explore(day(base),[],()=>{}));assert.equal(attempts,1);
});
test('style evaluation needs evidence, repeat corrections invalidate a gain, release gate binds tests and review to a hash',async t=>{
  const {options}=fixture(t);const stats={total:7,responseRate:.3,repeated:0,corrections:0};
  assert.equal(assess(stats,{...stats,total:2}),'insufficient');assert.equal(assess(stats,{...stats,responseRate:.9,corrections:1}),'regressed');
  const baseSha='a'.repeat(40),candidateSha='b'.repeat(40),id='evolution';
  const api=createEvolution({...options,release:{verify:async({state})=>({sha:state==='deployed'?candidateSha:baseSha,online:true,configVerified:true,dataSnapshot:'snapshot',installRef:'receipt',rollbackRef:'backup'})}});
  const go=(state,proof)=>api.transition(id,state,{candidateSha,...proof});
  await go('proposed',{baseSha,problem:'同一句话重复提醒',metric:'repeat',before:2,evidenceIds:['ev']});
  const isolated={baseSha,isolated:true,patchRef:'patch',files:['lib/social.cjs']};
  await assert.rejects(go('isolated',{...isolated,files:['ghost.json']}));await go('isolated',isolated);
  await go('tested',{fullTests:true,resources:true,permissionsUnchanged:true,testRef:'test',forgeRef:'forge'});
  await assert.rejects(go('reviewed',{reviewerId:'bot',passed:true}));
  await assert.rejects(go('reviewed',{reviewerId:'other',passed:true,candidateSha:baseSha}));
  await go('reviewed',{reviewerId:'other',passed:true});await go('approved',{ownerApproved:true,reviewedSha:candidateSha});
  const release={ownerApproved:true,sameDevice:true,namespace:'local',instance:'cindy-qq-bridge'};
  await go('deployed',release);await go('measured',{samples:8,after:1,evidenceIds:['after']});await go('rolled_back',release);
  assert.equal((await api.get(id)).proposal.state,'rolled_back');
});
async function task(t){
  const f=fixture(t),{clock,options}=f;
  const origin={...scope,eventId:'event',messageId:'123',senderId:'1401',at:base,routeKey:'qq:dm:1401'};
  const ref={scope,origin,approved:true,owner:true,originRef:'owner',brief:'画图',expires:base+DAY};
  const base64='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const bytes=Buffer.from(base64,'base64'),sha256=require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  const adapter={submit:async()=>({accepted:true,hostTaskId:'host'}),inspect:async()=>({hostTaskId:'host',status:'completed',verified:true,evidenceRefs:['proof'],artifactIds:['picture']}),
    cancel:async()=>({hostTaskId:'host',cancelled:true}),validGrant:async()=>{if(clock.switch)clock.changed=true;return true;},
    obtain:async id=>({base64,artifact:{id,originTaskId:'host',approvedFor:scope.roomKey,grantRef:'opaque',expiresAt:base+10000,mime:'image/png',sha256,name:'picture.png',bytes:bytes.length}})};
  const api=createJobs({...options,authorize:async()=>ref,adapter,guard:async()=>{assert.ok(!clock.changed);}});
  const start=()=>api.job({op:'start',requestId:'work',originRef:'owner'});
  const verify=job=>api.job({op:'verify',requestId:'verify',jobId:job.id,artifactIds:['picture'],expectedRevision:job.revision});
  return {...f,api,start,verify,ref,adapter};
}
test('job authorization, idempotent submission, cancellation and late result isolation',async t=>{
  const {api,start,verify,ref}=await task(t);ref.quoted=true;await assert.rejects(start());ref.quoted=false;
  const job=await start();assert.equal(job.hostTaskId,'host');assert.equal((await start()).id,job.id);
  const cancelled=await api.job({op:'cancel',requestId:'cancel',jobId:job.id,expectedRevision:job.revision});
  assert.equal(cancelled.status,'cancelled');assert.equal((await verify(cancelled)).status,'cancelled');
});
for(const mode of ['accepted','unknown','cancelled'])test('artifact delivery '+mode+' uses only original target and never retries ambiguously',async t=>{
  const {api,start,verify,clock,calls}=await task(t);const verified=await verify(await start());
  const input={jobId:verified.id,requestId:'delivery',artifactId:'picture',expectedRevision:verified.revision};
  await assert.rejects(api.deliver({...input,path:'C:/private'}));await assert.rejects(api.deliver({...input,groupId:'1101'}));
  clock.timeout=mode==='unknown';clock.switch=mode==='cancelled';const receipt=await api.deliver(input);
  assert.equal(receipt.state,mode);assert.ok(!JSON.stringify(receipt).includes('opaque'));
  if(mode==='unknown')assert.equal((await api.deliver({...input,requestId:'again'})).state,'unknown');
  assert.equal(calls.filter(([m])=>m==='delivery/dispatch').length,mode==='cancelled'?0:1);
});

test('review: reopen an empty evening only with evidence, resume after midnight, never replace hand edits',async t=>{
  const {clock,options,store,calls}=fixture(t);
  const {createLife}=require('../lib/companion-life.cjs');
  for(const late of [true,false]){
    const date=late?'2026-12-12':'2026-12-13';
    clock.time=Date.parse(date+'T22:00:00+08:00');
    const settings={enabled:true,diaryEnabled:true,reflectionEnabled:true,diaryHour:22,pulseMinutes:120};
    const state={next:clock.time+8*3600000,period:7200000};let writes=0,reviews=0;
    function start(){
      const cycles=createCycles({...options,state});
      return createLife({...options,state,cycles,config:()=>({life:settings}),decide:async()=>{writes++;return {diary:'补录'};},reflect:async()=>{reviews++;},trace:e=>{throw e;}});
    }
    const life=start();await life.heartbeat();
    const skipped=store.listCycles({scope,kind:'diary'}).items.find(c=>c.slot===date);assert.equal(skipped.reason,'no_evidence');
    clock.time+=3600000;await life.heartbeat();assert.equal(writes,0);
    state.events=[{...scope,id:'qq:group:1101:'+date,at:clock.time,text:'真实的经历',organizerSource:{senderId:'1401',isOwner:false}}];
    if(!late){
      await createCycles(options).diary({day:date,kind:'self',text:'亲笔记录',reason:'补写',expectedRevision:0},'manual');
      clock.time+=7200000;
    }
    const restored=late?life:start();await restored.heartbeat();clock.time+=60000;await restored.heartbeat();
    assert.equal(reviews,1);assert.equal(writes,0);
    const text=store.readDiary({scope,day:date,kind:'self'}).diary.text;
    if(late)assert.match(text,/群友 1：「真实的经历」/u);
    else assert.equal(text,'亲笔记录');
    assert.equal(calls.filter(([m,p])=>m==='cycle/claim'&&p.slot===date&&p.reopenNoEvidence).length,2);
  }
});

test('ledger serializes concurrent saves and preserves evidence and unknown deliveries',async t=>{
  const {createLedger}=require('../lib/companion-ledger.cjs');
  const {LedgerStore,LEDGER_BYTES,createLedgerTransfers}=require('../node/ledger-store.cjs');
  const stores=['a','b'].map(()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'ledger-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return new LedgerStore(root);
  });
  let i=0,fail=false;
  const transfers=createLedgerTransfers();
  t.after(()=>transfers.clear());
  const db=createLedger({changed(){},rpc:async(method,input)=>{
    if(method==='ledger/load')return stores[i].load();
    if(fail&&method==='ledger/commit')throw Error('write failure');
    if(transfers.has(method))return transfers.run(method,input??{},stores[i]);
    return stores[i].save(input);
  }});
  const state=await db.open(null),id=JSON.stringify(['1301','b','private:1401','inbound','1',0]);
  state.deliveries[id]={state:'unknown',at:1};state.life.events=Array.from({length:380},(_,n)=>({selfId:'1301',bindingId:'b',botId:'bot',at:n,id:'qq:private:1401:'+n,text:'大'.repeat(360)}));
  await Promise.all([db.save(state),db.save(state)]);const saved=stores[0].load();assert.equal(saved.revision,2);
  assert.ok(Buffer.byteLength(JSON.stringify(saved.conversationState))<LEDGER_BYTES);
  assert.equal(saved.conversationState.life.events.length,380);
  fail=true;await assert.rejects(db.save(state),/LEDGER_OUTCOME_UNKNOWN/);assert.equal(stores[0].load().revision,2);
  fail=false;i=1;const next=await db.open(null,state);await assert.rejects(db.save(state));
  assert.equal(next.deliveries[id].state,'unknown');assert.equal(next.life.events,undefined);
});
