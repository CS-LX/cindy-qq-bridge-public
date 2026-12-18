(() => {
'use strict';
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(v);
function check(ok,code='PERMISSION_DENIED'){if(!ok)throw Object.assign(Error(code),{code});}
const project=({id,revision,kind,status,progress,hostTaskId,artifactIds,errorCode})=>({id,revision,kind,status,progress,hostTaskId,artifactIds,errorCode});
const receiptView=({id,state,messageIds})=>({id,state,messageIds});
// Keep raw decoder errors, paths and authorization references out of the workbench.
const mediaReasons=new Set([
  'analysis_failed','authorization_changed','cancelled','deadline_exceeded','worker_stopped',
  'coverage_limit','page_limit','evidence_incomplete','tool_timeout','tool_output_limit',
  'video_probe_invalid','video_frames_unreadable','video_adapter_failed','ocr_adapter_failed',
  'ocr_engine_unavailable','pdf_renderer_unavailable','ffprobe_failed','ffprobe_unavailable',
  'ffmpeg_failed','ffmpeg_unavailable','pdftotext_failed','pdftotext_unavailable',
  'pdftoppm_failed','pdftoppm_unavailable','tesseract_failed','tesseract_unavailable'
]);
const media=()=>typeof module!=='undefined'?require('./companion-creative.cjs'):globalThis.qqBridge['companion-creative'];
function ticketRef(t){
  const scope={selfId:t.selfId,bindingId:t.bindingId,botId:t.botId,roomKey:'group:'+t.groupId};
  return {scope,origin:{...scope,eventId:t.id,senderId:t.requesterId,messageId:t.sourceMessageId,at:t.createdAt,
    routeKey:t.proof.lane.routeKey,sessionId:t.proof.taskId,runId:t.proof.runId},approved:true,expires:t.createdAt+86400000,ticketId:t.id,brief:t.detail,sources:t.sources};
}
const originKey=ref=>'origin:'+JSON.stringify([ref.scope,ref.origin.eventId]);
function matchTicket(row,ref){
  check(row?.ticketId===ref.ticketId&&['scope','origin'].every(key=>
    Object.entries(ref[key]).every(([field,value])=>row[key]?.[field]===value)),'TICKET_JOB_CONFLICT');
}
function createJobs({rpc,adapter,provider,authorize,guard,save,state,beforeSubmit,now=Date.now}){
  const backend=job=>media().creative(job.kind)?provider:adapter;
  const valid=async(job,ref)=>{
    await guard(ref);check(job.deadline>now(),'DEADLINE_EXPIRED');
    const {job:current}=await rpc('job/get',{scope:job.scope,id:job.id});
    check(current?.revision===job.revision&&current.status===job.status,'REVISION_CONFLICT');
  };
  const index=state.jobs??={};
  // The ticket lock is held for the whole operation. Include older jobs and a
  // crash between job/put and ledger/save, even when the ledger has no link.
  async function linkedJob(t,ref){
    const key=originKey(ref),page=await rpc('job/list',{scope:ref.scope,ticketId:t.id,limit:2});
    check(Array.isArray(page?.items)&&page.items.length<=1&&page.nextCursor===null,'TICKET_JOB_CONFLICT');
    const [job]=page.items;
    if(page.items.length)check(id(job?.id),'TICKET_JOB_CONFLICT');
    for(const link of [t.jobId,index[key]])if(link!==undefined)check(id(link)&&link===job?.id,'TICKET_JOB_CONFLICT');
    for(const [name,row] of Object.entries(index)){
      if(name.startsWith('id:')&&(row?.ticketId===t.id||row?.origin?.eventId===t.id)){
        check(job&&name==='id:'+job.id,'TICKET_JOB_CONFLICT');
      }
    }
    if(!job)return;
    matchTicket(job,ref);
    const name='id:'+job.id;
    if(index[name]!==undefined){
      matchTicket(index[name],ref);
      check(index[name].brief===ref.brief,'TICKET_JOB_CONFLICT');
    }
    if(!t.jobId||!index[key]||!index[name]){
      t.jobId=index[key]=job.id;index[name]??=ref;
      await save();
    }
    return job;
  }
  async function verifyTicket(t){
    const ref=ticketRef(t),job=await linkedJob(t,ref);
    if(!job)return;
    check(job.kind==='work'&&job.backend==='harness'&&job.status==='verified'&&job.deadline>now()&&ref.expires>now()&&
      id(job.hostTaskId)&&id(job.hostRunId)&&job.evidenceRefs.length===1&&id(job.evidenceRefs[0]),'TICKET_JOB_NOT_VERIFIED');
    const result=await adapter.inspect(job.hostTaskId,job.hostRunId);
    check(result.hostTaskId===job.hostTaskId&&result.hostRunId===job.hostRunId&&result.status==='completed'&&
      result.verified===true&&result.evidenceRefs?.length===1&&result.evidenceRefs[0]===job.evidenceRefs[0],'INVALID_HOST_RECEIPT');
    const latest=await linkedJob(t,ref);
    check(latest?.revision===job.revision&&latest.status==='verified'&&latest.deadline>now()&&
      latest.hostTaskId===job.hostTaskId&&latest.hostRunId===job.hostRunId&&
      latest.evidenceRefs.length===1&&latest.evidenceRefs[0]===job.evidenceRefs[0],'REVISION_CONFLICT');
  }
  const read=async jobId=>{
    const ref=index['id:'+jobId];check(ref&&id(jobId));await guard(ref);
    const {job}=await rpc('job/get',{scope:ref.scope,id:jobId});check(job&&job.id===jobId);
    if(ref.ticketId||job.ticketId)matchTicket(job,ref);
    return {job,ref};
  };
  const put=async(job,patch)=>{
    const input={scope:job.scope,requestId:crypto.randomUUID(),expectedRevision:job.revision,job:{...job,...patch,updatedAt:now()}};
    return (await rpc('job/put',input)).job;
  };
  async function start(args,ticket){
    check(!!args.originRef!==!!args.ticketId&&media().opaque(args.originRef||args.ticketId));
    media().validate(args);
    const kind=args.kind??'work',deep=media().analysis(kind);
    const ref={...await authorize(args)};check(ref?.approved===true&&!ref.quoted&&ref.expires>now());
    await guard(ref);
    const {origin,scope}=ref,group=scope.roomKey.startsWith('group:');
    check(group?args.ticketId&&ref.ticketId===args.ticketId:ref.owner===true&&ref.originRef===args.originRef);
    check(!args.brief||args.brief===ref.brief);
    const key=originKey(ref);
    if(group){
      check(ticket?.id===ref.ticketId&&ticket.status==='in_progress');
      const linked=await linkedJob(ticket,ref);
      if(linked)return linked;
    }
    if(index[key])return (await read(index[key])).job;
    const creation=await media().prepare(args,ref,provider);
    if(index[key])return (await read(index[key])).job;
    if(!creation)check(typeof adapter?.submit==='function','CAPABILITY_UNAVAILABLE');
    if(deep)check(ref.inputArtifactId===args.inputArtifactId&&ref.kind===kind,'INVALID_REFERENCE');
    if(creation)ref.creation=creation.descriptor;
    delete ref.voiceGrantRef;delete ref.grantRef;delete ref.creative;
    const route=creation?.descriptor.backend||(ref.backend==='orca'?'orca':'harness');
    const jobId=crypto.randomUUID();
    let job={id:jobId,revision:0,scope,origin,requestId:args.requestId,...(group?{ticketId:args.ticketId}:{}),kind,backend:route,hostTaskId:null,hostRunId:null,
      progress:null,evidenceRefs:[],artifactIds:[],deadline:Math.min(ref.expires,now()+86400000)};
    index[key]=jobId;index['id:'+jobId]=ref;
    try{job=await put(job,{status:group?'pending_review':'approved'});}
    catch(err){delete index[key];delete index['id:'+jobId];throw err;}
    if(group)ticket.jobId=jobId;
    await save();
    if(group)job=await put(job,{status:'approved'});
    await guard(ref);
    if(beforeSubmit){
      try{await beforeSubmit(ref,job,ticket);}
      catch{return put(job,{status:'failed',errorCode:'PROGRESS_UNCONFIRMED'});}
    }
    // Reserve before crossing the process boundary. Never resubmit an ambiguous request.
    job=await put(job,{status:'unknown',errorCode:'SUBMIT_PENDING'});
    let result;
    await valid(job,ref);
    try{result=creation?await creation.submit(job):await adapter.submit({...job,brief:ref.brief,...(deep?{inputArtifactId:args.inputArtifactId}:{})},ref);}
    catch(err){return err.notSent?put(job,{status:'failed',errorCode:'SUBMIT_FAILED'}):job;}
    if(result?.accepted===false)return put(job,{status:'failed',errorCode:'SUBMIT_FAILED'});
    if(!result?.accepted||!id(result.hostTaskId)||[jobId,args.ticketId].includes(result.hostTaskId))return job;
    const submitted=await put(job,{status:'submitted',hostTaskId:result.hostTaskId,hostRunId:result.hostRunId||null,errorCode:undefined});
    await guard(ref);
    if(deep){
      try{
        await register(submitted,ref,args.inputArtifactId);
        await valid(submitted,ref);
        const ack=await rpc('media/analyze',{scope,jobId,kind,inputArtifactId:args.inputArtifactId,requestId:args.requestId,deadline:job.deadline});
        check(ack?.accepted===true&&ack.jobId===jobId,'INVALID_RECEIPT');
      }catch(err){
        const confirmed=['PERMISSION_DENIED','INVALID_INPUT','CAPABILITY_UNAVAILABLE','INVALID_FORMAT'].includes(err.code);
        return put(submitted,{status:confirmed?'failed':'unknown',errorCode:confirmed?err.code:'ANALYSIS_UNCONFIRMED'});
      }
    }
    return submitted;
  }
  async function register(job,ref,artifactId){
    check(id(artifactId));
    const result=await backend(job).obtain(artifactId);
    await guard(ref);
    const {artifact,base64}=result;
    if(media().creative(job.kind))check(media().outputMime(job.kind,artifact?.mime),'INVALID_FORMAT');
    check(artifact?.id===artifactId&&artifact.originTaskId===job.hostTaskId&&artifact.approvedFor===job.scope.roomKey&&artifact.expiresAt>now());
    check(artifact.grantRef&&typeof base64==='string'&&base64.length<=4*Math.ceil(artifact.bytes/3));
    const material={...artifact,scope:job.scope,jobId:job.id};
    let offset=0;
    for(let pos=0;pos<base64.length;pos+=160000){
      const part=await rpc('artifact/stage',{scope:job.scope,artifact:material,offset,base64:base64.slice(pos,pos+160000)});
      check(part.offset>offset);offset=part.offset;
    }
    check(offset===artifact.bytes);await guard(ref);
    await rpc('artifact/register',{scope:job.scope,artifact:material,requestId:'grant:'+job.id+':'+artifactId,expectedRevision:0});
  }
  async function jobTool(args,ticket){
    check(id(args.requestId)&&Object.keys(args).every(k=>['op','requestId','kind','jobId','ticketId','originRef','brief','artifactIds','expectedRevision','creative','inputArtifactId'].includes(k)));
    if(args.op==='start')return project(await start(args,ticket));
    check(!Object.hasOwn(args,'creative')&&!Object.hasOwn(args,'inputArtifactId'));
    const {job,ref}=await read(args.jobId);
    const deep=media().analysis(job.kind),creation=media().creative(job.kind);
    if(args.op!=='status')check(['verify','cancel'].includes(args.op)&&args.expectedRevision===job.revision,'REVISION_CONFLICT');
    if(['failed','cancelled','delivered'].includes(job.status))return project(job);
    if(args.op==='cancel'){
      if(job.status==='verified')return project(await put(job,{status:'cancelled'}));
      check(job.hostTaskId,'OUTCOME_UNKNOWN');
      if(job.status==='cancel_requested')return project(job);
      const pending=await put(job,{status:'cancel_requested'});await guard(ref);
      const stopped=deep?await rpc('media/cancel',{scope:job.scope,jobId:job.id,requestId:args.requestId}):null;
      check(backend(job)?.cancel,'CAPABILITY_UNAVAILABLE');
      const result=await backend(job).cancel(job.hostTaskId,job.hostRunId);
      if(deep&&!['cancelled','expired','completed','partial','failed'].includes(stopped?.status))return project(pending);
      return project(result?.hostTaskId===job.hostTaskId&&result.cancelled===true?await put(pending,{status:'cancelled'}):pending);
    }
    if(job.status==='verified')return project(job);
    if(!job.hostTaskId){
      if(deep||!backend(job)?.reconcile)return project(job);
      const ack=await backend(job).reconcile(job.requestId);await guard(ref);
      return project(ack?.accepted&&id(ack.hostTaskId)?await put(job,{hostTaskId:ack.hostTaskId,status:'submitted',errorCode:undefined}):job);
    }
    const result=creation?await media().inspect(provider,job):await adapter.inspect(job.hostTaskId,job.hostRunId);await valid(job,ref);
    check(result.hostTaskId===job.hostTaskId&&(!job.hostRunId||job.hostRunId===result.hostRunId));
    if(job.status==='cancel_requested')return project(result.status==='cancelled'?await put(job,{status:'cancelled'}):job);
    if(result.status==='failed')return project(await put(job,{status:'failed'}));
    if(args.op==='status'){
      if(result.status==='completed'&&result.ownerResult)return {...project(job),execution:'completed',ownerResult:result.ownerResult};
      if(job.status==='running'&&job.progress===(result.progress??null))return project(job);
      return project(await put(job,{status:'running',progress:result.progress??null}));
    }
    check(job.deadline>now()&&result.status==='completed'&&result.verified===true&&result.evidenceRefs?.length);
    const artifactIds=args.artifactIds||[];check(Array.isArray(artifactIds)&&artifactIds.length<=32&&new Set(artifactIds).size===artifactIds.length);
    if(creation)media().verify(job,ref.creation,result,artifactIds);
    if(deep){
      const page=await results(job.scope,job.id,1);
      check(page.status==='completed'&&page.items.length&&!page.partial&&!artifactIds.includes(ref.inputArtifactId),'INCOMPLETE_ANALYSIS');
    }
    for(const artifactId of artifactIds){
      check(result.artifactIds?.includes(artifactId));await register(job,ref,artifactId);
    }
    await guard(ref);
    return project(await put(job,{status:'verified',artifactIds,progress:100,evidenceRefs:result.evidenceRefs,
      ...(result.publicConclusionApproved===true?{publicConclusion:result.publicConclusion}:{})}));
  }
  async function deliver(args){
    check(Object.keys(args).every(k=>['jobId','artifactId','requestId','expectedRevision','caption'].includes(k))&&id(args.requestId)&&id(args.artifactId));
    const {job,ref}=await read(args.jobId),{scope}=job;
    check(job.revision===args.expectedRevision,'REVISION_CONFLICT');
    check(!(job.ticketId&&scope.roomKey.startsWith('group:')),'USE_TICKET_REVIEW');
    check(job.status==='verified'&&job.artifactIds.includes(args.artifactId)&&job.deadline>now());
    if(args.caption&&scope.roomKey.startsWith('group:'))check(args.caption===job.publicConclusion);
    const {created,receipt}=await rpc('delivery/reserve',{scope,jobId:job.id,artifactId:args.artifactId,requestId:args.requestId,replyTo:job.origin.messageId});
    if(!created)return receiptView(receipt);
    let dispatched=false;
    try{
      const {artifact}=await rpc('artifact/resolve',{scope,id:args.artifactId,jobId:job.id});
      check(artifact?.id===args.artifactId&&artifact.expiresAt>now());
      check(await backend(job)?.validGrant?.(job.hostTaskId,args.artifactId,scope.roomKey)===true);
      await guard(ref);
      const latest=await rpc('job/get',{scope,id:job.id});
      check(latest.job?.revision===job.revision&&latest.job.status==='verified'&&latest.job.deadline>now());
      dispatched=true;
      const sent=await rpc('delivery/dispatch',{scope,id:receipt.id,...(args.caption?{caption:args.caption}:{})});
      if(sent.receipt.state==='accepted'&&sent.receipt.messageIds.length){
        const all=await rpc('delivery/list',{scope,jobId:job.id,limit:100});
        if(job.artifactIds.every(a=>all.items.some(x=>x.artifactId===a&&x.state==='accepted')))await put(job,{status:'delivered'});
      }
      return receiptView(sent.receipt);
    }catch(err){
      const status=dispatched?'unknown':'cancelled';
      const record=await rpc('delivery/settle',{scope,id:receipt.id,state:status,messageIds:[],reason:'DELIVERY_INTERRUPTED'}).catch(()=>null);
      return receiptView(record?.receipt||{id:receipt.id,state:status,messageIds:[]});
    }
  }
  async function results(scope,jobId,limit=15,cursor){
    const {job,ref}=await read(jobId);
    check(media().analysis(job.kind)&&['selfId','bindingId','botId','roomKey'].every(k=>job.scope[k]===scope[k]));
    check(['submitted','running','verified','delivered'].includes(job.status));
    await valid(job,ref);
    const page=await rpc('media/results',{scope,jobId,limit,...(cursor?{cursor}:{})});
    await valid(job,ref);
    const reason=mediaReasons.has(page.reason)?page.reason:null;
    if(['failed','cancelled','expired'].includes(page.status)){
      return {status:page.status,reason,items:[],nextCursor:null,coverage:{},partial:true};
    }
    check(['queued','running','completed','partial'].includes(page.status),'ANALYSIS_UNAVAILABLE');
    const clean=media().projectPage(page,job.kind);
    const coverage=Object.fromEntries(Object.entries(page.coverage||{}).filter(([k,v])=>/^(durationMs|sourceDurationMs|processedMs|coveredToMs|processedPages|sourcePages|coveredMs)$/.test(k)&&(v===null||Number.isSafeInteger(v)&&v>=0)));
    return {...clean,coverage,status:page.status,reason,partial:page.status!=='completed'||clean.partial};
  }
  return {job:jobTool,deliver,results,verifyTicket};
}
const api={createJobs,ticketRef,matchTicket};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-jobs']=api;
})();
