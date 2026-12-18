'use strict';

const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {Batch2Store}=require('../node/batch2-store.cjs');
const {CompanionStore}=require('../node/companion-store.cjs');
const {JobStore}=require('../node/job-store.cjs');
const {LinkPreview}=require('../node/link-preview.cjs');
const {createConfigStore}=require('../lib/config-store.cjs');
const defaults=require('../defaults.json');

const start=Date.parse('2026-01-06T09:00:00+08:00');
const day='2026-01-06';
const scope={selfId:'42',bindingId:'bind-a',botId:'friend',roomKey:'private:18'};
const group={...scope,roomKey:'group:123'};
const hash=value=>createHash('sha256').update(value).digest('hex');
function root(t) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'qq-batch2-'));
  t.after(()=>{
    assert.equal(path.dirname(fs.realpathSync(directory)),fs.realpathSync(os.tmpdir()));
    fs.rmSync(directory,{force:true,recursive:true});
  });
  return directory;
}

test('cycles serialize competing tick and scheduler, recover an expired lease, and mark a blank day',t=>{
  const directory=root(t);
  let now=start;
  const open=()=>new Batch2Store(directory,{now:()=>now});
  const tick={scope,kind:'diary',slot:'2026-01-05',now,requestId:'tick'};
  const first=open().claimCycle(tick);
  assert.equal(first.granted,true);
  assert.equal(first.cycle.attempt,1);
  assert.deepEqual(open().claimCycle(tick),{...first,granted:false});
  assert.equal(open().claimCycle({...tick,requestId:'scheduler'}).granted,false);
  now=first.cycle.leaseUntil+1;
  const next=open().claimCycle({...tick,now,requestId:'boot'});
  assert.equal(next.granted,true);
  assert.equal(next.cycle.id,first.cycle.id);
  assert.equal(next.cycle.attempt,2);
  const finish={scope,id:next.cycle.id,attempt:1,state:'skipped',evidenceIds:[]};
  assert.throws(()=>open().finishCycle(finish),{code:'REVISION_CONFLICT'});
  const finished=open().finishCycle({...finish,attempt:2});
  assert.equal(finished.cycle.reason,'no_evidence');
  assert.deepEqual(open().finishCycle({...finish,attempt:2}),finished);
  assert.equal(open().claimCycle({...tick,now,requestId:'again'}).granted,false);
  assert.equal(open().listCycles({scope,kind:'diary'}).items[0].state,'skipped');
  assert.deepEqual(open().listCycles({scope:group}).items,[]);
});

test('diary revisions preserve previous material on CAS failure and stay private',t=>{
  const directory=root(t);
  const newStore=()=>new Batch2Store(directory,{now:()=>start});
  const input={scope,day,kind:'for-owner',requestId:'draft',expectedRevision:0,
    text:'今天先试灯罩。\n没有外发。',reason:'记录试挂',sourceIds:['approved-diary-proof']};
  const {diary}=newStore().reviseDiary(input);
  assert.equal(diary.revision,1);
  const revised={...input,requestId:'revision',expectedRevision:1,text:'试了两种纸。'};
  assert.equal(newStore().reviseDiary(revised).diary.revision,2);
  assert.throws(()=>newStore().reviseDiary({...input,requestId:'stale'}),{code:'REVISION_CONFLICT'});
  assert.equal(newStore().readDiary({scope,day,kind:'for-owner'}).diary.text,revised.text);
  assert.equal(newStore().readDiary({scope:{...scope,bindingId:'other'},day,kind:'for-owner'}).diary,null);
  assert.throws(()=>newStore().readDiary({scope:group,day,kind:'for-owner'}),{code:'PERMISSION_DENIED'});
  assert.throws(()=>newStore().listDiaries({scope:group}),{code:'PERMISSION_DENIED'});
});

function policy(settings={}) {
  return {enabled:true,dailyQueries:2,dailyCostMicros:100,currency:'CNY',
    allowedHosts:['docs.example.com','public.example.org'],maxPagesPerQuery:2,...settings};
}

