const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {LifeStore}=require('../node/life-store.cjs');
const {MediaBridge}=require('../node/media-bridge.cjs');
const {createMaintenance}=require('../lib/companion-maintenance.cjs');
const {createLife}=require('../lib/companion-life.cjs');
const {createVision}=require('../lib/sticker-vision.cjs');
const {publicText}=require('../lib/outbound.cjs');
const {life:defaults}=require('../defaults.json');

const local=(day,hour)=>Date.parse('2026-12-'+day+'T00:00:00+08:00')+hour*3600000;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQpUAAAAASUVORK5CYII=', 'base64');
function temporary(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-maintenance-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}

test('automatic sticker tagging pages past locked rows, confines bytes and compares pending revision before commit',async t=>{
  const dir=temporary(t), catalog=new MediaBridge(dir,dir,()=>{},undefined,{ffmpeg:async()=>({stdout:null})});
  const pending=await catalog.upload({ext:'png',base64:PNG.toString('base64')});
  const denied=await catalog.upload({ext:'png',base64:Buffer.concat([PNG,Buffer.from('extra')]).toString('base64')});
  catalog.save([...Array.from({length:200},(_,i)=>({id:'locked-'+i,status:'pending',locked:true,createdAt:Date.now()+1,bytes:1})),
    pending,{...denied,file:'../outside.png'}]);
  const calls=[],traces=[];
  let now=0, response;
  const rpc=async(method,params)=>{
    calls.push([method,params]);
    if(method==='stickers/list') return catalog.listStickers(params);
    if(method==='stickers/get_image') return catalog.getImage(params);
    if(method==='stickers/update') return catalog.applyAutoTag(params);
    if(method==='trace/append') traces.push(params);
    return {};
  };
  const tasks={
    capabilities:async()=>({hiddenTasks:true,messageAttachments:{kinds:['image'],maxCount:2,maxItemBytes:1024,maxBytes:2048}}),
    create:async request=>{
      assert.equal(request.isolatedWorkspace,true);
      assert.equal(request.permissionMode,'ask');
      return {taskId:'vision',revision:1};
    },
    get:async()=>({taskId:'vision',revision:1}),
    send:async request=>{response=request;return {runId:'vision-run'};},
    getRun:async()=>({runId:'vision-run',taskId:'vision',status:'completed',outputMessageId:'out'}),
    readMessages:async()=>({messages:[{id:'out',role:'assistant',text:JSON.stringify([
      {id:pending.id,caption:'猫眨眼',moods:['疑问'],usageHint:'轻声追问'}])}]})
  };
  const config=()=>({autoCollectStickers:true});
  const first=createVision({tasks,rpc,config,routeOf:()=>null,clean:publicText,changed:()=>{},now:()=>now});
  await first.tick();
  assert.deepEqual(calls.filter(([m])=>m==='stickers/list').map(([,p])=>p.offset),[0,200]);
  assert.deepEqual(response.attachments,[{name:pending.id+'.png',base64:PNG.toString('base64')}]);
  assert.ok(traces.some(row=>row.meta?.stickerId===denied.id&&row.decision==='error'));
  catalog.update({id:pending.id,caption:'人工描述'});
  catalog.retag(pending.id);
  await first.tick();
  assert.equal(catalog.item(pending.id).status,'pending');
  assert.equal(catalog.item(pending.id).caption,'人工描述');
  now+=10000;
  await first.tick();
  await first.tick();
  assert.equal(catalog.item(pending.id).caption,'猫眨眼');
  assert.equal(catalog.item(pending.id).status,'tagged');
});

test('animated stickers use a PNG sheet for vision only and retain the original GIF for QQ',async t=>{
  const dir=temporary(t),gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==','base64');
  const media=new MediaBridge(dir,dir,()=>{},undefined,{ffmpeg:async(name,args)=>{
    assert.equal(name,'ffmpeg');assert.match(args.join(' '),/tile=2x2/);return {stdout:PNG};
  }});
  const {id}=await media.upload({ext:'gif',base64:gif.toString('base64')});
  const preview=await media.getImage({id,forVision:true});
  assert.equal(preview.ext,'png');assert.equal(preview.imageBase64,PNG.toString('base64'));
  assert.equal((await media.getImage({id})).imageBase64,gif.toString('base64'));
});

