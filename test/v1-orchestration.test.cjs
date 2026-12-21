'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHost,localRoute,validateRoutes,selectBinding}=require('../lib/host-im.cjs');
const {batch,identify,metrics}=require('../lib/inbound.cjs');
const {parse,publicText,createSender}=require('../lib/outbound.cjs');
const {createLife,canContact,keyFor}=require('../lib/companion-life.cjs');
const {createTickets}=require('../lib/tickets.cjs');
const {build}=require('../lib/context-builder.cjs');
const groupId='12345',selfId='22222',owner='33333',senderId='44444',messageId='55';
const runtime={selfId,connected:true,loggedIn:true};
const c={...require('../defaults.json'),ownerUins:[owner],groupPolicies:{[groupId]:{mode:'smart',voice:{enabled:true}}}};
const event={selfId,senderId,messageId,roomKey:'group:'+groupId,groupId,roomType:'group',at:true,directed:true,text:'请调查群附件',isOwner:false};
const scope={selfId,senderId,messageId,groupId,bindingId:'b',botId:'bot',lane:{botId:'bot',routeKey:'qq:group:'+groupId},runId:'run',taskId:'task'};
const config=()=>c;
const bindings=[{id:'b',botId:'bot',ownerPaired:true}];
test('reject remote routes, ambiguous or missing selected companion',()=>{
  assert.throws(()=>validateRoutes({groupPolicies:{[groupId]:{modelRoute:{agentDeviceId:'remote'}}}}),{code:'REMOTE_ROUTE_UNSUPPORTED'});
  assert.throws(()=>localRoute({agentDeviceId:'remote'}));
  assert.throws(()=>selectBinding(bindings,'deleted'));
  assert.throws(()=>selectBinding([...bindings,{id:'b2',botId:'other'}]));
});
test('native owner and group lanes use sender, host card, output ID and revocation guard',async()=>{
  const events=[],requests=[];
  const tasks={capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async r=>events.push(r),
    listBindings:async()=>bindings,reportStatus:async r=>events.push(r),listLanes:async()=>[],
    ensureLane:async r=>({...r,isOwnerLane:r.target==='canonical',sessionId:'session',revision:3}),
    send:async r=>{requests.push(r);return {runId:'run'};},getRun:async()=>({taskId:'session',runId:'run',status:'completed',outputMessageId:'yes'}),
    readMessages:async r=>{assert.equal(r.progressForRun,'run');return {messages:[{id:'no',text:'private'},{id:'yes',role:'assistant',text:'ok'}]};}};
  const host=createHost({tasks,config,changed(){}});await host.refresh(runtime);
  assert.equal(events[0].candidates[0].senderId,owner);
  const dm={selfId,senderId:owner,isOwner:true};const pin=host.pin(dm);
  assert.equal(await host.ask(pin,dm,{text:'hi'},{}),'ok');
  assert.equal(requests[0].relay.sender.isOwner,true);
  assert.equal(requests[0].relay.platform,'qq');
  await host.ask(host.pin(event),{...event,senderId:owner,isOwner:true},{text:'hi'},{});
  assert.equal(requests[1].relay.sender.isOwner,false);host.invalidate();await assert.rejects(host.guard(pin));
});
test('a guard from an invalidated epoch cannot clear a newer rebound binding',async()=>{
  let active=bindings;
  const tasks={capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async()=>{},
    listBindings:async()=>active,reportStatus:async()=>{},listLanes:async()=>[]};
  const host=createHost({tasks,config,changed(){}});await host.refresh(runtime);
  const old=host.pin(event);
  let resolveOld;
  const read=tasks.listBindings;
  tasks.listBindings=()=>{
    tasks.listBindings=read;
    return new Promise(resolve=>{resolveOld=resolve;});
  };
  const stale=host.guard(old);
  host.invalidate();active=[{...bindings[0],id:'b2'}];await host.refresh(runtime);
  const next=host.pin(event);
  resolveOld(bindings);await assert.rejects(stale,{code:'IM_BINDING_CHANGED'});
  await host.guard(next);assert.equal(next.bindingId,'b2');
});
test('refresh failure invalidates a binding that became unauthorized during the lane read',async()=>{
  let active=bindings;
  const tasks={capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async()=>{},
    listBindings:async()=>active,reportStatus:async()=>{},listLanes:async()=>[]};
  const host=createHost({tasks,config,changed(){}});await host.refresh(runtime);
  const old=host.pin(event);
  tasks.listLanes=async()=>{active=[];throw Error('lane refresh failed');};
  await assert.rejects(host.refresh(runtime),{code:'IM_BINDING_CHANGED'});
  await assert.rejects(host.guard(old),{code:'IM_BINDING_CHANGED'});
  assert.equal(host.snapshot().valid,false);
});
test('mixed batch preserves owner requests and ignores spoofed identity',()=>{
  const queue=[event,{...event,senderId:owner,messageId:'56'},{...event,messageId:'57'}].map(e=>({...identify({...e,isOwner:true},runtime,c),scope}));
  assert.equal(batch(queue).event.isOwner,false);assert.equal(batch(queue).event.isOwner,true);assert.equal(batch(queue).event.messageId,'57');
  assert.throws(()=>identify({...event,selfId:'99999'},runtime,c));
});
test('output schema blocks commands, targets, files, foreign stickers, secrets and oversized voice',()=>{
  for(const raw of ['{"actions":[]}','{"groupId":"12","bubbles":["a"]}','["hi"]','{"voiceText":"hi"}','{"bubbles":["[sticker:x]"]}','{"bubbles":["[CQ:at,qq=all]"]}',JSON.stringify({voice:true,bubbles:['字'.repeat(241)]})]) assert.throws(()=>parse(raw));
  assert.throws(()=>publicText('C:\\Users\\demo'));assert.deepEqual(parse('NO_REPLY').parts,[]);
});
test('unbind between bubbles or during synthesis prevents remaining sends',async()=>{
  for(const voice of [false,true]){
    let active=true;const sent=[];
    const send=createSender({config,guard:async()=>{if(!active) throw Error('revoked');},render:async()=>{active=false;return {};},
      rpc:async(_,payload)=>{sent.push(payload);active=false;return {ok:true,partsSent:1};}});
    await assert.rejects(send(scope,event,{voice,parts:voice?[{text:'语音'}]:[{text:'1'},{text:'2'}]}),/revoked/);
    assert.equal(sent.length,voice?0:1);
  }
});
test('sender distinguishes preflight and Worker-confirmed non-delivery from uncertain or partial delivery',async()=>{
  const event={selfId:'10000',senderId:'90001',messageId:'m1',roomKey:'private:90001',isOwner:true,proactive:true};
  const scope={...event,bindingId:'binding'};
  const one={parts:[{text:'测试回复'}]};
  const two={parts:[{text:'第一段'},{text:'第二段'}]};
  const notSent=Object.assign(Error('confirmed not sent'),{notSent:true});
  const context={config:()=>({})};
  let calls=0;
  const before=createSender({...context,guard:async()=>{throw Error('binding unavailable');},rpc:async()=>{calls++;}});
  await assert.rejects(before(scope,event,one),{notSent:true});
  assert.equal(calls,0);
  const worker=createSender({...context,guard:async()=>{},rpc:async()=>{throw notSent;}});
  await assert.rejects(worker(scope,event,one),{notSent:true});
  const unknown=createSender({...context,guard:async()=>{},rpc:async()=>{throw Error('dispatch timed out');}});
  await assert.rejects(unknown(scope,event,one),{notSent:false});
  const partial=createSender({...context,guard:async()=>{},rpc:async()=>{
    if(++calls===2)throw notSent;
    return {ok:true,partsSent:1};
  }});
  await assert.rejects(partial(scope,event,two),{notSent:false});
});

