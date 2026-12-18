(() => {
'use strict';

const errors={
  NOT_CONFIGURED:'宿主没有配置公开搜索',
  QUOTA_EXHAUSTED:'公开搜索额度已用完',
  AUTH_REJECTED:'搜索账号未获授权',
  PERMISSION_DENIED:'本次调用没有搜索权限',
  RATE_LIMITED:'公开搜索暂时限流',
  UPSTREAM_UNAVAILABLE:'公开搜索服务暂不可用',
};

function citation(row, clean, privateLookup){
  if(!row||typeof row.url!=='string'||row.url.length>1500||privateLookup(row.title,row.snippet,row.url))return;
  try{
    const url=new URL(row.url);
    if(!['https:','http:'].includes(url.protocol)||url.username||url.password||url.port||!url.hostname.includes('.')||
      /^(?:\d+\.)|\.(?:local|internal|localhost)$/iu.test(url.hostname)||
      [...url.searchParams.keys()].some(key=>/token|auth|secret|password|(?:^|_)key$/iu.test(key)))return;
    url.hash='';
    const title=clean(row.title,180), snippet=clean(row.snippet,1000);
    return {title,url:url.href,snippet};
  }catch{}
}

function createResearch({send,guard,progress,clean,privateLookup,save,now=Date.now}){
  const completed=new Map();
  let status={available:true,state:'supported',reason:'获准且范围明确的工单可请求宿主公开搜索。'};
  async function run(ticket,query,callId,callerTool){
    if(ticket.status!=='in_progress'||!callId||callerTool!=='qq_research'||typeof query!=='string'||
      query.length>100||!/^[\p{L}\p{N} ，、。！？·-]+$/u.test(query)||/\d{5,}/u.test(query)||
      !(ticket.sources.some(row=>row.text.includes(query))||ticket.proof?.inbound?.offer?.text?.includes(query))||privateLookup(...ticket.sources.map(row=>row.text),query))
      throw Error('只能查询已获准原文中的公开关键词');
    await guard(ticket);
    const key=JSON.stringify([ticket.selfId,ticket.bindingId,ticket.id,query]);
    const prior=completed.get(key);
    if(prior?.until>now())return prior.result;
    if(ticket.proof?.inbound&&ticket.researchReceipt){
      if(ticket.researchReceipt.query!==query)throw Error('此次检索已绑定原查询');
      return ticket.researchReceipt.result??{status:'unknown',code:'OUTCOME_UNKNOWN',reason:'先前检索状态待核对',results:[]};
    }
    await progress(ticket);
    await guard(ticket);
    if(ticket.proof?.inbound){
      ticket.researchReceipt={query,at:now()};
      await save();
      await guard(ticket);
    }
    const record=async result=>{
      if(ticket.researchReceipt){ticket.researchReceipt.result=result;await save();}
      return result;
    };
    let result;
    try{
      result=await send({type:'cindy-request',kind:'search_web',provider:'cindy',query,limit:4,callId,callerTool});
    }catch{
      result={ok:false,errorCode:'OUTCOME_UNKNOWN'};
    }
    await guard(ticket);
    if(!result?.ok||!Array.isArray(result.results)){
      const code=Object.hasOwn(errors,result?.errorCode)?result.errorCode:'OUTCOME_UNKNOWN';
      status={available:!['NOT_CONFIGURED','QUOTA_EXHAUSTED','AUTH_REJECTED','PERMISSION_DENIED'].includes(code),
        state:['NOT_CONFIGURED','QUOTA_EXHAUSTED','AUTH_REJECTED','PERMISSION_DENIED'].includes(code)?'needs_config':'supported',
        reason:errors[code]||'公开检索暂时未取得有效回执'};
      return record({status:code==='OUTCOME_UNKNOWN'?'unknown':'failed',code,reason:status.reason,results:[]});
    }
    const unique=new Map();
    for(const row of result.results.slice(0,10)){
      const source=citation(row,clean,privateLookup);
      if(source&&!unique.has(source.url))unique.set(source.url,source);
    }
    const results=[...unique.values()].slice(0,4);
    status={available:true,state:'supported',reason:'本机已取得公开搜索回执'};
    const answer={status:results.length?'ok':'no_public_sources',results};
    if(completed.size>=32)completed.delete(completed.keys().next().value);
    completed.set(key,{until:now()+120000,result:answer});
    return record(answer);
  }
  return {run,status:()=>status};
}

const api={createResearch};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-research']=api;
})();
