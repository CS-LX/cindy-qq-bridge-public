(() => {
'use strict';
const creative=k=>['song','draw','selfie'].includes(k);
const analysis=k=>['video','ocr'].includes(k);
const opaque=v=>typeof v==='string'&&/^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/.test(v)&&!v.includes('..')&&!/^(?:file|data|https?|blob):/i.test(v);
function check(ok,code='PERMISSION_DENIED'){if(!ok)throw Object.assign(Error(code),{code});}
const plain=v=>typeof v==='string'&&v.trim()&&v.length<=1200&&!/(?:[a-z][a-z0-9+.-]*:|www\.|[\\/]|[\p{Cc}\p{Cf}])/iu.test(v);
const fields=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k));
function validate(args){
  const {kind='work',creative:c,inputArtifactId}=args;
  check(kind==='work'||analysis(kind)||creative(kind),'INVALID_KIND');
  check(creative(kind)===Object.hasOwn(args,'creative')&&analysis(kind)===Object.hasOwn(args,'inputArtifactId'),'INVALID_INPUT');
  if(kind==='work')return;
  check(args.brief===undefined||plain(args.brief),'INVALID_INPUT');
  if(analysis(kind)){check(opaque(inputArtifactId),'INVALID_INPUT');return;}
  check(fields(c,['kind','brief','referenceIds','personaVersion','voiceGrantRef','budgetMicros'])&&c.kind===kind&&plain(c.brief),'INVALID_CREATIVE');
  check(Array.isArray(c.referenceIds)&&c.referenceIds.length<=8&&c.referenceIds.every(opaque)&&new Set(c.referenceIds).size===c.referenceIds.length,'INVALID_REFERENCE');
  check(Number.isSafeInteger(c.budgetMicros)&&c.budgetMicros>0,'INVALID_BUDGET');
  check(kind==='song'?opaque(c.voiceGrantRef):c.voiceGrantRef===undefined,'INVALID_VOICE');
  check(kind==='selfie'?opaque(c.personaVersion)&&c.referenceIds.length>0:c.personaVersion===undefined,'INVALID_PERSONA');
}
// Only the trusted integration can resolve references and reserve spend. Neither is a model credential.
async function prepare(args,ref,provider){
  const {kind,creative:c}=args;
  if(!creative(kind))return;
  check(provider?.capabilities&&provider.authorize&&provider.call,'CAPABILITY_UNAVAILABLE');
  const caps=await provider.capabilities();
  const song=kind==='song';
  const canvas=!song&&caps?.canvas===true&&(!caps.image||ref.backend==='canvas');
  check(song?caps?.music===true&&caps?.singing===true:canvas||caps?.image===true,'CAPABILITY_UNAVAILABLE');
  const backend=canvas?'canvas':'mivo';
  const grant=await provider.authorize({scope:ref.scope,origin:ref.origin,requestId:args.requestId,backend,creative:c});
  check(grant?.approved===true&&grant.kind===kind&&grant.brief===c.brief);
  check(Number.isSafeInteger(grant.maxCostMicros)&&c.budgetMicros<=grant.maxCostMicros&&Number.isSafeInteger(grant.costMicros)&&grant.costMicros>=0&&grant.costMicros<=c.budgetMicros,'BUDGET_EXCEEDED');
  const resources=c.referenceIds.map(key=>{
    const row=grant.references?.find(x=>x.referenceId===key);
    check(row?.type==='image'&&opaque(row.id),'INVALID_REFERENCE');
    return {id:row.id,type:'image'};
  });
  if(kind==='selfie')check(grant.personaVersion===c.personaVersion&&c.referenceIds.includes(grant.characterReferenceId),'INVALID_PERSONA');
  if(song)check(grant.voiceGrantRef===c.voiceGrantRef&&grant.singing===true,'INVALID_VOICE');
  const descriptor={kind,backend,budgetMicros:c.budgetMicros,...(kind==='selfie'?{personaVersion:c.personaVersion}:{})};
  const request=canvas?{ghost_id:'xd-mivo-canvas',name:'canvas_generate_image',args:{prompt:c.brief,referenceNodeIds:resources.map(x=>x.id),count:1}}:
    {ghost_id:'xd-mivo',name:'mivo_run',args:{mediaType:song?'audio':'image',prompt:c.brief,resources,...(song?{extra:'演唱歌曲，必须有歌声，不使用朗读或语音合成'}:{})}};
  return {descriptor,submit:job=>provider.call({namespace:'xd',...request},{job,grant,maxCostMicros:c.budgetMicros})};
}
async function inspect(provider,job){
  check(provider,'CAPABILITY_UNAVAILABLE');
  if(provider.inspect)return provider.inspect(job.hostTaskId,job);
  check(job.backend==='mivo'&&provider.call,'CAPABILITY_UNAVAILABLE');
  return provider.call({namespace:'xd',ghost_id:'xd-mivo',name:'mivo_poll',args:{messageId:job.hostTaskId,waitSeconds:0}},{job});
}
function verify(job,descriptor,r,ids){
  check(ids.length&&r.kind===job.kind&&r.draft===false&&r.verified===true,'INVALID_OUTPUT');
  check(Number.isSafeInteger(r.actualCostMicros)&&r.actualCostMicros>=0&&r.actualCostMicros<=descriptor.budgetMicros,'BUDGET_EXCEEDED');
  if(job.kind==='song')check(r.mediaType==='audio'&&r.audioKind==='singing'&&r.voiceAuthorized===true&&r.tts===false,'INVALID_VOCALS');
  else check(r.mediaType==='image','INVALID_IMAGE');
  if(job.kind==='selfie')check(r.personaVersion===descriptor.personaVersion&&r.characterConsistent===true&&r.referencesVerified===true,'INVALID_PERSONA');
}
function outputMime(kind,mime){return kind==='song'?['audio/wav','audio/mpeg','audio/ogg'].includes(mime):['image/png','image/jpeg','image/webp'].includes(mime);}
const safeText=t=>typeof t==='string'?t.replace(/(?:voiceGrantRef|grantRef|token|password)\s*[:=]\s*\S+|(?:file:\/\/|[A-Za-z]:[\\/])\S+/giu,'[已隐藏]').slice(0,4000):'';
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1;
function projectPage(page,kind){
  const keys=new Set(),items=[];
  check(analysis(kind)&&Array.isArray(page.items),'INVALID_EVIDENCE');
  for(const item of page.items){
    const {sourceHash,confidence}=item;
    check(/^[a-f0-9]{64}$/.test(sourceHash)&&unit(confidence)&&Array.isArray(item.missing),'INVALID_EVIDENCE');
    const missing=[...new Set(item.missing.map(safeText).filter(Boolean))];
    if(confidence<.7&&!missing.includes('low_confidence'))missing.push('low_confidence');
    const record={sourceHash,confidence,missing};let key;
    if(kind==='video'){
      const {id,fromMs,toMs,frameMs}=item;
      check(opaque(id)&&Number.isSafeInteger(fromMs)&&Number.isSafeInteger(toMs)&&fromMs>=0&&toMs>fromMs&&Array.isArray(frameMs)&&
        frameMs.every(t=>Number.isSafeInteger(t)&&fromMs<=t&&t<toMs),'INVALID_SEGMENT');
      Object.assign(record,{id,fromMs,toMs,frameMs,summary:safeText(item.summary),transcript:safeText(item.transcript)});
      key=[sourceHash,fromMs,toMs].join(':');
    }else{
      check(Number.isSafeInteger(item.page)&&item.page>=1&&Array.isArray(item.boxes),'INVALID_PAGE');
      const boxes=item.boxes.map(({x,y,w,h})=>{
        check([x,y,w,h].every(unit)&&x+w<=1.000001&&y+h<=1.000001,'INVALID_BOX');return {x,y,w,h};
      });
      Object.assign(record,{page:item.page,boxes,text:safeText(item.text)});key=sourceHash+':'+item.page;
    }
    if(!keys.has(key)){keys.add(key);items.push(record);}
  }
  return {items,nextCursor:page.nextCursor??null,partial:page.partial===true||items.some(x=>x.missing.length>0)};
}
const api={creative,analysis,validate,prepare,inspect,verify,outputMime,projectPage,opaque};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-creative']=api;
})();