test('known synthesis failure falls back to reviewed text, unknown does not retry',async()=>{
  for(const unknown of [true,false]){
    const sent=[];
    const send=createSender({config,guard:async()=>{},render:async()=>{throw Object.assign(Error('fail'),{unknown});},rpc:async(_,p)=>{sent.push(p);return {ok:true,partsSent:1};}});
    const result=send(scope,event,parse('{"bubbles":["只读这句"],"voice":true}'));
    if(unknown) await assert.rejects(result);else await result;
    assert.deepEqual(sent.map(p=>p.text),unknown?[]:['只读这句']);
  }
});
test('feedback survives reload, requires approval and canonical session, verifies before delivery',async()=>{
  const items=[],log=[];
  const deps={items,save:async()=>{},verifySource:async()=>({scope,event}),publicText,
    canonical:async(id,session)=>id==='bot' && session==='main'?session:null,
    notify:async req=>{log.push(req.target);return {accepted:true,taskId:'main'};},publish:async t=>log.push([t.publicConclusion,t.status]),
    send:async(s,e)=>{log.push([s.groupId,e.messageId]);return [{messageIds:['sent']}];}};
  const tickets=createTickets(deps);const t=await tickets.propose(event,scope,'附件打不开');
  assert.equal(t.status,'pending_review');assert.equal(log.length,0);await tickets.resolve(t.id,'approve');
  const copy=structuredClone(items);const resumed=createTickets({...deps,items:copy});
  await assert.rejects(resumed.complete(t.id,'验收完毕','other'));
  await assert.rejects(resumed.complete(t.id,'/home/user/demo','main'));
  await resumed.complete(t.id,'验收完毕','main');assert.equal(copy[0].status,'review_pending');
  await resumed.resolve(t.id,'accept_review');assert.equal(copy[0].status,'delivered');
  assert.deepEqual(log,[{kind:'bot',id:'bot'},['验收完毕','verified'],[groupId,messageId]]);
  await resumed.propose(event,scope,'再次收到');assert.equal(copy.length,1);
});
test('contact backoff only clears for the paired private conversation',()=>{
  const state={},time=Date.parse('2026-12-16T03:00:00Z');
  const life=createLife({state,config,now:()=>time,save:async()=>{},trace:()=>{}});
  const e={selfId,senderId:owner,isOwner:true};const s={...scope,lane:{routeKey:'qq:dm:'+owner}};
  life.observe(e,s);const key=keyFor(e,s);state.rooms[key].unanswered=2;
  life.observe({...e,groupId},s);life.observe(e,{...s,taskId:'different'});
  assert.equal(state.rooms[key].unanswered,2);assert.equal(canContact(state.rooms[key],c.life,time+86400000),false);
  life.observe(e,s);assert.equal(state.rooms[key].unanswered,0);
  assert.equal(canContact({...state.rooms[key],unanswered:1},c.life,time+4*3600000),false);
});
test('context filters private memories, foreign events and private journals',async()=>{
  const rpc=async()=>({items:[{kind:'diary',visibility:'public',content:'日记'},{visibility:'group',sourceGroupId:'65432',content:'隔壁'},
    {visibility:'group',sourceGroupId:groupId,content:'本群事件'},{visibility:'private',content:'个人资料'}]});
  const {input,data}=await build({event,rows:[event]},c,rpc);assert.match(input.context,/本群事件/);assert.doesNotMatch(JSON.stringify(data),/隔壁|日记|个人资料/);
});
test('latency distribution keeps pipeline stages distinct',()=>{
  const m=metrics();m.add('mention',{start:1,received:3,queued:6,prepared:10,ready:15,fetched:21,end:28});
  assert.deepEqual(Object.values(m.snapshot().mention).map(s=>s.p95),[2,4,3,5,6,7]);
});

