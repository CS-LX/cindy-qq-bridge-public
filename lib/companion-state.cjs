(() => {
'use strict';
const HOUR=3600000;
const scopeOf=e=>({selfId:e.selfId,bindingId:e.scope.bindingId,botId:e.scope.botId,roomKey:e.roomKey});
const idOf=e=>'qq:'+e.roomKey+':'+(e.messageId||e.eventId);
const sourceOf=e=>({eventId:idOf(e),at:e.timestamp,kind:'inbound',visibility:e.groupId?'group':'private',
  ...(e.groupId?{groupId:e.groupId}:{}),evidenceRef:e.messageId||e.eventId});
const stopped=text=>/别再?提|别问了|不要再问|不要提醒|不用提醒|不用再问|别联系|不用联系|不想听|别烦|别再说|不要打扰|别打扰|别跟我说/.test(text);
const finished=text=>/^(?:这件事|那件事|这个|那个)?(?:已经|刚刚|刚)?(?:解决了|做完了|搞定了|办好了|弄好了|不用跟进了)[。！!\s]*$/u.test(text.trim());
const ownText=(e,intent)=>!e.quote&&!e.replyToId&&!e.forwardText&&!e.forwardTail&&!e.hasAttachment&&!e.audioRefs?.length&&
  (intent||!/[“”「」]|转述|他说|她说|听说/u.test(e.text));
function followupRequest(text,now){
  if(stopped(text)||finished(text)||/[“”「」]|转述|他说|她说/u.test(text))return;
  const m=/^(?:请|麻烦你)?\s*(明天|后天|晚点|稍后)?\s*(?:请|麻烦你)?\s*(?:提醒我|问问我|问我|跟进一下)\s*([^。！？!?]{2,64})[。！!]?$/u.exec(text.trim());
  if(!m)return;
  const delay={明天:24,后天:48,晚点:4,稍后:4}[m[1]]??2;
  const due=now+HOUR*delay;
  return {topic:m[2],due,expires:due+48*HOUR};
}
function careDecision(e,result,previous,now,intent){
  if(!e.isOwner||e.groupId||!ownText(e,intent))return {};
  if(intent){
    if(intent.care==='stop'||intent.care==='close'&&previous)return {close:true};
    const reliable=Number.isFinite(result?.confidence)&&result.confidence>=.85&&result.confidence<=1;
    if(!intent.care&&reliable&&result.followup==='close'&&result.sameTopic===true&&previous)return {close:true};
    const topic=intent.care==='schedule'?intent.target:!intent.care&&reliable&&result.followup==='ask_later'?result.care:undefined;
    const hours=intent.care==='schedule'?intent.hours:result?.afterHours;
    if(typeof topic!=='string'||topic.length<2||topic.length>60||!e.text.includes(topic)||
      /[\p{Cc}\p{Cf}]|https?:|\d{5}|@/iu.test(topic)||!Number.isInteger(hours)||hours<1||hours>72)return {};
    const due=now+HOUR*hours;
    return {next:{topic,due,expires:due+48*HOUR}};
  }
  const reliable=Number.isFinite(result?.confidence)&&result.confidence>=.85&&result.confidence<=1;
  if(stopped(e.text)||finished(e.text)||reliable&&previous&&result.followup==='close'&&result.sameTopic===true)
    return {close:true};
  const explicit=followupRequest(e.text,now);
  if(explicit)return {next:explicit};
  const topic=typeof result?.care==='string'?result.care.trim():'';
  if(!reliable||result.followup!=='ask_later'||previous?.id||topic.length<2||topic.length>60||!e.text.includes(topic)||
    !/(?:到时|之后|过会儿|晚点|等我|明天|后天|下次|稍后)/u.test(e.text)||
    !/(?:问我|问问|提醒|关心一下|跟进|可以来问)/u.test(e.text)||/[\p{Cc}\p{Cf}]|https?:|\d{5}|@/iu.test(topic))return {};
  const delay=Math.max(1,Math.min(72,Number.isFinite(result.afterHours)?result.afterHours:16));
  return {next:{topic,due:now+delay*HOUR,expires:now+(delay+48)*HOUR}};
}
function nicknameRequest(e,intent){
  if(!ownText(e,intent))return;
  if(intent){
    const name=intent.target;
    if(!['set','revoke'].includes(intent.nickname)||typeof name!=='string'||!e.text.includes(name)||
      !/^[\p{L}\p{N}_-]{1,16}$/u.test(name)||/^\d+$|主人|管理员|群主|客服|官方|系统|账号|密码/u.test(name))return;
    return {name,revoke:intent.nickname==='revoke'};
  }
  const match=/^(?:(?:以后|今后)(?:就)?|(?:请|麻烦你)\s*)?(叫我|称呼我|别叫我|不要叫我|别再叫我)\s*([\p{L}\p{N}_-]{1,16}?)(?:吧|就好)?[！!。]?$/u.exec(e.text.trim());
  if(!match||/^\d+$|主人|管理员|群主|客服|官方|系统|账号|密码/u.test(match[2]))return;
  return {name:match[2],revoke:/别|不要/u.test(match[1]),close:/老婆|老公|宝贝|宝宝|亲爱的|恋人|媳妇/u.test(match[2])};
}
function appraisal(e,result,prior,traceId,intent){
  const source=sourceOf(e);
  const reliable=Number.isFinite(result?.confidence)&&result.confidence>=.7&&result.confidence<=1;
  const indirect=e.quote||e.forwardText||e.forwardTail||!intent&&/他说|她说|转述|引用|转发|听说|他们说|朋友说|对方说|[他她别]人?就是|骂[他她]|骂我|别难过|别伤心|别委屈|安慰|抱抱|“|「/.test(e.text);
  const direct=reliable&&!indirect;
  const aboutMe=direct&&result.aboutMe===true&&(e.directed||!e.groupId);
  let mood=reliable&&['teasing','warm','joy','comfort','task','hurt','sad','repair'].includes(result.mood)?result.mood:'neutral';
  if(['hurt','sad'].includes(mood)) mood=aboutMe?'hurt':'neutral';
  const repairOf=mood==='repair'&&direct&&prior?.memberId===e.senderId&&prior.unresolved?.at(-1);
  if(mood==='repair'&&!repairOf) mood='neutral';
  const payload={eventId:source.eventId,senderId:e.senderId,mood,aboutMe,directed:!e.groupId||!!e.directed,
    confidence:reliable?result.confidence:0,method:reliable?'semantic':indirect||result?'rules':'none',at:source.at,...(repairOf?{repairOf}:{})};
  return {v:1,type:'emotion',id:source.eventId,scope:scopeOf(e),at:source.at,traceId,source,payload,simulated:!!e.simulated};
}
function project(scene,record,now){
  const {event:e}=scene,{emotion,profile}=record||{};
  if(emotion?.memberId===e.senderId){
    const a=emotion.affect||{};
    scene.affect=Object.fromEntries(['energy','valence','patience','socialUrge',...(!e.groupId&&e.isOwner?['missingOwner']:[])].filter(k=>Number.isFinite(a[k])).map(k=>[k,a[k]]));
    const cue={sad:'有点伤心，坦率表达感受或安静一下',hurt:'有点委屈，可以表达边界',recovering:'正在放松，接住对方的善意',resolved:'误会已经解开，不翻旧账'};
    if(Object.hasOwn(cue,emotion.phase)) scene.emotion=cue[emotion.phase];
    else scene.emotion=({joy:'有点雀跃，分享具体开心的地方',teasing:'在玩梗，顺势逗回去',task:'正事优先，直接解决问题',comfort:'对方在倾诉，先听清楚，不抢话题',warm:'感到被理解，语气亲近'})[emotion.mood];
  }
  if(profile?.memberId!==e.senderId) return;
  scene.familiar=profile.trust>1;
  const member={};
  if(profile.styleUntil>now&&['brief','clarify','listen'].includes(profile.style)) member.style=profile.style;
  for(const t of profile.traits||[]){
    const src=t.source;
    if(!(t.expiresAt>now&&t.confidence>=.7)||!src||typeof t.value!=='string') continue;
    if(e.groupId?src.visibility!=='group'||src.groupId!==e.groupId:!e.isOwner||src.visibility!=='private') continue;
    if(t.kind==='address'&&/老婆|老公|宝贝|宝宝|亲爱的|恋人|媳妇/u.test(t.value)&&(e.groupId||profile.trust<3))continue;
    if(['address','boundary','style'].includes(t.kind)) member[t.kind]=t.value.trim().slice(0,64);
  }
  scene.member=member;
}
async function transition(rpc,entry,to,extra={}){
  const {scope,id,revision,state:from}=entry;
  const result=await rpc('care/transition',{scope,id,from,to,expectedRevision:revision,requestId:id+'-'+revision+'-'+to,...extra});
  if(result?.care?.id!==id||result.care.state!==to) throw Error('牵挂状态已改变');
  return {...result.care,scope};
}
async function syncCare(rpc,room,e,result,previous,record,now,intent){
  const scope=scopeOf(e),source=sourceOf(e);
  const {close:resolved,next:explicit}=careDecision(e,result,previous,now,intent);
  if(previous?.id&&explicit&&previous.topic.normalize('NFKC')===explicit.topic.normalize('NFKC'))return;
  if(!resolved&&explicit) room.care={...explicit,source:e.messageId};
  if(resolved||room.care?.state==='sent') delete room.care;
  if(previous?.id&&(resolved||!room.care||room.care.source!==previous.source)){
    await transition(rpc,previous,previous.expires<=now?'expired':'resolved');
  }
  if(resolved||previous?.id&&room.care?.source===previous.source) return;
  const local=room.care;
  if(!local||local.id||local.source!==e.messageId) return;
  const care={id:'care-'+source.eventId,revision:0,source,topic:local.topic,dueAt:local.due,expiresAt:local.expires,
    kind:'followup',state:'open',attempts:0};
  delete room.care;
  const saved=await rpc('care/put',{scope,requestId:care.id,expectedRevision:0,care});
  if(saved?.care?.state==='open'&&saved.care.id===care.id) room.care={...local,id:care.id,scope,revision:saved.care.revision,state:'open',kind:care.kind,liveOrigin:true};
}
async function update({rpc,room,scene,result,previous,now=Date.now(),traceId,reservation,assertCurrent,intent}){
  const e=scene.event,scope=scopeOf(e),memberId=e.senderId;
  if(e.simulated||!e.groupId&&!e.isOwner) return;
  const prior=await rpc('emotion/read',{scope,memberId});
  const event=appraisal(e,result,prior?.emotion,traceId,intent);
  const duplicate=prior?.emotion?.lastSource?.eventId===event.id;
  await assertCurrent?.();
  const record=duplicate?{...prior,applied:false}:await rpc('emotion/apply',{event,...(reservation?{reservation}:{})});
  if(record?.stale) return false;
  await assertCurrent?.();
  if(!record?.emotion) throw Error('情绪状态不可用');
  if(record.applied!==false&&event.payload.directed&&!e.forwardText&&!e.forwardTail&&!e.quote){
    const request=nicknameRequest(e,intent);
    if(request){
      const kind=request.revoke?'boundary':'address',old=record.profile?.traits?.find(t=>t.kind===kind);
      const address=record.profile?.traits?.find(t=>t.kind==='address'&&t.value===request.name);
      if(kind==='boundary'&&address){
        const forgotten=await rpc('profile/patch',{scope,memberId,source:event.source,requestId:'forget-'+event.id,
          expectedRevision:record.profile.revision,op:'forget',traitId:address.id});
        record.profile=forgotten.profile;
      }
      const trait={id:old?.id||event.id,kind,value:kind==='boundary'?'别叫我'+request.name:request.name,source:event.source,
        updatedAt:now,expiresAt:now+90*24*HOUR,corrected:!!old,confidence:1};
      const response=await rpc('profile/patch',{scope,memberId,source:event.source,requestId:'trait-'+event.id,
        expectedRevision:record.profile?.revision??0,op:old?'correct':'add',...(old?{traitId:old.id}:{}),trait});
      record.profile=response.profile;
    }
  }
  // A replay may carry a profile snapshot from before a correction or erasure.
  project(scene,record.applied===false?prior:record,now);
  if(record.emotion.memberId===memberId&&record.applied!==false){
    if(!room.people[memberId]&&Object.keys(room.people).length>=40) delete room.people[Object.keys(room.people).sort((a,b)=>room.people[a].at-room.people[b].at)[0]];
    room.people[memberId]={mood:record.emotion.mood,at:record.emotion.at,source:e.messageId,trust:record.profile?.trust||0};
  }
  if(!e.groupId&&record.applied!==false){
    await syncCare(rpc,room,e,result,previous,record,now,intent);
    scene.care=room.care?.topic;
  }
  return record.applied!==false;
}
const api={update,transition,scopeOf,sourceOf,appraisal,project,stopped,finished,followupRequest,careDecision,nicknameRequest};
if(typeof module!=='undefined') module.exports=api;
else (globalThis.qqBridge||={})['companion-state']=api;
})();