test('vision recovers decoded tags by completed receipt only, with a second identity check and version guard',async()=>{
  for(const mode of ['ok','old','changed','user','unsupported','denied']){
    const label={id:'cat',caption:'猫',usageHint:'晚安',moods:['困']};
    const run={taskId:'t',runId:'r',acceptedAt:10,status:'completed',outputMessageId:'o'};
    const writes=[];let reads=0,historyReads=0;
    const tasks={getRun:async()=>++reads===2&&mode==='changed'?{...run,outputMessageId:'other'}:run,
      readMessages:async q=>{
        if(q.progressForRun){
          if(mode==='unsupported'||mode==='denied')throw Object.assign(Error(mode),{code:mode==='unsupported'?'UNSUPPORTED_CAPABILITY':'PERMISSION_DENIED'});
          return {items:[]};
        }
        historyReads++;
        return q.after?{items:[{id:'o',role:mode==='user'?'user':'assistant',createdAt:mode==='old'?9:11,content:[label]}]}:
          {items:[{id:'other',role:'assistant',content:[{...label,caption:'串轮'}]}],nextCursor:'next'};
      }};
    const state={job:{taskId:'t',runId:'r',key:'["",null]',versions:{cat:'original'},deadline:15}};
    const rpc=async(method,p)=>{if(method==='stickers/update')writes.push(p);return {};};
    await createVision({tasks,rpc,state,config:()=>({autoCollectStickers:true}),clean:publicText,changed:()=>{},now:()=>20}).tick();
    assert.deepEqual(writes,['ok','unsupported'].includes(mode)?[{...label,status:'tagged',expectedTagVersion:'original'}]:[]);
    if(mode==='denied')assert.equal(historyReads,0);
  }
});

test('automatic sticker tagging sleeps after host failure and retries without using stale output',async t=>{
  const dir=temporary(t), catalog=new MediaBridge(dir,dir,()=>{});
  const pending=await catalog.upload({ext:'png',base64:PNG.toString('base64')});
  const traces=[];
  let now=0,sends=0,fail=true;
  const rpc=async(method,p)=>{
    if(method==='stickers/list') return catalog.listStickers(p);
    if(method==='stickers/get_image') return catalog.getImage(p);
    if(method==='stickers/update') return catalog.applyAutoTag(p);
    if(method==='trace/append') traces.push(p);
    return {};
  };
  const tasks={
    capabilities:async()=>({hiddenTasks:true,messageAttachments:{kinds:['image'],maxCount:2,maxItemBytes:1024,maxBytes:2048}}),
    create:async()=>({taskId:'vision',revision:1}),
    get:async()=>({taskId:'vision',revision:1}),
    send:async()=>({runId:'run-'+ ++sends}),
    getRun:async({runId})=>({runId,taskId:'vision',status:fail?'failed':'completed',outputMessageId:'out'}),
    readMessages:async()=>({messages:[{id:'out',role:'assistant',content:[
      {id:pending.id,caption:'猫',moods:['困'],usageHint:'睡前'}]}]})
  };
  let stored={};
  const restore=()=>{
    const state=structuredClone(stored);
    return createVision({tasks,rpc,state,save:async()=>{stored=structuredClone(state);},config:()=>({autoCollectStickers:true}),routeOf:()=>null,clean:publicText,
      changed:()=>{},now:()=>now});
  };
  let vision=restore();
  await vision.tick();
  assert.equal(stored.job.runId,'run-1');assert.doesNotMatch(JSON.stringify(stored),/base64|iVBOR/);
  tasks.create=async()=>{throw Error('should reuse the saved task');};
  vision=restore();
  await vision.tick();
  assert.equal(traces.at(-1).meta.retryMinutes,1);
  vision=restore();
  now=59999;
  await vision.tick();
  assert.equal(sends,1);
  now=120000;
  fail=false;
  await vision.tick();
  await vision.tick();
  assert.equal(sends,2);
  assert.equal(catalog.item(pending.id).status,'tagged');
});