test('browser entry connects native group turn to approved bot target and verified source receipt',async()=>{
  const {startBrowserBridge}=require('./fixtures/browser-bridge.cjs');
  const sent=[],board=[],posted=[],tools=[];let onMessage,onHost,stored,notify;
  const done=new Promise(resolve=>{notify=resolve;});
  const sdk={onHostMessage:fn=>{onHost=fn;},send:async m=>tools.push(m),
    targets:{send:async req=>{assert.equal(req.target.id,'bot');return {taskId:'canonical',accepted:true};},
      resolve:async ({session})=>session==='canonical'?{kind:'bot',id:'bot'}:{kind:'task',id:session}},
    tasks:{capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async()=>{},
      reportStatus:async()=>{},listBindings:async()=>bindings,listLanes:async()=>[],
      ensureLane:async req=>({...req,sessionId:'task',isOwnerLane:false,revision:1}),
      send:async()=>({runId:'run'}),getRun:async()=>({status:'completed',taskId:'task',runId:'run',outputMessageId:'out'}),
      readMessages:async()=>({messages:[{id:'out',role:'assistant',text:'{"feedback":"附件问题"}'}]})},
    node:{request:async({method,params})=>{
      let result={};
      switch(method){
        case 'ledger/load':result={revision:0,conversationState:null};break;
        case 'job/list':result={items:[],nextCursor:null};break;
        case 'ledger/save':stored=params;if(stored.conversationState.tickets.length)notify();result={revision:params.expectedRevision+1};break;
        case 'config/load':result={configVersion:1,config:c};break;
        case 'state':result={runtime,groups:[],stickerStats:{}};break;
        case 'inbox':result=[event];break;
        case 'memory/timeline':case 'stickers/list':result={items:[]};break;
        case 'life/record_public_outcome':case 'life/update_work_state':board.push(params);break;
        case 'send':sent.push(params);result={ok:true,partsSent:1,messageIds:['sent']};break;
      }
      return {ok:true,result};
    }}};
  startBrowserBridge({crypto,TextEncoder,console,cindy:sdk,
    fetch:async(_,opt)=>{if(opt)assert.ok(!JSON.parse(opt.body).conversationState);return {ok:true,json:async()=>({})};},
    BroadcastChannel:class {addEventListener(_,fn){onMessage=fn;}postMessage(m){posted.push(m);}},
    setInterval:()=>{},setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),clearTimeout});
  await done;
  const {id}=stored.conversationState.tickets[0];
  assert.equal(sent.length,0);
  onMessage({data:{dir:'ui->brain',reqId:'approve',action:'tickets.resolve',payload:{id,action:'approve'}}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(posted.find(row=>row.reqId==='approve').ok,true);
  const close=session_id=>onHost({type:'tool-call',callId:'demo',tool:'qq_publish_outcome',args:{id,publicConclusion:'已验证可以预览',session_context:{session_id}}});
  await close('wrong');assert.equal(tools.at(-1).ok,false);assert.equal(sent.length,0);
  await close('canonical');assert.equal(tools.at(-1).ok,true);assert.equal(sent.length,0);
  assert.equal(stored.conversationState.tickets[0].status,'review_pending');
  onMessage({data:{dir:'ui->brain',reqId:'review',action:'tickets.resolve',payload:{id,action:'accept_review'}}});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(posted.find(row=>row.reqId==='review').ok,true);
  assert.equal(sent[0].replyToMessageId,messageId);
  assert.equal(sent[0].groupId,groupId);assert.equal(board.length,2);assert.equal(stored.conversationState.tickets[0].status,'delivered');
});

test('owner jokes with model feedback never dispatch without separate approval',async()=>{
  const items=[],calls=[];
  const tickets=createTickets({items,save:async()=>{},verifySource:async()=>{},publicText,
    notify:async r=>{calls.push(r);return {accepted:true,taskId:'main'};},canonical:async(_,id)=>id});
  const e=identify({...event,senderId:owner,text:'小汐，你头上有根天线'},runtime,c);
  const proposal=parse('{"feedback":"调查头上的天线"}');
  const t=await tickets.propose(e,{...scope,senderId:owner},proposal.feedback);
  assert.equal(t.requesterIsOwner,true);assert.equal(t.status,'pending_review');assert.equal(calls.length,0);
  await tickets.resolve(t.id,'approve');assert.equal(calls.length,1);assert.equal(t.status,'in_progress');
});

test('mention requires QQ platform evidence while smart can still recognize a name',()=>{
  const {transportConfig}=require('../lib/inbound.cjs');
  const settings={...c,botName:'小汐',groupPolicies:{[groupId]:{mode:'mention'}}};
  const common={...event,at:false,text:'小汐，今天忙吗'};
  assert.equal(transportConfig(settings).groupPolicies[groupId].mode,'mention');
  for(const fake of [common,{...common,at:true},{...common,formatContinuation:true},{...common,directed:true},
    {...common,replyToSelf:true,replyToId:'42',quote:{senderId:common.selfId}},
    {...common,poke:true,hasAttachment:true}])assert.equal(identify(fake,runtime,settings),null);
  assert.equal(identify({...common,at:true,qqTrigger:'at'},runtime,settings).directed,true);
  assert.equal(identify({...common,replyToSelf:true,replyToId:'42',qqTrigger:'reply'},runtime,settings).directed,true);
  assert.equal(identify(common,runtime,{...settings,groupPolicies:{[groupId]:{mode:'smart'}}}).directed,true);
});

test('native.set_lane_model persists through the versioned store before applying, next turn and restart keep it',async t=>{
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
  const {createConfigStore}=require('../lib/config-store.cjs');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'qq-model-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const open=()=>createConfigStore({dataDir:dir,defaults:c});
  const store=open();const first=store.load();
  const route={agentKind:'codex',providerId:'local',model:'test-chat',effort:'low',fastMode:false};
  let lane={...scope.lane,target:'channel',chatType:'group',sessionId:'task',revision:3};
  const writes=[];let onMessage;
  const tasks={capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async()=>{},
    reportStatus:async()=>{},listBindings:async()=>bindings,listLanes:async()=>[lane],ensureLane:async()=>lane,
    setLaneModel:async r=>{assert.equal(store.snapshot().config.groupPolicies[groupId].modelRoute.model,route.model);
      writes.push(r.route);lane={...lane,routeOverride:r.route,revision:lane.revision+1};return lane;},
    send:async()=>({runId:'run'}),getRun:async()=>({status:'completed',taskId:'task',runId:'run',outputMessageId:'reply'}),
    readMessages:async()=>({items:[{id:'reply',role:'assistant',text:'NO_REPLY'}]})};
  const sdk={tasks,onHostMessage(){},node:{request:async({method,params})=>{
    if(method==='config/patch') return {ok:true,result:store.patch(params.expectedConfigVersion,structuredClone(params.patch))};
    const results={'ledger/load':{revision:0,conversationState:null},'ledger/save':{revision:params.expectedRevision+1},'config/load':first,state:{runtime,groups:[]},inbox:[],'life/snapshot':{},'memory/timeline':{items:[]}};
    return {ok:true,result:results[method]||{}};
  }}};
  const code=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
  const posted=[];
  const sandbox=vm.createContext({crypto,TextEncoder,console,cindy:sdk,fetch:async()=>({ok:true,json:async()=>({})}),
    BroadcastChannel:class{addEventListener(_,fn){onMessage=fn;}postMessage(m){posted.push(m);}},
    document:{createElement:()=>({}),head:{appendChild:el=>{vm.runInContext(code(el.src),sandbox);el.onload();}}},
    setInterval:()=>{},setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),clearTimeout});
  vm.runInContext(code('main.js'),sandbox);await new Promise(r=>setImmediate(r));
  async function apply(reqId,version){
    onMessage({data:{dir:'ui->brain',reqId,action:'native.set_lane_model',payload:{...scope.lane,route,...(version===undefined?{}:{expectedConfigVersion:version})}}});
    await new Promise(r=>setImmediate(r));return posted.find(m=>m.reqId===reqId);
  }
  await t.test('missing, null and non-numeric versions leave the stored configuration and live lane untouched',async()=>{
    const before=structuredClone(lane);
    for(const [id,version] of [['missing',undefined],['empty',null],['string',String(first.configVersion)]]){
      const rejected=await apply(id,version);
      assert.equal(rejected.code,'CONFIG_VERSION_CONFLICT');
      assert.equal(rejected.currentVersion,first.configVersion);
      assert.deepEqual(store.snapshot().config,first.config);
      assert.equal(store.snapshot().configVersion,first.configVersion);
      assert.deepEqual(lane,before);
      assert.equal(writes.length,0);
    }
  });
  const bad=await apply('stale',0);assert.equal(bad.code,'CONFIG_VERSION_CONFLICT');assert.equal(writes.length,0);
  const ok=await apply('save',first.configVersion);assert.equal(ok.ok,true,ok.error);
  for(const persisted of [store.snapshot(),open().load()]){
    assert.equal(persisted.config.groupPolicies[groupId].modelRoute.model,route.model);
    const host=createHost({tasks,config:()=>persisted.config,changed(){}});await host.refresh(runtime);
    await host.ask(host.pin(event),event,{text:'test'},{});
  }
  assert.equal(writes.length,1);assert.equal(writes[0].model,route.model);
});

