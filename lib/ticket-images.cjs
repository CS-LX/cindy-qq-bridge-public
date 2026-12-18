(() => {
'use strict';

const maxBytes=2*1024*1024, partSize=49152, maxParts=4, ttl=86400000;
const digest=/^[a-f0-9]{64}$/u, handoff=/^handoff:[a-f0-9-]{36}$/iu;
const mimeTypes=new Set(['image/png','image/jpeg','application/octet-stream']);
const count=rows=>Array.isArray(rows)&&rows.length<=maxParts;
const required=t=>!!t.imageBatch||t.workKind==='image'||t.authority?.kind==='draw';
function sources(input){
  const {attachments=[],cindy_handoff_files=[],jobArtifactIds=[]}=input;
  if(![attachments,cindy_handoff_files,jobArtifactIds].every(count))throw Error('图片交接参数无效');
  if(attachments.length&&cindy_handoff_files.length||jobArtifactIds.length&&(attachments.length||cindy_handoff_files.length))
    throw Error('请选择同一种交接入口来保留图片顺序');
  const list=[
    ...attachments.map(hash=>{
      if(typeof hash!=='string'||!digest.test(hash))throw Error('请通过宿主附件交接指定图片');
      return {kind:'media',sha256:hash};
    }),
    ...cindy_handoff_files.map(({ref,mimeType,size,sha256,expiresAt}={})=>{
      if(!handoff.test(ref)||!mimeTypes.has(mimeType)||!Number.isSafeInteger(size)||size<1||size>maxBytes||!digest.test(sha256)||!Number.isSafeInteger(expiresAt))
        throw Error('只接受合规的 PNG 或 JPEG 交接文件');
      return {kind:'handoff',ref,sha256,bytes:size,expiresAt};
    }),
    ...jobArtifactIds.map(id=>{
      if(typeof id!=='string'||!/^[\w-]{1,100}$/u.test(id))throw Error('任务产物编号无效');
      return {kind:'job',id};
    })
  ];
  if(new Set(list.map(source=>source.sha256||source.id)).size!==list.length)throw Error('同一张图片只能交接一次');
  return list;
}
function at(t,scope,index){
  const {id,expiresAt,images}=t.imageBatch;
  const {mime,bytes,sha256}=images[index];
  return {scope,ticketId:t.id,batchId:id,index,expiresAt,mime,bytes,sha256};
}
function create({rpc,verify,storage,fetchMedia,now=Date.now}){
  async function media(hash,method){
    const r=await fetchMedia('/media/'+hash,{method});
    if(!r?.ok)throw Error('宿主管理图片不可用，请重新明确交接');
    if(!mimeTypes.has(r.headers?.get?.('content-type')?.split(';')[0]))
      throw Error('图片格式不受支持，仅接受 PNG 或 JPEG');
    const size=Number(r.headers.get('content-length'));
    if(size>maxBytes)throw Error('单张图片超过 2 MiB');
    return r;
  }
  async function handoffPart(source,offset){
    const result=await storage({op:'call',provider:'handoff',request:{op:'read',ref:source.ref,offset}});
    const value=result.result??result.data??result;
    if(typeof value.base64!=='string'||value.base64.length>88000||value.sha256&&value.sha256!==source.sha256)
      throw Error('交接图片已失效，请重新交接');
    return value;
  }
  async function sourceCheck(image,t,scope){
    if(image.kind==='job'){
      const {artifact}=await rpc('artifact/resolve',{scope,id:image.id,jobId:t.jobId});
      if(!artifact||artifact.sha256!==image.originalHash||artifact.expiresAt<=now())throw Error('任务图片已失效');
    }else if(image.kind==='handoff')await handoffPart(image,0);
    else {const response=await media(image.originalHash,'GET');await response.body?.cancel();}
  }
  async function stage(t,list){
    if(!list.length)throw Error('该工单需要交接图片才能送验收');
    const {scope:pin,event}=await verify(t),scope={selfId:t.selfId,bindingId:t.bindingId,botId:t.botId,roomKey:'group:'+t.groupId};
    const imageBatch={id:crypto.randomUUID(),expiresAt:now()+ttl,images:[]};
    const {id:batchId}=imageBatch;
    if(list.some(s=>s.kind==='handoff'))imageBatch.expiresAt=Math.min(imageBatch.expiresAt,...list.map(s=>s.expiresAt));
    if(list.some(s=>s.kind==='job')){
      if(!t.jobId)throw Error('没有当前工单绑定的已核验任务');
      const {job}=await rpc('job/get',{scope,id:t.jobId});
      if(job?.status!=='verified'||job.ticketId!==t.id||job.origin.messageId!==t.sourceMessageId||
        list.some(s=>!job.artifactIds.includes(s.id)))throw Error('产物与当前工单不匹配');
      imageBatch.expiresAt=Math.min(imageBatch.expiresAt,job.deadline);
      for(const source of list){
        const {artifact}=await rpc('artifact/resolve',{scope,id:source.id,jobId:t.jobId});
        if(!artifact||artifact.bytes>maxBytes||!mimeTypes.has(artifact.mime))throw Error('产物不是合规图片');
        source.sha256=artifact.sha256;
        imageBatch.expiresAt=Math.min(imageBatch.expiresAt,artifact.expiresAt);
      }
    }
    if(imageBatch.expiresAt<=now())throw Error('交接已过期');
    const entries=list.map((_,index)=>({scope,ticketId:t.id,batchId,index,expiresAt:imageBatch.expiresAt}));
    try{
      for(const [index,source] of list.entries()){
        const entry=entries[index];
        await verify(t);
        let bytes=0;
        async function append(base64){
          await verify(t);
          const result=await rpc('ticket_image/append',{...entry,offset:bytes,base64});
          bytes=result.offset;
        }
        if(source.kind==='media'){
          const r=await media(source.sha256,'GET');
          const reader=r.body?.getReader();
          if(!reader)throw Error('无法有界读取宿主管理图片');
          try{
            while(true){
              const {value,done}=await reader.read();
              if(done)break;
              if(bytes+value.byteLength>maxBytes)throw Error('单张图片超过 2 MiB');
              for(let offset=0;offset<value.length;offset+=partSize){
                const part=value.subarray(offset,offset+partSize);
                let text='';
                for(let j=0;j<part.length;j++)text+=String.fromCharCode(part[j]);
                await append(btoa(text));
              }
            }
          }finally{await reader.cancel();}
        }else if(source.kind==='handoff'){
          while(bytes<source.bytes){
            const part=await handoffPart(source,bytes);
            const before=bytes;
            await append(part.base64);
            if(bytes<=before||bytes>source.bytes||(part.nextOffset??null)!==(bytes===source.bytes?null:bytes))
              throw Error('交接图片不完整，请重新交接');
          }
        }
        await verify(t);
        const sealed=await rpc('ticket_image/seal',{...entry,...(source.kind==='job'?{jobId:t.jobId,artifactId:source.id}:{bytes,sha256:source.sha256})});
        if(imageBatch.images.some(row=>row.sha256===sealed.sha256))throw Error('交接结果包含重复图片');
        imageBatch.images.push({...sealed,kind:source.kind,originalHash:source.sha256,
          ...(source.kind==='job'?{id:source.id}:source.kind==='handoff'?{ref:source.ref}:{})});
      }
      await verify(t);
      return imageBatch;
    }catch(err){
      await Promise.all(entries.map(entry=>rpc('ticket_image/remove',entry).catch(()=>{})));
      throw err;
    }
  }
  async function check(t,all=true){
    if(!t.imageBatch||t.imageBatch.expiresAt<=now())throw Error('图片缺失或已过期，请退回后重新交接');
    const {scope:pin,event}=await verify(t);
    const scope={selfId:t.selfId,bindingId:t.bindingId,botId:t.botId,roomKey:'group:'+t.groupId};
    const allHold=t.imageBatch.images.length;
    for(let index=0;all&&index<allHold;index++){
      await sourceCheck(t.imageBatch.images[index],t,scope);
      await rpc('ticket_image/check',at(t,scope,index));
    }
    await verify(t);
    return {scope,event,pin};
  }
  async function preview(t,index,offset,expectedBatch){
    if(!['review_pending','verified'].includes(t.status)||expectedBatch!==t.imageBatch?.id||!Number.isInteger(index)||!t.imageBatch.images[index])
      throw Error('图片批次已变更，请刷新工单');
    const {scope}=await check(t,false);
    const image=t.imageBatch.images[index];
    await sourceCheck(image,t,scope);
    const result=await rpc('ticket_image/preview',{...at(t,scope,index),offset});
    await verify(t);
    return {mime:image.mime,...result};
  }
  async function deliver(t,index,attempt){
    let scope;
    try{
      ({scope}=await check(t,false));
      if(index>=0)await sourceCheck(t.imageBatch.images[index],t,scope);
      await verify(t);
    }catch(error){throw Object.assign(error,{notSent:true});}
    return rpc('ticket_image/dispatch',{scope,ticketId:t.id,batchId:t.imageBatch.id,index,attempt},75000);
  }
  async function discard(t){
    if(!t.imageBatch||t.imageBatch.expiresAt<=now())return;
    const scope={selfId:t.selfId,bindingId:t.bindingId,botId:t.botId,roomKey:'group:'+t.groupId};
    await Promise.all(t.imageBatch.images.map((_,i)=>rpc('ticket_image/remove',at(t,scope,i)).catch(()=>{})));
  }
  return {stage,check,preview,deliver,discard,required};
}
const api={create,sources,required};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['ticket-images']=api;
})();