test('public foraging respects Shanghai hours, holds no private material and accepts only verbatim evidence',async t=>{
  let now=local('08',23), modelResponse={index:0,quote:'这个不存在的断言应该被拒绝。',score:9};
  const store=new LifeStore(temporary(t),{now:()=>now});
  const life={...defaults,minWakeMinutes:10,maxWakeMinutes:10,slackOffProbability:0,sleepConsolidationEnabled:false};
  const cfg={life};
  const url='https://example.org/notes';
  const excerpt='试验表明，宽叶多肉放在窗边会比室内角落生长得更快。';
  store.updateState({patch:{feedUrls:[url]}},life);
  store.appendDaily({date:'2026-12-07',entry:'私聊原文不进入找内容'});
  const calls=[],prompts=[];
  let revokeSource=false;
  const rpc=async(method,p)=>{
    calls.push([method,p]);
    if(method==='life/snapshot') return {state:store.state()};
    if(method==='life/update_state') return store.updateState(p,life);
    if(method==='life/add_discovery') return store.addDiscovery(p);
    if(method==='media/fetch_link_preview') return {ok:true,url,title:'窗边植物',excerpt};
    if(method==='trace/append') return {};
    throw Error('Unexpected RPC '+method);
  };
  const service=createMaintenance({config:()=>cfg,rpc,now:()=>now,random:()=>0.5,clean:publicText,
    changed:()=>{},model:async input=>{
      prompts.push(input);
      if(revokeSource) store.updateState({patch:{feedUrls:[]}},life);
      return modelResponse;
    }});
  await service.tick();
  assert.equal(calls.filter(([m])=>m==='media/fetch_link_preview').length,0);
  now=local('09',10);
  await service.tick();
  assert.equal(store.state().discoveries.length,0);
  assert.equal(store.state().schedule.lastForageOutcome,'skipped');
  modelResponse={index:0,quote:excerpt,score:9};
  revokeSource=true;
  now+=10*60000;
  await service.tick();
  assert.equal(store.state().discoveries.length,0);
  revokeSource=false;
  store.updateState({patch:{feedUrls:[url]}},life);
  now+=10*60000;
  await service.tick();
  now+=10*60000;
  await service.tick();
  assert.equal(store.state().discoveries.length,1);
  assert.equal(store.state().discoveries[0].summary,excerpt);
  assert.equal(store.state().discoveries[0].url,url);
  assert.ok(calls.filter(([m])=>m==='media/fetch_link_preview').every(([,p])=>p.url===url));
  assert.doesNotMatch(JSON.stringify(prompts),/私聊原文/);
  assert.ok(calls.every(([m])=>m!=='send'));
});

test('discovery contact obeys owner scope and quota and persists unknown delivery without repeating',async t=>{
  const now=local('08',10), dir=temporary(t);
  const store=new LifeStore(dir,{now:()=>now});
  const life={...defaults,proactiveMinGapMinutes:10,dailyProactiveLimit:1};
  const cfg={life,ownerUins:['1201'],allowOwnerPrivate:true};
  const primary='https://example.org/notes',secondary='https://example.org/second';
  store.updateState({patch:{feedUrls:[primary,secondary]}},life);
  const a=store.addDiscovery({title:'窗边植物',source:'web',url:primary,sourceUrl:primary,summary:'植物在有光的地方长得更快',score:8}).item;
  const rpc=async(method,p)=>{
    if(method==='life/snapshot') return {state:new LifeStore(dir,{now:()=>now}).state()};
    if(method==='life/update_discovery') return store.updateDiscovery(p);
    if(method==='life/read_arcs') return {items:[]};
    throw Error('Unexpected RPC '+method);
  };
  const row={senderId:'1201',active:now-61*60000,unanswered:0};
  const db={rooms:{owner:row,visitor:{...row,senderId:'1401'}}};
  const sent=[];
  const service=state=>createLife({state,config:()=>cfg,now:()=>now,rpc,publicText,save:async()=>{},trace:()=>{},
    contact:async (target,text)=>{sent.push({target:target.senderId,text});throw Error('timeout after accepting');}});
  await service(db).heartbeat(true);
  assert.equal(sent.length,1);
  assert.equal(sent[0].target,'1201');
  assert.equal(store.state().discoveries[0].status,'reserved');
  await service({rooms:{owner:{...row,pending:false}}}).heartbeat(true);
  assert.equal(sent.length,1);
  assert.equal(store.updateDiscovery({id:a.id,status:'pending',expectedStatus:'pending'}).applied,false);
  const fresh=store.addDiscovery({title:'玻璃试验',source:'web',url:secondary,sourceUrl:secondary,summary:'两个容器的温度变化不一样',score:9});
  const day=Math.floor((now+8*3600000)/86400000);
  await service({rooms:{owner:{...row,pending:false,day,count:1}}}).heartbeat(true);
  assert.equal(sent.length,1);
  assert.equal(store.state().discoveries.find(item=>item.id===fresh.item.id).status,'pending');
});

