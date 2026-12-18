(() => {
'use strict';
const DAY=86400000,OFFSET=28800000;
const day=at=>new Date(at+OFFSET).toISOString().slice(0,10);
const advance=date=>new Date(Date.parse(date)+DAY).toISOString().slice(0,10);
const valid=date=>typeof date==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&day(Date.parse(date))===date;
function check(ok,error='PERMISSION_DENIED'){if(!ok) throw Object.assign(Error(error),{code:error});}
function createCycles({rpc,scope,state,save,now=Date.now}){
  async function run(kind,slot,work,target=scope(),reopen=false){
    const response=await rpc('cycle/claim',{scope:target,kind,slot,now:now(),requestId:crypto.randomUUID(),...(reopen?{reopenNoEvidence:true}:{})});
    const {cycle,granted}=response;
    if(!granted) return {cycle,skipped:true};
    const {id,attempt}=cycle;
    const assertLive=()=>{
      check(now()<cycle.leaseUntil,'LEASE_EXPIRED');
      const current=scope();
      check(['selfId','bindingId','botId'].every(k=>current[k]===target[k]),'SCOPE_CHANGED');
    };
    const finish=(state,evidenceIds,reason,resultRef)=>rpc('cycle/finish',{scope:target,id,attempt,state,evidenceIds,
      ...(reason?{reason}:{}),...(resultRef?{resultRef}:{})});
    let result;
    try{assertLive();result=await work(assertLive,cycle);assertLive();}
    catch(error){await finish('failed',[],'operation_failed').catch(()=>{});throw error;}
    const evidence=[...new Set(result?.evidenceIds||[])].slice(0,32);
    const done=await finish(evidence.length?'done':'skipped',evidence,result?.reason,result?.resultRef);
    return {...done,value:result?.value};
  }
  const restored=new Set();
  async function daily(kind,today,work,hasEvidence=()=>false){
    const s=scope(),key=JSON.stringify([s.selfId,s.bindingId,s.botId,s.roomKey,kind]);
    const row=(state.cycles??={})[key]??={};
    if(row.nextAttempt>now())return;
    if(!restored.has(key)){
      const {items}=await rpc('cycle/list',{scope:s,kind,limit:100});
      const previous=items.find(c=>['done','skipped'].includes(c.state));
      if(previous&&(!row.lastSuccessDay||previous.slot>row.lastSuccessDay))row.lastSuccessDay=previous.slot;
      row.empty=items.filter(c=>c.state==='skipped'&&c.reason==='no_evidence').map(c=>c.slot).slice(0,15);
      row.pending??=items.filter(c=>!['done','skipped'].includes(c.state)&&(!previous||c.slot>previous.slot)).at(-1)?.slot;
      restored.add(key);
    }
    const late=row.empty.find(slot=>slot<=today&&hasEvidence(slot,s));
    const slot=row.pending||late||(row.lastSuccessDay?advance(row.lastSuccessDay):today);
    if(slot>today)return;
    const reopen=row.empty.includes(slot)&&hasEvidence(slot,s);
    row.pending=slot;row.nextAttempt=now()+30000;await save();
    const result=await run(kind,slot,(live,c)=>work(slot,live,c),s,reopen);
    if(['done','skipped'].includes(result.cycle.state)){
      row.empty=row.empty.filter(d=>d!==slot);
      if(result.cycle.state==='skipped'&&result.cycle.reason==='no_evidence')row.empty=[slot,...row.empty].slice(0,15);
      if(!row.lastSuccessDay||slot>row.lastSuccessDay)row.lastSuccessDay=slot;
      delete row.pending;await save();
    }
    return result;
  }
  async function diary(args,requestId,sourceIds,beforeWrite=()=>{}){
    const {day,kind,text,expectedRevision,reason}=args;
    check(valid(day)&&['self','for-owner'].includes(kind),'INVALID_DIARY');
    const lookup={scope:scope(),day,kind};
    const {diary}=await rpc('diary/read',lookup);
    if(text===undefined) return {diary};
    check(Number.isSafeInteger(expectedRevision)&&expectedRevision===(diary?.revision||0),'REVISION_CONFLICT');
    check(typeof text==='string'&&text.trim()&&text.length<=4000&&typeof reason==='string'&&reason.trim()&&reason.length<=240,'INVALID_DIARY');
    beforeWrite();
    return rpc('diary/revise',{...lookup,text,reason,expectedRevision,sourceIds:sourceIds??diary?.sourceIds??[],requestId});
  }
  return {run,daily,diary};
}
const api={createCycles,day,check};
if(typeof module!=='undefined') module.exports=api;
else (globalThis.qqBridge||={})['companion-cycles']=api;
})();
