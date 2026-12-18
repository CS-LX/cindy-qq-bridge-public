(() => {
'use strict';
function unavailable(){throw Object.assign(Error('当前宿主未提供所需授权接口'),{code:'CAPABILITY_UNAVAILABLE'});}
const requireReceipt=ok=>{if(!ok)throw Object.assign(Error('无法核实任务回执'),{code:'INVALID_HOST_RECEIPT'});};
const maxOutputPages=32,outputTimeoutMs=4000;
const validId=value=>typeof value==='string'&&value.trim().length>0;
const matches=(value,expected)=>value===undefined||value===expected;
const timestamp=value=>Number.isSafeInteger(value)&&value>=0;
function assistantText(row){
  const body=row.text??row.content;
  if(typeof body==='string')return body;
  if(!Array.isArray(body))return '';
  return body.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n');
}
function createIntegration({tasks,guard,toolGrantCurrent,toolTrace=()=>{},now=Date.now}){
  const supported=()=>['create','send','getRun','readMessages','cancel'].every(k=>typeof tasks[k]==='function');
  let confirmed=false;
  const toolOrigins=new Map();
  let nativeToolObserved=false;
  function toolEvent(message){
    const {name,hookId,data}=message;
    if(!['will-tool-call','did-tool-result'].includes(name)||!validId(hookId))return;
    const allow={type:'event-verdict',hookId,action:'allow'};
    const origin=toolOrigins.get(data?.sessionId);
    if(!origin||!['claude-code','pi'].includes(data.engine)||!validId(data.toolCallId))return allow;
    if(name==='did-tool-result'){
      if(data.phase==='result'&&origin.calls.delete(data.toolCallId)&&data.isError===true)toolTrace(origin.ref,'error');
      return allow;
    }
    if(data.phase!=='call')return allow;
    // The host shares one second across selected plugins. QQ I/O finishes before task submission.
    if(origin.ref.expires<=now())return {...allow,action:'block',reason:'原 QQ 工作授权已过期'};
    try{
      requireReceipt(toolGrantCurrent(origin.ref)===true);
      if(origin.calls.size>=128)origin.calls.delete(origin.calls.values().next().value);
      origin.calls.add(data.toolCallId);
      nativeToolObserved=true;
      toolTrace(origin.ref,'ok');
      return allow;
    }catch{
      toolTrace(origin.ref,'blocked');
      return {...allow,action:'block',reason:'原 QQ 工作授权或进度回执未确认'};
    }
  }
  async function readRun(hostTaskId,hostRunId){
    requireReceipt(validId(hostTaskId)&&validId(hostRunId));
    // With no IM lane the host rechecks ownership of the ordinary task behind this run.
    const reply=await tasks.getRun({runId:hostRunId}),run=reply?.run??reply;
    requireReceipt(run?.taskId===hostTaskId&&run.runId===hostRunId&&validId(run.status));
    return run;
  }
  async function readOutput(hostTaskId,hostRunId,run){
    const {outputMessageId:id,acceptedAt,completedAt,inputMessageId}=run;
    const {instanceId,generation}=run.execution??{};
    const cursors=new Set(), messages=new Set();
    requireReceipt(validId(id));
    let after;
    const deadline=Date.now()+outputTimeoutMs;
    for(let index=0;index<maxOutputPages;index++){
      requireReceipt(Date.now()<deadline);
      // progressForRun on an ordinary task is a filtered progress feed, even after completion.
      const page=await tasks.readMessages({taskId:hostTaskId,limit:100,...(after===undefined?{}:{after})});
      requireReceipt(Date.now()<deadline && page && matches(page.taskId,hostTaskId) && matches(page.runId,hostRunId));
      const legacy=page.items===undefined;
      const rows=legacy?page.messages:page.items;
      requireReceipt(Array.isArray(rows)&&rows.length>0&&rows.length<=100);
      const next=page.nextCursor;
      if(next!=null)requireReceipt(validId(next)&&next.length<=1024&&!cursors.has(next));
      const ids=rows.map(row=>row?.id??row?.messageId).filter(validId);
      requireReceipt(ids.some(rowId=>!messages.has(rowId)));
      for(const rowId of ids)messages.add(rowId);
      const found=rows.filter(row=>row?.id===id||row?.messageId===id);
      requireReceipt(found.length<=1);
      if(found.length){
        const row=found[0];
        requireReceipt(row.role==='assistant'&&matches(row.id,id)&&matches(row.messageId,id)&&
          matches(row.runId,hostRunId)&&matches(row.taskId,hostTaskId)&&matches(row.sessionId,hostTaskId));
        // The legacy adapter may omit all timestamps. Cindy's items response always carries them.
        if(!legacy||acceptedAt!==undefined||completedAt!==undefined||row.createdAt!==undefined){
          requireReceipt(timestamp(acceptedAt)&&timestamp(completedAt)&&timestamp(row.createdAt)&&
            acceptedAt<=row.createdAt&&row.createdAt<=completedAt);
        }
        const text=assistantText(row);
        requireReceipt(text.trim());
        const latest=await readRun(hostTaskId,hostRunId);
        requireReceipt(Date.now()<deadline && latest.status==='completed' && latest.outputMessageId===id &&
          latest.acceptedAt===acceptedAt&&latest.completedAt===completedAt&&latest.inputMessageId===inputMessageId&&
          latest.execution?.instanceId===instanceId&&latest.execution?.generation===generation);
        return text.slice(0,4000);
      }
      if(next==null)break;
      after=next;
      cursors.add(next);
    }
    requireReceipt(false);
  }
  async function inspect(hostTaskId,hostRunId){
    const run=await readRun(hostTaskId,hostRunId);
    const base={hostTaskId,hostRunId,status:run.status};
    if(run.status!=='completed')return base;
    const id=run.outputMessageId;
    let timer;
    try{
      const timeout=new Promise(resolve=>{timer=setTimeout(resolve,outputTimeoutMs);});
      const ownerResult=await Promise.race([readOutput(hostTaskId,hostRunId,run),timeout]);
      requireReceipt(ownerResult!==undefined);
      confirmed=true;
      // This verifies the host output identity. The owner tool separately verifies the work.
      return {...base,verified:true,evidenceRefs:[id],artifactIds:[],ownerResult};
    }finally{clearTimeout(timer);}
  }
  const harness={
    async submit(job,ref){
      if(!supported()||job.kind!=='work')unavailable();
      await guard(ref);
      const response=await tasks.create({requestKey:'qq-new-'+job.id,title:'QQ 委托',permissionMode:'ask',isolatedWorkspace:true});
      const task=response.task||response;
      requireReceipt(typeof task.taskId==='string'&&task.taskId&&Number.isSafeInteger(task.revision));
      await guard(ref);
      if(toolGrantCurrent){
        if(toolOrigins.size>=64)toolOrigins.delete(toolOrigins.keys().next().value);
        toolOrigins.set(task.taskId,{ref,calls:new Set()});
      }
      const sent=await tasks.send({taskId:task.taskId,expectedRevision:task.revision,requestKey:'qq-start-'+job.id,
        text:'只处理已获批准的这一项委托，遵守原文后续消息的全部限制。不要向外发送或扩大权限。返回结论、验证依据和未完成项。',
        context:ref.sources?JSON.stringify({original:job.brief,sources:ref.sources}):job.brief});
      const run=sent.run||sent;
      requireReceipt(sent.accepted!==false&&typeof run.runId==='string'&&run.runId&&(!run.taskId||run.taskId===task.taskId));
      return {accepted:true,hostTaskId:task.taskId,hostRunId:run.runId};
    },inspect,
    async cancel(hostTaskId,hostRunId){
      const current=await readRun(hostTaskId,hostRunId);
      if(['running','queued','pending','accepted'].includes(current.status))await tasks.cancel({runId:hostRunId});
      const after=await readRun(hostTaskId,hostRunId);
      return {hostTaskId,hostRunId,cancelled:after.status==='cancelled'};
    }
  };
  const off=reason=>({available:false,state:'unavailable',reason});
  return {harness,supported,toolEvent,nativeToolCapability:()=>nativeToolObserved?
    {available:true,state:'supported',reason:'已收到并关联本机 QQ 工单的 Claude Code / Pi 调用前事件。发送进度在派发前校验。'}:
    {available:false,state:'pending_real_host',reason:'进度回执在派发前校验。需在本机 Claude Code / Pi 任务中选用插件并收到钩子事件。Codex 和远程任务不接入。'},
  capabilities:()=>({
    harness:!supported()?off('缺少 Cindy 任务接口'):confirmed?{available:true,state:'supported',reason:'宿主已完成已授权任务，插件已核对原任务、轮次和输出凭据。'}:
      {available:false,state:'pending_real_host',reason:'已接入文字任务接口，等待本机已授权任务的执行回执'},
    creative:off('需要宿主提供创作调用授权、音色或参考授权与产物回执'),
    media:off('需要原任务素材授权和视频语义、OCR 服务的证据回执'),
    search:off('自动探索需要宿主搜索调用归因和单次费用凭据，已批准工单可手动搜索'),
    orca:off('已批准事项可交给本机伙伴主对话，插件尚无 Orca 调度与验收回执接口'),
    evolution:off('Windows 迭代须由主人逐批授权本机开发任务，插件无法自行验证安装或回滚'),
    schedule:off('外部调度需要宿主签发调度来源和执行身份，本地心流仍可运行')
  })};
}
const api={createIntegration,unavailable};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-host']=api;
})();