test('exploration enforces persistent shared budgets and holds unsettled debits across midnight',t=>{
  const directory=root(t);
  let now=start;
  const disabled=new Batch2Store(directory,{now:()=>now});
  const reserve={scope,topicId:'lamps',queryHash:hash('paper lanterns'),day,requestId:'first',maxCostMicros:60};
  assert.throws(()=>disabled.reserveExplore(reserve),{code:'BUDGET_EXCEEDED'});
  const open=()=>new Batch2Store(directory,{now:()=>now,policy:()=>policy()});
  const first=open().reserveExplore(reserve);
  assert.equal(first.remainingCostMicros,40);
  assert.deepEqual(open().reserveExplore(reserve),first);
  assert.throws(()=>open().reserveExplore({...reserve,scope:group,topicId:'different',requestId:'second'}),
    {code:'BUDGET_EXCEEDED'});
  assert.throws(()=>open().reserveExplore({...reserve,requestId:'new-request',maxCostMicros:10}),
    {code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(open().settleExplore({scope,reservationId:first.reservationId,actualCostMicros:null,status:'unknown'}).settled,false);
  now+=86_400_000;
  const nextDay={...reserve,day:'2026-01-07',requestId:'tomorrow',maxCostMicros:20};
  assert.throws(()=>open().reserveExplore(nextDay),{code:'OUTCOME_UNKNOWN'});
  assert.throws(()=>open().settleExplore({scope:group,reservationId:first.reservationId,actualCostMicros:10,status:'ok'}),
    {code:'PERMISSION_DENIED'});
  assert.equal(open().settleExplore({scope,reservationId:first.reservationId,actualCostMicros:35,status:'ok'}).settled,true);
  assert.equal(open().reserveExplore(nextDay).remainingCostMicros,80);
});

test('explore policy validates exact hosts, limits, defaults, and redirect host gate',async t=>{
  const directory=root(t);
  const store=createConfigStore({dataDir:directory,defaults});
  const loaded=store.load();
  assert.equal(loaded.config.life.explore.dailyCostMicros,0);
  assert.deepEqual(loaded.config.life.interests,['二次元动画','游戏设计','独立游戏开发']);
  assert.throws(()=>store.patch(loaded.configVersion,{life:{explore:{maxPagesPerQuery:5}}}),{code:'INVALID_INPUT'});
  assert.throws(()=>store.patch(loaded.configVersion,{life:{explore:{allowedHosts:['localhost']}}}),{code:'INVALID_INPUT'});
  assert.throws(()=>store.patch(loaded.configVersion,{life:{explore:{allowedHosts:['file:///fixture']}}}),{code:'INVALID_INPUT'});
  const config=store.patch(loaded.configVersion,{life:{explore:policy({allowedHosts:['Docs.Example.COM.']})}});
  assert.deepEqual(config.config.life.explore.allowedHosts,['docs.example.com']);
  assert.deepEqual(createConfigStore({dataDir:directory,defaults}).load(),{configVersion:config.configVersion,config:config.config});
  let lookup=false;
  const preview=new LinkPreview({lookup:async()=>{lookup=true;return [{address:'8.8.8.8',family:4}];}});
  await assert.rejects(preview.load(new URL('https://public.example.org/'),undefined,()=>false),/未获允许/u);
  assert.equal(lookup,false);
});

test('verified knowledge needs fetched excerpts and independent sources; revocation clears queued shares',async t=>{
  const directory=root(t);
  const clock=()=>start;
  let fetched=0;
  const open=()=>new Batch2Store(directory,{now:clock,policy:()=>policy(),fetchPage:async(url,allow)=>{
    fetched++;
    assert.equal(allow(new URL('https://other.example.net/x')),false);
    assert.equal(allow(new URL('file:///mock')),false);
    return {url:url.href,excerpt:url.hostname==='docs.example.com'?'纸灯一号试验报告':'独立材料结果'};
  }});
  const store=open();
  const reserve=store.reserveExplore({scope:group,topicId:'lamps',queryHash:hash('paper lanterns'),day,requestId:'reserve',maxCostMicros:20});
  const lookup=url=>store.fetchExplore({scope:group,reservationId:reserve.reservationId,url});
  await assert.rejects(lookup('http://127.0.0.1/path'),{code:'PERMISSION_DENIED'});
  const first=await lookup('https://docs.example.com/fixtures?utm_source=discard');
  const duplicated=await lookup('https://docs.example.com/fixtures#section');
  assert.deepEqual(duplicated,first);
  const second=await lookup('https://public.example.org/test');
  await assert.rejects(lookup('https://public.example.org/other'),{code:'BUDGET_EXCEEDED'});
  assert.equal(fetched,2);
  function citation({url,excerpt,fetchedAt,hash}) { return {url,quote:excerpt,fetchedAt,hash}; }
  const card={id:'lamps-evidence',topicId:'lamps',title:'纸灯公开资料',claim:'材料厚度影响散热',status:'verified',
    expiresAt:start+40_000,visibility:'group',groupId:'123',sources:[citation(first),citation(second)]};
  const write={scope:group,requestId:'card',expectedRevision:0,card};
  assert.throws(()=>store.putKnowledge({...write,card:{...card,sources:[{...citation(first),quote:'编造原文'},citation(second)]}}),
    {code:'PERMISSION_DENIED'});
  assert.throws(()=>store.putKnowledge({...write,card:{...card,sources:[citation(first),citation(first)]}}),{code:'INVALID_INPUT'});
  assert.equal(store.putKnowledge(write).card.status,'verified');
  const queue=new CompanionStore(directory,{now:clock,careEligible:(scope,item)=>store.canShareKnowledge(scope,item)});
  function share(topic,id) {
    return queue.putCare({scope:group,expectedRevision:0,requestId:id,care:{id,revision:0,topic,dueAt:start,expiresAt:start+30_000,
      source:{eventId:id,at:start,kind:'verified',visibility:'group',groupId:'123',evidenceRef:card.id},
      kind:'share',state:'open',attempts:0}});
  }
  share('试用分享','share');
  assert.equal(queue.dueCare({scope:group,now:start}).items.length,1);
  store.putKnowledge({...write,requestId:'dispute',expectedRevision:1,card:{...card,status:'disputed'}});
  assert.deepEqual(queue.dueCare({scope:group,now:start}).items,[]);
  share('另一个排队分享','share-revoked');
  open().revokeKnowledge({scope:group,id:card.id,requestId:'revoke',expectedRevision:2});
  assert.deepEqual(open().listKnowledge({scope:group,status:'verified'}).items,[]);
  assert.deepEqual(open().listKnowledge({scope}).items,[]);
  assert.deepEqual(open().db.load(group).state.care[JSON.stringify('share-revoked')].item.state,'resolved');
  assert.deepEqual(open().putKnowledge(write).card.sources,[]);
});

test('evolution binds tests and independent review to one SHA and records rollback',t=>{
  const store=new Batch2Store(root(t),{now:()=>start});
  let proposal={id:'improvement',scope,baseSha:'a'.repeat(40),problem:'改善漏接回执',evidenceIds:['review-evidence'],
    metric:'原消息回执率',before:0.5,after:null,state:'proposed',authorId:'author'};
  let rev=0, count=0;
  const put=(next)=>{
    const result=store.putEvolution({scope,requestId:'proposal-'+count++,expectedRevision:rev,proposal:next});
    rev=result.revision;
    proposal=result.proposal;
    return proposal;
  };
  put(proposal);
  put({...proposal,state:'isolated',candidateSha:'b'.repeat(40),patchRef:'worktree-1'});
  put({...proposal,state:'tested',testRef:'checks-1'});
  assert.throws(()=>put({...proposal,state:'reviewed',reviewerId:'author',reviewedSha:proposal.candidateSha}),
    {code:'PERMISSION_DENIED'});
  put({...proposal,state:'reviewed',reviewerId:'independent',reviewedSha:proposal.candidateSha});
  assert.throws(()=>put({...proposal,state:'approved',candidateSha:'c'.repeat(40),reviewedSha:'c'.repeat(40)}),
    {code:'REVISION_CONFLICT'});
  const {reviewerId,reviewedSha,testRef,...reset}=proposal;
  put({...reset,candidateSha:'c'.repeat(40),state:'isolated'});
  put({...proposal,state:'tested',testRef:'checks-2'});
  put({...proposal,state:'reviewed',reviewerId:'independent',reviewedSha:proposal.candidateSha});
  put({...proposal,state:'approved'});
  put({...proposal,state:'deployed',forgeRef:'forge-verified',rollbackRef:'rollback-existing'});
  put({...proposal,state:'measured',after:0.9});
  put({...proposal,state:'rolled_back'});
  assert.equal(store.getEvolution({scope,id:proposal.id}).proposal.rollbackRef,'rollback-existing');
});

test('artifacts use validated host staging, native signatures, scoped grants, expiry and safe projection',t=>{
  const directory=root(t);
  let now=start;
  const open=()=>new JobStore(directory,{now:()=>now});
  const job=makeJob(open(),scope,'stage');
  const data=Buffer.from('示例文件。');
  const inputs={scope,jobId:job.id,originTaskId:job.hostTaskId,expiresAt:start+10_000,name:'safe.txt',mime:'text/plain',
    bytes:data.length,sha256:hash(data),id:'artifact',grantRef:'private-host-reference',approvedFor:scope.roomKey};
  assert.throws(()=>open().stageArtifact({scope:group,artifact:inputs,offset:0,base64:data.toString('base64')}),
    {code:'SCOPE_CHANGED'});
  const first=data.subarray(0,3), second=data.subarray(3);
  assert.equal(open().stageArtifact({scope,artifact:inputs,offset:0,base64:first.toString('base64')}).offset,3);
  assert.equal(open().stageArtifact({scope,artifact:inputs,offset:0,base64:first.toString('base64')}).offset,3);
  assert.equal(open().stageArtifact({scope,artifact:inputs,offset:3,base64:second.toString('base64')}).done,true);
  assert.deepEqual(open().registerArtifact({scope,artifact:inputs,expectedRevision:0,requestId:'register'}),{id:'artifact'});
  const view=open().resolveArtifact({scope,jobId:job.id,id:inputs.id});
  assert.equal(view.artifact.name,'safe.txt');
  assert.doesNotMatch(JSON.stringify(view),/private-host-reference/u);
  assert.doesNotMatch(JSON.stringify(open().db.load(scope).state),/private-host-reference/u);
  const fake={...inputs,id:'fake-png',name:'fake.png',mime:'image/png'};
  open().stageArtifact({scope,artifact:fake,offset:0,base64:data.toString('base64')});
  assert.throws(()=>open().registerArtifact({scope,artifact:fake,expectedRevision:0,requestId:'forged-type'}),{code:'INVALID_INPUT'});
  now+=10_001;
  open().pruneArtifacts();
  assert.deepEqual(fs.readdirSync(path.join(directory,'task-artifacts')),[]);
  assert.throws(()=>open().resolveArtifact({scope,jobId:job.id,id:inputs.id}),{code:'PERMISSION_DENIED'});
});

test('dispatch intent survives a crash and only reconciled outbound receipts may close it',t=>{
  const directory=root(t);
  const open=()=>new JobStore(directory,{now:()=>start});
  let job=makeJob(open(),scope,'crash');
  job=open().putJob({scope,requestId:'verify-crash',expectedRevision:job.revision,
    job:{...job,status:'verified',evidenceRefs:['evidence'],publicConclusion:'已核对结果'}}).job;
  const request={scope,jobId:job.id,requestId:'dispatch-once',replyTo:job.origin.messageId};
  const {receipt}=open().reserveDelivery(request);
  assert.equal(open().prepareDelivery({scope,id:receipt.id}).ready,true);
  open().markFragment(scope,receipt.id,0);
  assert.equal(open().prepareDelivery({scope,id:receipt.id}).receipt.state,'unknown');
  assert.equal(open().reserveDelivery({...request,requestId:'next-attempt'}).created,false);
  assert.throws(()=>open().settleDelivery({scope,id:receipt.id,state:'not_sent',messageIds:[]}),{code:'OUTCOME_UNKNOWN'});
  assert.throws(()=>open().settleDelivery({scope,id:receipt.id,state:'accepted',messageIds:[]}),{code:'INVALID_INPUT'});
  const settled=open().settleDelivery({scope,id:receipt.id,state:'accepted',messageIds:['actual-qq-ref']});
  assert.equal(settled.receipt.state,'accepted');
  assert.equal(open().listDeliveries({scope,jobId:job.id}).items[0].messageIds[0],'actual-qq-ref');
});

function makeJob(store,scope,key) {
  const isGroup=scope.roomKey.startsWith('group:');
  const origin={...scope,eventId:'event-'+key,senderId:'18',messageId:'1002',at:start-100,
    routeKey:isGroup?'qq:'+scope.roomKey:'qq:dm:18'};
  const job={id:'job-'+key,scope,origin,requestId:'start-'+key,revision:0,kind:'work',backend:'orca',
    status:'pending_review',hostTaskId:null,hostRunId:null,progress:null,updatedAt:start,deadline:start+86_400_000,
    artifactIds:[],evidenceRefs:[]};
  const put=job=>store.putJob({scope,job,expectedRevision:job.revision,requestId:job.id+'-rev'+job.revision}).job;
  return put({...put({...put(job),status:'approved'}),status:'submitted',hostTaskId:'actual-host-task-'+key});
}