test('shared sticker catalog exposes captions across rooms without leaking memory, paths or provenance',async()=>{
  const sent=[];let library=[{id:'s123',caption:'笑出声',visibility:'group',sourceGroupId:'99887',file:'C:\\hidden.png'},{id:'../file'}];
  const rpc=async(method,p)=>{
    if(method==='stickers/list'){assert.equal(p.groupId,undefined);return {items:library};}
    if(method==='memory/timeline'){
      assert.equal(p.groupId,groupId);return {items:[{visibility:'group',sourceGroupId:'99887',content:'其他群私事'},
        {visibility:'private',kind:'diary',content:'日记秘密'}]};
    }
    if(method==='life/read_work_state'){assert.equal(p.groupId,groupId);return {summary:'本群进展'};}
    if(method==='send'){sent.push(p);return {ok:true,partsSent:1};}
  };
  const {choices,input}=await build({event,rows:[event]},c,rpc);
  assert.deepEqual(choices,[{id:'s123',caption:'笑出声'}]);assert.match(input.context,/本群进展/);
  assert.doesNotMatch(input.context,/99887|其他群私事|日记秘密|hidden.png/);
  const reply=parse('{"bubbles":["[sticker:s123]"]}',choices);
  const send=createSender({config,guard:async()=>{},rpc});await send(scope,event,reply);
  assert.equal(sent[0].stickerId,'s123');assert.equal(sent[0].groupId,groupId);
  library=[];await assert.rejects(send(scope,event,reply),/不可用/);
  await assert.rejects(send(scope,event,{parts:[{stickerId:'../file'}]}),/无效/);assert.equal(sent.length,1);
});

