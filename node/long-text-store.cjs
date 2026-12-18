'use strict';

const {ScopedState,scopeOf,token,fault,requestHash}=require('./scoped-state.cjs');
const {atomicWrite}=require('./session-buffer.cjs');
const {redactGroupInput}=require('../lib/inbound.cjs');

const DAY=86400000;
const states=new Set(['available','awaiting_choice','over_limit','dispatching','not_sent','unknown','delivered','recoverable']);
function createLongTextStore(root,now=Date.now){
  const db=new ScopedState(root);
  function save(input){
    const scope=scopeOf(input.scope), {state,file}=db.load(scope);
    const proof=input.status==='recoverable'?input.proof:undefined;
    if(!token(input.ref,100)||!token(input.messageId)||!states.has(input.status)||
      (proof? ![proof.taskId,proof.runId,proof.outputId,proof.routeKey].every(x=>token(x)) :
        typeof input.text!=='string'||!input.text.trim()||input.text.length>30000))throw fault('INVALID_INPUT');
    const time=now();
    const rows=Object.fromEntries(Object.entries(state.longText??{}).filter(([,r])=>time-r.createdAt<7*DAY));
    const prior=rows[input.ref];
    const sha=requestHash(input.text??proof);
    if(prior&&(prior.messageId!==input.messageId||prior.sha!==sha&&!(prior.status==='recoverable'&&input.status==='not_sent')))throw fault('REVISION_CONFLICT');
    if(!prior){
      if(!['available','awaiting_choice','over_limit','dispatching','recoverable'].includes(input.status))throw fault('INVALID_INPUT');
      // Only use opaque keys. Keep a bounded number of full documents per room.
      if(!/^(?:draft|source)-[a-f0-9-]{8,80}$/u.test(input.ref))throw fault('INVALID_INPUT');
      while(Object.keys(rows).length>=6){
        const oldest=Object.entries(rows).sort((a,b)=>a[1].updatedAt-b[1].updatedAt)[0];
        delete rows[oldest[0]];
      }
    }else if(prior.status!=='dispatching'&&prior.status!==input.status&&!(prior.status==='recoverable'&&input.status==='not_sent'))throw fault('REVISION_CONFLICT');
    rows[input.ref]={messageId:input.messageId,sha,status:input.status,...(proof?{proof}:{text:scope.roomKey.startsWith('group:')?redactGroupInput(input.text):input.text}),
      createdAt:prior?.createdAt??time,updatedAt:time};
    state.longText=rows;
    atomicWrite(file,JSON.stringify(state),{durable:true});
    return {ref:input.ref,status:input.status,chars:rows[input.ref].text?.length??0};
  }
  function read(input){
    const scope=scopeOf(input.scope),{state}=db.load(scope),offset=input.offset??0;
    if(!token(input.ref,100)||!Number.isInteger(offset)||offset<0||offset>30000)throw fault('INVALID_INPUT');
    const row=Object.hasOwn(state.longText??{},input.ref)?state.longText[input.ref]:undefined;
    if(!row||now()-row.createdAt>=7*DAY)throw fault('PERMISSION_DENIED');
    if(row.status==='recoverable')return {ref:input.ref,status:row.status,messageId:row.messageId,proof:row.proof};
    let end=Math.min(row.text.length,offset+1500);
    if(end<row.text.length&&/^[\uDC00-\uDFFF]/u.test(row.text.slice(end)))end--;
    return {ref:input.ref,status:row.status==='dispatching'?'unknown':row.status,
      text:row.text.slice(offset,end),nextOffset:end<row.text.length?end:null,chars:row.text.length};
  }
  return {save,read};
}
module.exports={createLongTextStore};
