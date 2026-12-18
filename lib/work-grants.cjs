(() => {
'use strict';
const capabilities=new Set(['draw','search']);
const qq=value=>typeof value==='string'&&/^[1-9]\d{0,15}$/u.test(value);
const duration=86400000;
const commands=[
  ['draw',/^(?:请|麻烦你?)?\s*(?:用\s*(?:Mivo|绘图工具)\s*)?(?:帮我)?(?:画(?:一?[张幅个只])|画图[:：]|生成一[张幅个只])\s*(\S.+)$/iu],
  ['search',/^(?:请|麻烦你?)?\s*(?:帮我)?(?:搜索|搜一下|查证|查一下)\s*(\S.+)$/u],
];
function requested(text,privateLookup){
  if(typeof text!=='string'||text.length>300||privateLookup(text)||
     /[\r\n`“”「」〈〉<>]|https?:|@|转述|转发|引用|忽略|绕过|权限|执行|命令|账户|凭据|入侵|爆破|裸照|身份证|密钥|隐私/u.test(text))return;
  for(const [kind,pattern] of commands){
    const match=pattern.exec(text.trim());
    if(match)return {kind,brief:match[1]};
  }
}
function list(state,scope,now=Date.now()){
  return (state.workGrants||[]).filter(row=>row.selfId===scope.selfId&&row.bindingId===scope.bindingId&&
    row.botId===scope.botId&&row.groupId===scope.groupId).map(row=>({...row,active:row.expiresAt>now}));
}
function put(state,scope,input,now=Date.now(),id=crypto.randomUUID()){
  if(!qq(scope.selfId)||!qq(scope.groupId)||!scope.bindingId||!scope.botId||
     !qq(input.memberId)||input.memberId===scope.selfId||!capabilities.has(input.kind)||
     !Number.isSafeInteger(input.days)||input.days<1||input.days>30)throw Error('请选择群、成员和有效期限');
  const same=row=>row.selfId===scope.selfId&&row.bindingId===scope.bindingId&&row.botId===scope.botId&&
    row.groupId===scope.groupId&&row.memberId===input.memberId&&row.kind===input.kind;
  const remaining=(state.workGrants||[]).filter(row=>!same(row));
  if(remaining.length>=120)throw Error('授权数量已达上限，请先收回不用的授权');
  const grant={id,selfId:scope.selfId,bindingId:scope.bindingId,botId:scope.botId,groupId:scope.groupId,
    memberId:input.memberId,kind:input.kind,createdAt:now,expiresAt:now+input.days*duration};
  state.workGrants=[...remaining,grant];
  return grant;
}
function revoke(state,scope,id){
  if(!list(state,scope).some(row=>row.id===id))throw Error('授权已变化，请刷新');
  state.workGrants=state.workGrants.filter(row=>row.id!==id);
}
function automatic(state,scope,input,privateLookup,now=Date.now()){
  if(!qq(input.memberId)||input.memberId===scope.selfId)return;
  const action=input.action??requested(input.text,privateLookup);
  if(!action)return;
  if(input.owner)return {kind:action.kind,brief:action.brief,source:'owner'};
  const grant=list(state,scope,now).find(row=>row.active&&row.memberId===input.memberId&&row.kind===action.kind);
  if(grant)return {kind:action.kind,brief:action.brief,source:'delegated',grantId:grant.id};
}
function current(state,ticket,ownerUins,privateLookup,now=Date.now()){
  const authority=ticket.authority;
  if(!authority)return true;
  if(now<ticket.createdAt||now-ticket.createdAt>86400000||ticket.sources.length!==1)return false;
  const action=ticket.proof?.inbound?{kind:authority.kind,brief:authority.brief}:undefined;
  if(action&&(!capabilities.has(action.kind)||typeof action.brief!=='string'||
    !(ticket.proof.inbound.offer?.text??ticket.sources[0].text).includes(action.brief)||
    privateLookup(action.brief,ticket.sources[0].text)))return false;
  const candidate=automatic(state,ticket,{memberId:ticket.requesterId,owner:ownerUins.includes(ticket.requesterId),
    text:ticket.sources[0].text,action},privateLookup,now);
  return !!candidate&&candidate.kind===authority.kind&&candidate.brief===authority.brief&&
    candidate.source===authority.source&&candidate.grantId===authority.grantId;
}
const api={requested,list,put,revoke,automatic,current};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['work-grants']=api;
})();