test('discovery releases confirmed preflight failures and retries exactly once after recovery',async t=>{
  const clock=local('08',10),store=new LifeStore(temporary(t),{now:()=>clock});
  const life={...defaults,proactiveMinGapMinutes:10,dailyProactiveLimit:1};
  const owner='1201',source='https://example.org/post';
  store.updateState({patch:{feedUrls:[source]}},life);
  const item=store.addDiscovery({title:'窗边植物',source:'web',url:source,sourceUrl:source,
    summary:'植物在有光的地方长得更快',score:8}).item;
  let online=false,releaseAvailable=false,invoked=0,attempts=0;
  const state={rooms:{owner:{senderId:owner,active:clock-3600000,unanswered:0}}};
  const rpc=async(method,p)=>{
    if(method==='life/read_arcs')return {items:[]};
    if(method==='life/snapshot')return {state:store.state()};
    if(method==='life/update_discovery'){
      if(p.status==='pending'&&!releaseAvailable)throw Error('临时写入故障');
      return store.updateDiscovery(p);
    }
    throw Error('Unexpected '+method);
  };
  const service=createLife({state,config:()=>({life,ownerUins:[owner],allowOwnerPrivate:true}),rpc,
    now:()=>clock,save:async()=>{},trace:()=>{},publicText,contact:async()=>{
      attempts++;
      if(!online)throw Object.assign(Error('确认绑定失败'),{notSent:true});
      invoked++;
      return [{ok:true,partsSent:1}];
    }});
  await service.heartbeat(true);
  assert.equal(invoked,0);
  assert.equal(state.rooms.owner.pending,false);
  assert.equal(store.state().discoveries[0].status,'reserved');
  assert.deepEqual(state.discoveryReleases,[item.id]);
  online=releaseAvailable=true;
  await service.heartbeat(true);
  await service.heartbeat(true);
  assert.equal(attempts,2);
  assert.equal(invoked,1);
  assert.equal(store.state().discoveries[0].status,'shared');
  assert.deepEqual(state.discoveryReleases,[]);
  assert.equal(state.rooms.owner.count,1);
  assert.equal(state.rooms.owner.unanswered,1);
});

test('night archive is incremental, private, restart-safe and retries a failed write on the same day',t=>{
  const dir=temporary(t);
  let now=local('08',2);
  const life={...defaults,sleepHour:3};
  let store=new LifeStore(dir,{now:()=>now});
  store.appendDaily({date:'2026-12-07',entry:'只有主人知道的日志'});
  store.writeDiary({date:'2026-12-07',kind:'self',content:'私密睡前日记'});
  const saved=store.readDoc({path:'memory/daily/2026-12-07.md'}).content;
  assert.deepEqual(store.consolidateNight(life),{skipped:true});
  now=local('08',3);
  const write=store.write.bind(store);
  store.write=(target,content)=>{if(target.startsWith('memory/nightly'))throw Error('disk unavailable');return write(target,content);};
  assert.throws(()=>store.consolidateNight(life),/disk unavailable/);
  store=new LifeStore(dir,{now:()=>now});
  assert.deepEqual(store.consolidateNight(life),{date:'2026-12-08',sources:2});
  const archive='memory/nightly/2026-12-08.md';
  assert.match(store.readDoc({path:archive}).content,/只有主人知道的日志[\s\S]*私密睡前日记/);
  assert.equal(store.readDoc({path:'memory/daily/2026-12-07.md'}).content,saved);
  assert.throws(()=>store.writeDoc({path:archive,content:'bad'}),/只读/);
  assert.ok(store.queryTimeline({filter:'memory'}).items.some(item=>item.id==='doc:'+archive&&item.visibility==='private'));
  assert.ok(store.queryTimeline({groupId:'1101'}).items.every(item=>!item.content.includes('只有主人知道')));
  store=new LifeStore(dir,{now:()=>now});
  assert.deepEqual(store.consolidateNight(life),{skipped:true,date:'2026-12-08'});
  store.appendDaily({date:'2026-12-08',entry:'第二天新增'});
  now=local('09',3);
  assert.deepEqual(store.consolidateNight(life),{date:'2026-12-09',sources:1});
  assert.match(store.readDoc({path:'memory/nightly/2026-12-09.md'}).content,/第二天新增/);
  assert.doesNotMatch(store.readDoc({path:'memory/nightly/2026-12-09.md'}).content,/只有主人知道/);
});
