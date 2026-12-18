(() => {
'use strict';
const day=86400000;
function metrics(rows){
  const total=rows.length;
  return {total,responseRate:total?rows.filter(x=>x.responded).length/total:null,
    repeated:rows.filter(x=>x.repeated).length,corrections:rows.filter(x=>x.corrected).length};
}
function assess(before,after){
  if(before.total<5||after.total<5)return 'insufficient';
  if(after.repeated/after.total>before.repeated/before.total||after.corrections/after.total>before.corrections/before.total)return 'regressed';
  return after.responseRate>before.responseRate?'improved':'inconclusive';
}
function observe(room,e,now){
  const rows=room.outcomes??=[];
  const prior=rows.findLast(row=>row.member===e.senderId);
  if(prior&&now-prior.at<600000&&prior.id!==e.messageId){
    prior.responded=true;
    if(/不是这个|又错|别再|说过了|答非所问|没发|怎么又/.test(e.text))prior.corrected=true;
  }
}
function sent(room,e,now){
  const rows=room.outcomes??=[],prev=rows.at(-1);
  rows.push({id:e.messageId,at:now,member:e.senderId,responded:false,repeated:!!(prev&&prev.member===e.senderId&&!prev.responded&&now-prev.at<600000)});
  room.outcomes=rows.slice(-100);
}
function experiment(room,now){
  const trial=room.trial;
  if(trial){
    trial.after=metrics((room.outcomes||[]).filter(x=>x.at>=trial.started&&x.at<trial.until));
    trial.result=assess(trial.before,trial.after);
    if(trial.result==='regressed'&&room.lesson?.source===trial.source)delete room.lesson;
  }
  const change=room.lesson;
  if(change?.style&&change.source!==trial?.source&&(!trial||trial.until<=now)){
    room.trial={style:change.style,source:change.source,started:now,until:now+day,before:metrics((room.outcomes||[]).filter(x=>now-x.at<=day)),result:'insufficient'};
  }
}
function check(ok){if(!ok) throw Error('EVOLUTION_GATE_FAILED');}
function createEvolution({rpc,scope,release}){
  const get=id=>rpc('evolution/get',{scope:scope(),id});
  async function transition(id,state,proof){
    const s=scope(),{proposal:old,revision}=await get(id);
    if(!old)check(state==='proposed'&&proof.evidenceIds?.length&&proof.baseSha);
    const proposal=old?{...old,state}:{scope:s,id,state,baseSha:proof.baseSha,authorId:s.botId,problem:proof.problem,
      metric:proof.metric,before:proof.before??null,after:null,evidenceIds:proof.evidenceIds};
    if(old){
      const order=['proposed','isolated','tested','reviewed','approved','deployed','measured'];
      const phase=order.indexOf(old.state);check(phase>=0);
      check(order[phase+1]===state||state==='isolated'&&phase<5||state==='rejected'&&phase<5||state==='rolled_back'&&phase>=5);
      check(old.scope.botId===s.botId&&old.scope.bindingId===s.bindingId&&old.scope.selfId===s.selfId);
      if(state==='isolated'){
        check(proof.isolated&&proof.baseSha===old.baseSha&&proof.patchRef&&proof.candidateSha&&proof.files?.length);
        check(proof.files.every(f=>/^(?:main\.js|defaults\.json|(?:lib|node|ui-src|test)\/[A-Za-z0-9_./-]+)$/.test(f)&&!f.includes('..')&&!/review|permissions|evolution|release|approval|forge/i.test(f)));
        for(const k of ['testRef','reviewerId','reviewedSha','forgeRef','rollbackRef'])delete proposal[k];
        Object.assign(proposal,{candidateSha:proof.candidateSha,patchRef:proof.patchRef});
      }else if(!['rejected','rolled_back'].includes(state)) check(proof.candidateSha===old.candidateSha);
      if(state==='tested'){
        check(proof.fullTests&&proof.permissionsUnchanged&&proof.resources&&proof.forgeRef&&proof.testRef);
        Object.assign(proposal,{testRef:proof.testRef,forgeRef:proof.forgeRef});
      }
      if(state==='reviewed'){
        check(proof.reviewerId&&proof.reviewerId!==old.authorId&&proof.passed);
        Object.assign(proposal,{reviewerId:proof.reviewerId,reviewedSha:old.candidateSha});
      }
      if(state==='approved')check(proof.ownerApproved&&proof.reviewedSha===old.reviewedSha);
      if(['deployed','rolled_back'].includes(state)){
        check(release&&proof.ownerApproved&&proof.namespace==='local'&&proof.instance==='cindy-qq-bridge'&&proof.sameDevice===true);
        const receipt=await release.verify({old,state,proof});
        check(receipt.online&&receipt.configVerified&&receipt.installRef&&receipt.rollbackRef&&receipt.dataSnapshot&&receipt.sha===(state==='deployed'?old.reviewedSha:old.baseSha));
        if(state==='deployed')proposal.rollbackRef=receipt.rollbackRef;
      }
      if(state==='measured'){
        check(proof.samples>=5&&Number.isFinite(proof.after)&&proof.evidenceIds?.length);
        proposal.after=proof.after;proposal.evidenceIds=[...new Set([...old.evidenceIds,...proof.evidenceIds])];
      }
    }
    return rpc('evolution/put',{scope:s,proposal,expectedRevision:revision,requestId:crypto.randomUUID()});
  }
  return {transition,get};
}
const api={createEvolution,experiment,observe,sent,metrics,assess};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-evolution']=api;
})();
