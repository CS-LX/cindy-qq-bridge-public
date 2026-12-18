(() => {
'use strict';

function fail(code){
  const message={REMOTE_ROUTE_UNSUPPORTED:'当前 Cindy 不支持跨设备模型，请选择本机模型',ROUTE_UNAVAILABLE:'Cindy 无法在此会话使用所选模型，请检查设备、引擎和模型可用性'}[code];
  throw Object.assign(Error(message?code+' · '+message:code),{code});
}
async function routeCall(fn){
  try{const result=await fn();if(result?.code==='ROUTE_UNAVAILABLE') fail(result.code);return result;}
  catch(err){if(err.code==='ROUTE_UNAVAILABLE') fail(err.code);throw err;}
}
function localRoute(route,remoteRoutes=false){
  if(!route || route==='plugin-default') return null;
  if(route.agentDeviceId&&remoteRoutes!==true) fail('REMOTE_ROUTE_UNSUPPORTED');
  const agentKind=route.agentKind||route.agent;
  const valid=v=>typeof v==='string'&&v.trim().length>0;
  if(!valid(route.modelGroup)&&!(valid(route.model)&&valid(agentKind)&&valid(route.providerId))) fail('INVALID_MODEL_ROUTE');
  return {...route,...(agentKind?{agentKind}:{})};
}
function validateRoutes(c,remoteRoutes=false,imRemoteRoutes=false){
  const groupRoutes=[c.defaultModelRoute,c.groupModelRoute,c.chatModelRoute,c.nativeModelRoute,c.groupPolicyDefaults?.modelRoute,...Object.values(c.groupPolicies||{}).flatMap(g=>[g?.modelRoute,g?.nativeModelRoute,g?.requestedModel])];
  if(!imRemoteRoutes&&groupRoutes.some(r=>r?.agentDeviceId))fail(remoteRoutes?'ROUTE_UNAVAILABLE':'REMOTE_ROUTE_UNSUPPORTED');
  for(const r of [c.defaultModelRoute,c.lifeModelRoute,c.socialModelRoute,c.stickerVisionModelRoute,c.exploreModelRoute,c.reviewModelRoute,c.transcriptionModel,...Object.values(c.groupPolicies||{}).map(g=>g?.modelRoute)]) if(r?.agentDeviceId&&remoteRoutes!==true) fail('REMOTE_ROUTE_UNSUPPORTED');
}
function routeFor(c,purpose,remoteRoutes=false){
  const field={judge:'socialModelRoute',life:'lifeModelRoute',explore:'exploreModelRoute',review:'reviewModelRoute',vision:'stickerVisionModelRoute'}[purpose];
  return localRoute(c[field]??(['explore','review'].includes(purpose)?c.lifeModelRoute:null),remoteRoutes);
}
function observation({purpose,scope,traceId,requested,started,runId,receipt,status='ok',timing={},now=Date.now()}){
  const value=receipt?.actualRoute??receipt?.actualModel??receipt?.usage?.actualModel??receipt;
  const safe=x=>typeof x==='string'&&x.length<=160&&!/[\s\\]/u.test(x)?x:null;
  const actual={providerId:safe(value?.providerId??receipt?.providerId),model:safe(typeof value==='string'?value:value?.model)};
  if(safe(value?.agentKind)) actual.agentKind=value.agentKind;
  const verification=!actual.providerId||!actual.model||!requested||requested==='plugin-default'?'unverified':
    (typeof requested==='string'?actual.model===requested:actual.model===requested.model&&actual.providerId===requested.providerId&&(!requested.agentKind||!actual.agentKind||actual.agentKind===requested.agentKind))?'matched':'mismatch';
  const {start,received,queued,prepared,running,ready,fetched,end}=timing;
  const diff=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&b>=a?b-a:null;
  return {id:crypto.randomUUID(),scope,traceId,purpose,at:started,requested:requested??null,actual,verification,runId,
    fallbackReason:status==='unsupported'?'ONESHOT_ROUTE_UNSUPPORTED':cleanDetail(receipt?.fallbackReason)||(verification==='mismatch'?'ROUTE_MISMATCH':null),
    latencyMs:Math.max(0,now-started),status,source:receipt?(runId?'run':'response'):'none',
    stages:{inbound:diff(start,received),preprocess:diff(queued,prepared),queue:diff(received,queued),
      inference:diff(running,ready),fetch:diff(ready,fetched),deliver:diff(fetched,end)}};
}
function selectBinding(rows,id){
  const matches=rows.filter(b=>!id || b.botId===id);
  if(matches.length!==1) fail(matches.length?'IM_BINDING_AMBIGUOUS':'IM_BINDING_REQUIRED');
  return matches[0];
}
function cleanDetail(value){
  if(typeof value!=='string') return '';
  return value.replace(/[\p{Cc}\p{Cf}]+/gu,' ')
    .replace(/(?:[a-z]+:\/\/|[a-z]:[\\/]|[\\/]|~[\\/])[^，。；]*/giu,'')
    .replace(/(?:authorization|bearer|(?:access[_-]?)?token|password|api[_-]?key|密钥|口令|令牌|密码)\s*(?:[:=：]|\s+[a-z0-9_-])[^，。；]*/giu,'')
    .replace(/<[^>]*>|[<>]|[\w-]{24,}/gu,'').replace(/\s+/g,' ').trim().slice(0,140);
}
function connection(runtime){
  const raw=runtime.lastError||runtime.statusMessage||'';
  const local=(!runtime.carrier||runtime.carrier==='llbot') && (!runtime.wsUrl||/^wss?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?:[:/]|$)/i.test(runtime.wsUrl));
  const status=runtime.lastError?'error':runtime.loggedIn && runtime.connected?'connected':runtime.connected?'connecting':'offline';
  let detail=cleanDetail(raw);
  if(/\b(?:401|403|unauthori[sz]ed|forbidden)\b|(?:token|鉴权|认证|令牌).{0,12}(?:拒绝|失败|不匹配|未通过|无效|错误)|invalid token/iu.test(raw)) detail='OneBot Token 未通过验证，请核对两端配置。';
  else if(!runtime.connected && local && /ECONNREFUSED|连接被拒绝|拒绝连接|未检测到.*LLBot|无法连接本机|服务未启动/iu.test(raw)) detail='未检测到本机 LLBot 服务，请检查服务和端口。';
  else if(!runtime.lastError && runtime.connected && !runtime.loggedIn) detail='QQ 尚未登录，请在 QQ 客户端完成登录。';
  else if(!detail) detail=status==='connected'?'QQ 已登录。':'OneBot 未连接，请检查服务和连接设置。';
  return {status,detail};
}
// Cindy may already have decoded assistant JSON in its history reader.
// Preserve the whole object for outbound validation, never extract nested commands.
function assistantText(row,group){
  const body=row.text??row.content;
  if(typeof body==='string') return body;
  if(Array.isArray(body)){
    const texts=body.filter(p=>p?.type==='text'&&typeof p.text==='string');
    if(texts.length) return texts.map(p=>p.text).join('\n');
  }else if(body&&typeof body==='object'&&(group||Object.hasOwn(body,'forwardMessages'))){
    return JSON.stringify(body);
  }
  fail('IM_OUTPUT_INVALID');
}
const recoverableRead=error=>['NOT_FOUND','TASK_NOT_FOUND','LANE_NOT_FOUND','IM_OUTPUT_UNAVAILABLE','TIMEOUT','TASK_RECOVERING',
  'PROGRESS_UNAVAILABLE','UNSUPPORTED_OPERATION','RESPONSE_TOO_LARGE','PAYLOAD_TOO_LARGE'].includes(error?.code);
async function boundedRead(read,ms){
  if(ms<=0)return;
  let timer;
  try{return await Promise.race([read(),new Promise(resolve=>{timer=setTimeout(resolve,ms);})]);}
  catch(error){if(!recoverableRead(error))throw error;}
  finally{clearTimeout(timer);}
}
function createHost({tasks,config,changed,now=Date.now}){
  let epoch=0,bindings=[],lanes=[],valid=false,supported=false,pending,reported='';
  let remoteRoutes=false,imRemoteRoutes=false;
  async function capabilities(token=epoch){
    const caps=await tasks.capabilities?.({})||{};
    if(token===epoch){remoteRoutes=caps.remoteRoutes===true;imRemoteRoutes=remoteRoutes&&caps.imRemoteRoutes===true;}
    return caps;
  }
  const normalize=route=>localRoute(route,remoteRoutes);
  const waiters=new Set();
  function wake(){for(const resume of [...waiters]) resume();}
  function invalidate(){epoch++;bindings=[];lanes=[];valid=false;pending=null;wake();changed();}
  function check(token){if(!valid || token!==epoch) fail('IM_BINDING_CHANGED');}
  function binding(groupId){
    check(epoch);const c=config();return selectBinding(bindings,c.groupPolicies[groupId]?.targetCompanionId||c.targetCompanionId);
  }
  function pin(event){
    const b=binding(event.groupId);
    return {epoch,bindingId:b.id,botId:b.botId,selfId:event.selfId,groupId:event.groupId,expires:now()+300000};
  }
  const signature=rows=>JSON.stringify(rows.map(b=>[b.id,b.botId,b.ownerPaired,b.allowGroupPluginTools===true]).sort());
  async function checkedBindings(token,expected){
    try{
      const active=await tasks.listBindings(),current=signature(active);
      if(token!==epoch || expected!==null && current!==expected) fail('IM_BINDING_CHANGED');
      return active;
    }catch(error){
      if(token===epoch) invalidate();
      throw error;
    }
  }
  async function load(runtime,token){
    try{
      const caps=await capabilities(token);
      if(token!==epoch) fail('IM_BINDING_CHANGED');
      supported=caps.companionImLanes===true && caps.messageRelay===true;
      if(!supported) fail('IM_UNAVAILABLE');
    }catch(error){
      if(token===epoch) invalidate();
      throw error;
    }
    const active=await checkedBindings(token,valid?signature(bindings):null);
    const {status,detail}=connection(runtime);
    let result;
    try{
      const candidates=config().ownerUins.slice(0,10).map(id=>({label:'QQ '+id,senderId:String(id),routeKey:'qq:dm:'+id}));
      if(reported!==JSON.stringify(candidates)){
        await tasks.setPairingCandidates({candidates});
        if(token!==epoch) fail('IM_BINDING_CHANGED');
        reported=JSON.stringify(candidates);
      }
      result=await Promise.all(active.map(async b=>{
        if(!bindings.some(x=>x.id===b.id && x.status===status && x.detail===detail)) await tasks.reportStatus({botId:b.botId,status,detail});
        return tasks.listLanes({botId:b.botId});
      }));
    }catch(error){
      if(token===epoch){
        if(/\b(?:IM_BINDING_REQUIRED|IM_BINDING_CHANGED|IM_PLUGIN_UNAVAILABLE|OWNER_CHANGED|BOT_UNAVAILABLE|PERMISSION_DENIED)\b/u.test([error.code,error.message].join(' ')))invalidate();
        else await checkedBindings(token,signature(active));
      }
      throw error;
    }
    if(token!==epoch) fail('IM_BINDING_CHANGED');
    bindings=active.map(b=>({...b,status,detail})); lanes=result.flat();valid=true;
  }
  function refresh(runtime){
    if(pending) return pending;
    const token=epoch;
    pending=load(runtime,token).finally(()=>{if(epoch===token) pending=null;});
    return pending;
  }
  async function readRun(s){
    const data=await tasks.getRun({runId:s.runId,lane:s.lane});
    const run=data.run||data;
    if(run.runId!==s.runId || run.taskId!==s.taskId) fail('IM_RUN_CHANGED');
    return run;
  }
  async function guard(s){
    check(s.epoch);
    const selected=binding(s.groupId);
    if(now()>s.expires || selected.id!==s.bindingId || selected.botId!==s.botId) fail('IM_SCOPE_EXPIRED');
    await checkedBindings(s.epoch,signature(bindings));
    check(s.epoch);
    if(s.runId) await readRun(s);
    check(s.epoch);
  }
  function remember(lane){
    const row={...lane,lastActiveAt:now()};
    lanes=[row,...lanes.filter(l=>l.botId!==row.botId || l.routeKey!==row.routeKey)];changed();return row;
  }
  async function manage(op,{botId,routeKey,route}){
    const token=epoch;check(token);
    const old=lanes.find(l=>l.botId===botId && l.routeKey===routeKey);
    if(old?.target!=='channel') fail('LANE_NOT_FOUND');
    if(op==='setLaneModel'&&route?.agentDeviceId&&!imRemoteRoutes)fail('ROUTE_UNAVAILABLE');
    let source=old;
    if(op==='resetLane'&&old.routeOverride?.agentDeviceId&&!imRemoteRoutes){
      source=await manage('setLaneModel',{botId,routeKey,route:'plugin-default'});
      check(token);if(source.routeOverride?.agentDeviceId)fail('ROUTE_UNAVAILABLE');
    }
    const apply=lane=>routeCall(()=>tasks[op]({botId,routeKey,expectedRevision:lane.revision,
      ...(op==='setLaneModel'?{route:normalize(route)||'plugin-default'}:{})}));
    let updated;
    try{updated=await apply(source);}catch(err){
      if(op!=='setLaneModel'||err.code!=='REVISION_CONFLICT') throw err;
      check(token);
      const current=(await tasks.listLanes({botId})).find(row=>row.botId===botId&&row.routeKey===routeKey);
      check(token);
      if(current?.target!=='channel'||current.sessionId!==old.sessionId) fail('IM_SESSION_CHANGED');
      updated=await apply(current);
    }
    check(token);return remember(updated);
  }
  function groupRoute(groupId){
    const c=config();
    const route=c.groupPolicies[groupId]?.modelRoute;
    if(!imRemoteRoutes&&(route??c.defaultModelRoute)?.agentDeviceId)return null;
    if(route&&typeof route==='object'&&!route.model&&!route.modelGroup&&c.defaultModelRoute&&typeof c.defaultModelRoute==='object'){
      return normalize({...c.defaultModelRoute,...route});
    }
    return normalize(route??c.defaultModelRoute);
  }
  async function syncGroupModel(groupId,botId){
    const routeKey='qq:group:'+groupId;
    const lane=lanes.find(l=>l.botId===botId && l.routeKey===routeKey);
    if(!lane || lane.target!=='channel' || binding(groupId).botId!==botId) fail('LANE_NOT_FOUND');
    const route=groupRoute(groupId);
    if(!imRemoteRoutes&&lane.routeOverride?.agentDeviceId)return manage('setLaneModel',{botId,routeKey,route});
    if(JSON.stringify(normalize(lane.routeOverride))===JSON.stringify(route)) return lane;
    return manage('setLaneModel',{botId,routeKey,route});
  }
  async function ensure(s,e){
    const {botId,groupId}=s,group=!!groupId;
    const routeKey=group?'qq:group:'+groupId:'qq:dm:'+e.senderId;
    const route=group?groupRoute(groupId):null;
    const target=!group && e.isOwner?'canonical':'channel';
    const title=String(e.groupName||e.senderName||routeKey).replace(/[\p{Cc}\u2028\u2029]/gu,' ').trim().slice(0,90)||routeKey;
    const lane=await routeCall(()=>tasks.ensureLane({botId,routeKey,senderId:e.senderId,title,target,chatType:group?'group':'direct',...(route?{routeOverride:{route}}:{})}));
    check(s.epoch);
    if(lane.botId!==botId || lane.routeKey!==routeKey || lane.target!==target || !!lane.isOwnerLane!==(target==='canonical')) fail('IM_OWNER_CHAT_REQUIRED');
    remember(lane);
    return group?syncGroupModel(groupId,botId):lane;
  }
  async function output(s,id,run,search,deadline,history=false){
    for(let i=0;i<(history?64:16)&&search.pages<128&&now()<deadline;i++){
      const page=await boundedRead(()=>tasks.readMessages({taskId:s.taskId,lane:s.lane,...(history?{}:{progressForRun:s.runId}),limit:search.limit??100,...(search.after?{after:search.after}:{})}),Math.min(2500,deadline-now()));
      check(s.epoch);
      if(!page){search.limit=search.limit===8?8:search.limit===24?8:24;return;}
      search.pages++;
      if(page.taskId!==undefined&&page.taskId!==s.taskId||page.runId!==undefined&&page.runId!==s.runId)fail('IM_OUTPUT_INVALID');
      const matches=(page.messages?.length?page.messages:page.items||[]).filter(m=>m.id===id||m.messageId===id);
      if(matches.length>1||matches.some(row=>row.id!==undefined&&row.id!==id||row.messageId!==undefined&&row.messageId!==id))fail('IM_OUTPUT_INVALID');
      const row=matches[0];
      if(history && row && (row.role!=='assistant' || !Number.isFinite(row.createdAt) || !Number.isFinite(run.acceptedAt) || row.createdAt<run.acceptedAt || row.createdAt>now()+5000)) fail('IM_OUTPUT_INVALID');
      if(row&&(row.role!=='assistant'||row.runId!==undefined&&row.runId!==s.runId||row.taskId!==undefined&&row.taskId!==s.taskId||
        row.sessionId!==undefined&&row.sessionId!==s.taskId))fail('IM_OUTPUT_INVALID');
      if(row) return assistantText(row,!!s.groupId);
      if(typeof page.nextCursor!=='string'||!page.nextCursor||search.cursors.has(page.nextCursor)){
        search.after=undefined;search.cursors.clear();return;
      }
      search.after=page.nextCursor;search.cursors.add(search.after);
    }
  }
  async function wait(s,timing){
    let misses=0,completedDeadline;
    const progress={pages:0,cursors:new Set()},history={pages:0,cursors:new Set()};
    for(let n=0;now()<s.expires;n++){
      check(s.epoch);
      const run=await boundedRead(()=>readRun(s),Math.min(4000,(completedDeadline??s.expires)-now()));check(s.epoch);
      if(run?.status==='running' && !timing.running) timing.running=now();
      if(run?.status==='completed'){
        timing.receipt=run;
        timing.ready??=now();
        completedDeadline??=Math.min(s.expires,now()+(s.longReply?45000:20000));
        const id=run.outputMessageId;
        if(id){
          if(s.outputId&&s.outputId!==id)fail('IM_RUN_CHANGED');
          s.outputId=id;
          const result=await output(s,id,run,progress,Math.min(completedDeadline,now()+3500));
          if(result!=null)return result;
          if(misses%2===1&&s.groupId&&s.lane.routeKey==='qq:group:'+s.groupId&&Number.isFinite(run.acceptedAt)){
            await guard(s);
            const recovered=await output(s,id,run,history,Math.min(completedDeadline,now()+3500),true);
            const latest=await boundedRead(()=>readRun(s),Math.min(2500,completedDeadline-now()));check(s.epoch);
            if(latest&&(latest.outputMessageId!==id||latest.status!=='completed'))fail('IM_RUN_CHANGED');
            if(latest&&recovered!=null){timing.recovered=true;return recovered;}
          }
        }
        misses++;
      }else if(run&&!['queued','running','pending','accepted','reconciling'].includes(run.status)){
        timing.receipt=run;
        const code={failed:'IM_RUN_FAILED',cancelled:'IM_RUN_CANCELLED',expired:'IM_RUN_EXPIRED',rejected:'IM_RUN_REJECTED'}[run.status]??'IM_RUN_UNKNOWN';
        // A terminal status alone does not prove that execution never started.
        fail(code);
      }
      if(completedDeadline!==undefined&&(now()>=completedDeadline||misses>=(s.longReply?18:8)))fail(s.outputId?'IM_OUTPUT_UNAVAILABLE':'IM_OUTPUT_MISSING');
      await new Promise(resolve=>{
        const resume=()=>{clearTimeout(timer);waiters.delete(resume);resolve();};
        const timer=setTimeout(resume,Math.min(5000,600*2**Math.floor(n/20)));
        waiters.add(resume);
      });
    }
    fail('IM_RUN_EXPIRED');
  }
  async function ask(s,e,input,timing,onLane){
    await guard(s);
    let lane=await ensure(s,e);
    timing.requested=e.groupId?groupRoute(e.groupId):null;
    s.lane={botId:s.botId,routeKey:lane.routeKey};s.taskId=lane.sessionId;
    onLane?.();
    const request={...input,taskId:s.taskId,lane:s.lane,requestKey:crypto.randomUUID(),
      relay:{platform:'qq',chatType:lane.chatType,...(e.groupId?{chatName:lane.title}:{}),
      sender:{id:e.senderId,name:String(e.senderName||e.senderId).slice(0,64),isOwner:lane.target==='canonical'}}};
    for(let n=0;n<2;n++){
      check(s.epoch);
      try{
        const accepted=await tasks.send({...request,expectedRevision:lane.revision});
        s.runId=(accepted.run||accepted).runId;break;
      }catch(err){
        if(n || err.code!=='REVISION_CONFLICT') throw err;
        await guard(s);lane=await ensure(s,e);
        if(lane.sessionId!==s.taskId) fail('IM_SESSION_CHANGED');
      }
    }
    if(!s.runId) fail('IM_RUN_MISSING');
    return wait(s,timing);
  }
  async function recoverOutput(pin,proof){
    const routeKey=pin.groupId?'qq:group:'+pin.groupId:'qq:dm:'+proof.senderId;
    if(proof.routeKey!==routeKey||!lanes.some(l=>l.botId===pin.botId&&l.routeKey===routeKey&&l.sessionId===proof.taskId&&!l.archived))fail('IM_SESSION_CHANGED');
    const s={...pin,taskId:proof.taskId,runId:proof.runId,outputId:proof.outputId,lane:{routeKey,botId:pin.botId}};
    await guard(s);
    const run=await boundedRead(()=>readRun(s),2500);
    if(run?.status!=='completed'||run.outputMessageId!==s.outputId)fail('IM_RUN_CHANGED');
    let text=await output(s,s.outputId,run,{pages:0,limit:24,cursors:new Set()},now()+3000);
    if(text==null&&s.groupId&&Number.isFinite(run.acceptedAt)){
      text=await output(s,s.outputId,run,{pages:0,limit:24,cursors:new Set()},now()+6500,true);
    }
    await guard(s);
    const final=await boundedRead(()=>readRun(s),2500);
    check(s.epoch);
    if(final?.status!=='completed'||final.outputMessageId!==s.outputId)fail('IM_RUN_CHANGED');
    return text;
  }
  return {capabilities,normalize,refresh,invalidate,wake,guard,binding,pin,ask,recoverOutput,manage,syncGroupModel,readRun,snapshot:()=>({bindings,lanes,supported,valid,epoch,remoteRoutes,imRemoteRoutes})};
}
const api={routeCall,connection,cleanDetail,createHost,selectBinding,localRoute,validateRoutes,routeFor,observation};
if (typeof module !== 'undefined') module.exports = api;
else (globalThis.qqBridge ||= {})['host-im'] = api;
})();