test('reportStatus publishes changed sanitized causes even when status remains error',async()=>{
  const reports=[];
  const tasks={capabilities:async()=>({companionImLanes:true,messageRelay:true}),setPairingCandidates:async()=>{},
    listBindings:async()=>bindings,listLanes:async()=>[],reportStatus:async r=>reports.push(r)};
  const host=createHost({tasks,config,changed(){}});
  await host.refresh({lastError:'ECONNREFUSED 127.0.0.1:3001'});
  await host.refresh({lastError:'401 Unauthorized: token=hidden'});
  await host.refresh({lastError:'401 Unauthorized: token=hidden'});
  await host.refresh({connected:true,loggedIn:false});
  await host.refresh({lastError:'握手超时\nToken=hidden，C:\\private\\data。'});
  assert.equal(reports.length,4);assert.match(reports[0].detail,/未检测到本机 LLBot 服务/);
  assert.match(reports[1].detail,/Token 未通过验证/);assert.match(reports[2].detail,/QQ 尚未登录/);
  assert.match(reports[3].detail,/握手超时/);assert.doesNotMatch(reports[3].detail,/hidden|private|\n/);
  assert.equal(host.snapshot().bindings[0].detail,reports[3].detail);
});

test('browser RPC configures OneBot without echoing secrets, routes sticker edits and persists selected data directory',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
  const posted=[],calls=[];let onMessage,stored={dataDir:'D:/initial'},rt={...runtime,tokenConfigured:true,statusMessage:'QQ 已登录',dataDir:'D:/initial'};
  const sdk={onHostMessage(){},tasks:{capabilities:async()=>({companionImLanes:true,messageRelay:true}),
    setPairingCandidates:async()=>{},listBindings:async()=>[]},node:{request:async({method,params})=>{
    calls.push([method,params]);
    const result=({'ledger/load':{revision:0,conversationState:null},'ledger/save':{revision:params.expectedRevision+1},'config/load':{configVersion:1,config:{...c,autoConnect:true,dataDir:params.dataDir}},
      'config/patch':{configVersion:2,config:{...c,autoConnect:true,dataDir:params.dataDir}},state:{runtime:rt,groups:[]},
      inbox:[],'memory/timeline':{items:[]},'onebot/set_token':{configured:true,token:params.token},
      'onebot/token_status':{configured:true,source:'dedicated',length:8},'stickers/update':{item:params}})[method]||{};
    return {ok:true,result};
  }}};
  const read=name=>fs.readFileSync(path.join(__dirname,'..',name),'utf8');
  const sandbox=vm.createContext({crypto,TextEncoder,console,cindy:sdk,
    fetch:async(_,opts)=>{if(opts) stored=JSON.parse(opts.body);return {ok:true,json:async()=>stored};},
    BroadcastChannel:class{addEventListener(_,fn){onMessage=fn;}postMessage(m){posted.push(m);}},
    document:{createElement:()=>({}),head:{appendChild:el=>{vm.runInContext(read(el.src),sandbox);el.onload();}}},
    setInterval:()=>{},setTimeout:(fn,ms)=>setTimeout(fn,ms).unref(),clearTimeout});
  vm.runInContext(read('main.js'),sandbox);await new Promise(r=>setImmediate(r));
  async function invoke(action,payload={}){
    const reqId=String(posted.length);onMessage({data:{dir:'ui->brain',reqId,action,payload}});
    await new Promise(r=>setImmediate(r));const reply=posted.find(m=>m.reqId===reqId);assert.equal(reply.ok,true,reply.error);return reply.data;
  }
  const snapshot=await invoke('get_state');assert.equal(snapshot.runtime.dataDir,'D:/initial');assert.equal(snapshot.runtime.tokenConfigured,true);
  assert.match(snapshot.runtime.blockReason,/尚未在 Cindy 绑定伙伴/);
  rt={...rt,loggedIn:false,lastError:'403 Forbidden token=hidden'};
  assert.match((await invoke('get_state')).runtime.blockReason,/Token 未通过验证/);
  assert.equal((await invoke('onebot.set_token',{token:'secret42'})).configured,true);
  assert.equal((await invoke('onebot.token_status')).source,'dedicated');
  assert.equal(calls.find(([m])=>m==='onebot/set_token')[1].token,'secret42');
  assert.equal(calls.filter(([m,p])=>m==='runtime' && p.op==='reconnect').length,1);
  assert.equal((await invoke('stickers.update',{id:'abc',caption:'大笑'})).item.caption,'大笑');
  await invoke('stickers.retag',{id:'abc'});await invoke('stickers.upload',{base64:'YWJj'});
  for(const op of ['stickers/retag','stickers/upload']) assert.ok(calls.some(([m])=>m===op));
  await invoke('patch_config',{expectedConfigVersion:1,patch:{dataDir:'D:/chosen'}});
  assert.equal(calls.find(([m])=>m==='config/load')[1].dataDir,'D:/initial');
  assert.equal(calls.find(([m])=>m==='config/patch')[1].dataDir,'D:/chosen');
  assert.equal(calls.filter(([m])=>m==='config').at(-1)[1].dataDir,'D:/chosen');
  assert.equal(stored.dataDir,'D:/chosen');assert.doesNotMatch(JSON.stringify([posted,stored]),/secret42|hidden/);
});
