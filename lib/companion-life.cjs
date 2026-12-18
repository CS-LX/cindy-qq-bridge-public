(() => {
'use strict';

const period=c=>Math.max(60,Math.min(360,c.pulseMinutes||120))*60000;
const inbound=()=>typeof module!=='undefined'?require('./inbound.cjs'):globalThis.qqBridge.inbound;
const eventRoom=id=>/^qq:((?:private|group):\d+):/u.exec(id)?.[1];
const transition=(...args)=>(typeof module!=='undefined'?require('./companion-state.cjs'):globalThis.qqBridge['companion-state']).transition(...args);
const keyFor=(e,s)=>[e.selfId,s.bindingId,s.botId,s.taskId,e.senderId].join('/');
function canContact(row,settings,time){
  if(!row || !settings.enabled || !settings.proactiveDmEnabled || row.unanswered>=2) return false;
  const hour=new Date(time+28800000).getUTCHours();
  const {quietStartHour:a,quietEndHour:b}=settings;
  if(a>b?hour>=a||hour<b:hour>=a&&hour<b) return false;
  if(row.day===Math.floor((time+28800000)/86400000) && row.count>=settings.dailyProactiveLimit) return false;
  return settings.dailyProactiveLimit>0 && time-Math.max(row.last||0,row.active)>=settings.proactiveMinGapMinutes*60000*2**row.unanswered;
}
function createLife({state,config,rpc,save,cycles,writeStandaloneDiary,decide,contact,reflect,trace,publicText,organize=()=>{},allowDiarySource=()=>true,now=Date.now}){
  state.rooms||={};state.next??=now()+period(config().life);
  state.period??=period(config().life);
  // Standalone callers can follow up only on text observed by this instance.
  // Never infer a local grant from restored state or a failed Worker request.
  const localCare=new WeakSet();
  let checking;
  function observe(e,s,care,rows=[e],material){
    state.evidence=now();
    if(cycles&&e.messageId&&!e.simulated&&(e.groupId||e.isOwner)){
      const items=rows.filter(row=>row.messageId&&!row.simulated&&(row.groupId||row.isOwner)).map(row=>{
        const text=String(row.text||'');
        // Keep an exact small source beyond the rolling session cache. Media,
        // quotes and clipped diary excerpts need the original Worker row.
        const complete=text.length>0&&text.length<=180&&!row.textTruncated&&!row.hasAttachment&&!row.replyToId&&
          !row.quote&&!row.poke&&!row.forwardText&&!row.forwardTail&&!row.images?.length&&!row.audioRefs?.length&&
          !row.links?.length&&!row.files?.length&&!row.videos?.length;
        return {id:'qq:'+row.roomKey+':'+row.messageId,at:now(),sourceAt:row.timestamp,selfId:row.selfId,
          bindingId:s.bindingId,botId:s.botId,text:text.slice(0,180),
          ...(complete?{organizerSource:{senderId:row.senderId,isOwner:row.isOwner===true,
            label:inbound().speakerLabel(row.senderName),
            ...(row===material?.row?{omitMemory:!material.memory,omitExperience:!material.experience,semantic:material.semantic}:{})}}:{})};
      });
      const ids=new Set(items.map(row=>row.id));
      state.events=[...(state.events||[]).filter(x=>!ids.has(x.id)&&now()-x.at<14*86400000),...items].slice(-400);
      if(items.some(item=>item.organizerSource))organize();
    }
    if(!e.groupId && e.isOwner && s.runId && s.lane?.routeKey==='qq:dm:'+e.senderId){
      if(!cycles&&care&&!care.id&&!care.scope&&!care.kind&&!e.simulated&&!e.quote&&!e.forwardText&&!e.forwardTail&&
        e.messageId&&care.source===e.messageId&&care.topic&&e.text?.includes(care.topic)&&e.roomKey==='private:'+e.senderId){
        care=Object.freeze({...care});localCare.add(care);
      }
      const key=keyFor(e,s);
      const old=state.rooms[key]||{};
      state.rooms[key]={...old,senderId:e.senderId,selfId:e.selfId,bindingId:s.bindingId,botId:s.botId,
        proof:{taskId:s.taskId,runId:s.runId,lane:s.lane},active:now(),unanswered:0,pending:false,care,due:care?.due??now()+86400000};
    }
    void save().catch(trace);
  }
  function diaryEntries(evidence){
    const c=config(),rooms=new Map();
    return evidence.filter(event=>{
      const room=eventRoom(event.id),source=event.organizerSource;
      if(!room||!source||source.omitExperience||source.senderId===event.selfId||!event.text.trim()||!allowDiarySource(room,event))return false;
      return room.startsWith('group:')||source.isOwner===true&&c.allowOwnerPrivate&&
        room==='private:'+source.senderId&&c.ownerUins.includes(source.senderId);
    }).slice(-6).map(event=>{
      const room=eventRoom(event.id), source=event.organizerSource;
      const group=room.startsWith('group:');
      if(!rooms.has(room))rooms.set(room,{number:[...rooms.keys()].filter(k=>k.startsWith('group:')).length+1,people:new Map()});
      const {number,people}=rooms.get(room);
      if(!people.has(source.senderId))people.set(source.senderId,people.size+1);
      const owner=source.isOwner===true&&c.ownerUins.includes(source.senderId);
      const label=inbound().speakerLabel(source.label);
      const speaker=(owner?'主人':'群友')+' '+people.get(source.senderId)+(label?'（昵称：'+label+'）':'');
      const text=inbound().redactGroupInput(event.text).replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu,' ').trim().toWellFormed();
      return {id:event.id,line:(group?'群聊 '+number:'主人私聊')+' · '+speaker+'：「'+text+'」'};
    });
  }
  function cancel(e,s){
    if(e.groupId||!e.isOwner) return;
    for(const row of Object.values(state.rooms)){
      if(row.selfId===e.selfId&&row.bindingId===s.bindingId&&row.botId===s.botId&&row.senderId===e.senderId) delete row.care;
    }
  }
  async function stopCare(scope,operation='resolved',selected){
    for(const row of Object.values(state.rooms)){
      if(row.selfId!==scope.selfId||row.bindingId!==scope.bindingId||row.botId!==scope.botId||
         'private:'+row.senderId!==scope.roomKey||!row.care||selected&&row.care.id!==selected.id) continue;
      const care=row.care;
      delete row.care;
      if(!selected&&care.id&&['open','reserved','sent','paused'].includes(care.state)){
        try{await transition(rpc,care,operation);}catch(err){trace(err);}
      }
    }
    await save();
    if(selected)return transition(rpc,{...selected,scope},operation);
  }
  function summary(){
    const pausedSessions=Object.values(state.rooms).filter(r=>r.unanswered>=2).length;
    return {lastHeartbeatAt:state.last,nextHeartbeatAt:state.next,backoffStatus:{pausedSessions,summary:pausedSessions?'已暂停未回应的会话':'按会话控制主动联系频率'}};
  }
  async function flushDiscoveryReleases(){
    for(const id of state.discoveryReleases||[]){
      try{
        await rpc('life/update_discovery',{id,status:'pending',expectedStatus:'reserved'});
        const remaining=state.discoveryReleases.filter(value=>value!==id);
        state.discoveryReleases=remaining;
        await save();
      }catch(err){trace(err);return false;}
    }
    return true;
  }
  async function releaseDiscovery(row,id){
    row.pending=false;
    state.discoveryReleases=[...new Set([...(state.discoveryReleases||[]),id])];
    await save().catch(trace);
    await flushDiscoveryReleases();
  }
  async function shareDiscovery(time,settings){
    if(!settings.forageEnabled||!config().allowOwnerPrivate) return;
    const authorized=row=>config().allowOwnerPrivate&&config().ownerUins?.includes(row.senderId)&&
      ((!cycles&&!row.proof)||(row.proof?.runId&&row.proof.lane?.routeKey==='qq:dm:'+row.senderId));
    const targets=Object.entries(state.rooms).filter(([,row])=>authorized(row)&&!row.pending&&canContact(row,settings,time));
    if(targets.length!==1) return;
    const [[key,row]]=targets;
    const {state:life}=await rpc('life/snapshot');
    const discovery=life.discoveries?.find(item=>item.source==='web'&&item.status==='pending'&&item.score>=7&&
      item.sourceUrl&&life.feedUrls?.some(url=>url.split('#')[0]===item.sourceUrl));
    if(!discovery||state.rooms[key]!==row||!canContact(row,config().life,now())) return;
    let text;
    try{text=publicText('看到「'+discovery.title+'」，原文提到：'+discovery.summary,360);}catch{return;}
    const claimed=await rpc('life/update_discovery',{id:discovery.id,status:'reserved',expectedStatus:'pending'});
    if(!claimed.applied) return;
    const eligible=()=>state.rooms[key]===row && authorized(row) && config().life.forageEnabled && canContact(row,config().life,now());
    let contacting=false,receipts;
    try{
      if(eligible()){
        row.pending=true;await save();
        if(eligible()){
          contacting=true;
          receipts=await contact(row,text);
        }
      }
    }catch(err){
      if(!contacting||err.notSent===true) await releaseDiscovery(row,discovery.id);
      trace(err);
      return;
    }
    if(!contacting){await releaseDiscovery(row,discovery.id);return;}
    if(!receipts?.length||!receipts.every(receipt=>receipt.ok&&receipt.partsSent)) return;
    if(state.rooms[key]===row){
      const day=Math.floor((now()+28800000)/86400000);
      row.pending=false;row.count=(row.day===day?row.count:0)+1;row.day=day;row.last=now();row.unanswered++;
      await save();
    }
    await rpc('life/update_discovery',{id:discovery.id,status:'shared',expectedStatus:'reserved'});
  }

  async function pulse(manual,live=()=>{}){
    const time=now(),settings=config().life;
    if(!settings.enabled) return {skipped:true};
    const interval=period(settings),local=new Date(time+28800000),date=local.toISOString().slice(0,10);
    if(state.period!==interval){state.next=(state.last||time)+interval;state.period=interval;await save();}
    const daily=!cycles&&local.getUTCHours()>=settings.diaryHour;
    const diaryDue=daily&&settings.diaryEnabled&&state.diaryDate!==date&&state.diaryChecked!==date;
    const reviewDue=daily&&settings.reflectionEnabled&&state.reviewDate!==date;
    const regular=manual||time>=state.next;
    if(!regular&&!diaryDue&&!reviewDue) return {skipped:true};
    if(!await flushDiscoveryReleases()) return {skipped:true};
    const fresh=state.evidence>(state.last||0);
    if(regular){state.last=time;state.next=time+interval;await save();}
    if(reviewDue&&reflect){
      try{await reflect(time,settings);state.reviewDate=date;await save();}catch(error){trace(error);}
    }
    const due=Object.entries(state.rooms).filter(([,r])=>!r.pending && r.care && r.care.expires>time && r.due<=time && canContact(r,settings,time));
    const arcs=await rpc('life/read_arcs');
    const reminders=(arcs.items||[]).filter(a=>a.status==='active' && a.dueAt<=time && a.dueAt>(state.reminded||0));
    if(!fresh && !due.length && !reminders.length&&!diaryDue){if(regular) await shareDiscovery(time,settings);return {skipped:true};}
    await rpc('life/decay_affect');
    const events=await rpc('memory/timeline',{filter:'event',limit:100});
    if(!fresh&&!due.length&&!reminders.length&&diaryDue&&!(events.items||[]).some(x=>['public','group'].includes(x.visibility)&&Math.floor(((x.at||x.updatedAt||0)+28800000)/86400000)===Math.floor((time+28800000)/86400000))){
      state.diaryChecked=date;await save();return {skipped:true};
    }
    const result=await decide({events:(events.items||[]).filter(x=>(x.visibility==='group'||x.visibility==='public') && Math.floor(((x.at||x.updatedAt||0)+28800000)/86400000)===Math.floor((time+28800000)/86400000)).map(x=>x.content?.slice(0,200)),
      reminders:reminders.map(a=>a.title),due:due.length>0});
    if(reminders.length) state.reminded=time;
    if(diaryDue) state.diaryChecked=date;
    if(!cycles&&writeStandaloneDiary&&settings.diaryEnabled && typeof result.diary==='string' && result.diary.trim() && state.diaryDate!==date && new Date(time+28800000).getUTCHours()>=settings.diaryHour){
      await writeStandaloneDiary({date,kind:'self',content:result.diary.slice(0,1400)});state.diaryDate=date;
    }
    // A private follow-up is composed without material from other conversations.
    for(const [key,row] of due){
      if(state.rooms[key]!==row) continue;
      const care=row.care;
      if(!care||!row.proof?.runId||row.proof.lane?.routeKey!=='qq:dm:'+row.senderId) continue;
      if(care.kind==='confide')continue;
      if(cycles&&!care.liveOrigin)continue;
      const local=localCare.has(care);
      const authorized=()=>!local||config().allowOwnerPrivate&&config().ownerUins?.includes(row.senderId);
      if(!authorized())continue;
      if(!local){
        if(!care.id||!care.scope||care.scope.selfId!==row.selfId||care.scope.bindingId!==row.bindingId||
          care.scope.botId!==row.botId||care.scope.roomKey!=='private:'+row.senderId) continue;
        const {items}=await rpc('care/due',{scope:care.scope,now:time,limit:100});
        if(!items.some(x=>x.id===care.id&&x.state==='open'&&x.revision===care.revision&&x.source.visibility==='private'&&x.source.eventId==='qq:'+care.scope.roomKey+':'+care.source)) continue;
      }
      const draft=await decide({privateFollowUp:true,topic:care.topic,previousAttempts:row.unanswered});
      if(/哄我|安慰我|必须|快回|怎么不回|不理我|陪我|都是你|你害|你让|你应该|讨厌你|你欠/.test(draft.text)) continue;
      if(typeof draft.text!=='string'||!draft.text.trim()||state.rooms[key]!==row||row.care!==care||!canContact(row,config().life,now())) continue;
      const day=Math.floor((time+28800000)/86400000);
      const reserved=local?null:await transition(rpc,care,'reserved');
      if(reserved)Object.assign(care,{revision:reserved.revision,state:reserved.state});
      const release=async()=>{
        if(local){row.pending=false;await save();return;}
        const target=care.expires<=now()?'expired':state.rooms[key]===row&&row.care===care?'open':'paused';
        const updated=await transition(rpc,reserved,target);
        Object.assign(care,{revision:updated.revision,state:updated.state});
        row.pending=false;await save();
      };
      row.pending=true;await save();
      if(state.rooms[key]!==row || row.care!==care || !authorized() || row.care.expires<=now() || !canContact(row,config().life,now())){
        await release();continue;
      }
      try{
        live();const receipts=await contact(row,draft.text.trim().slice(0,140));
        const receiptId=receipts?.[0]?.messageIds?.[0]??receipts?.[0]?.messageId;
        if(!receipts?.length||!receipts.every(r=>r.ok&&r.partsSent)) continue;
        if(reserved){
          if(!receiptId)continue;
          const sent=await transition(rpc,reserved,'sent',{receiptId:String(receiptId)});
          Object.assign(care,{revision:sent.revision,state:sent.state});
        }
        if(state.rooms[key]!==row) continue;
        row.pending=false;row.count=(row.day===day?row.count:0)+1;row.day=day;row.last=time;
        row.unanswered++;row.due=time+interval;
        delete row.care;
      }catch(err){if(err.notSent===true) await release();trace(err);}
      await save();
    }
    await save();
    if(!due.length) await shareDiscovery(time,settings);
    if(fresh&&!reviewDue&&reflect) await reflect(time,settings);
    return summary();
  }
  async function scheduled(manual){
    const time=now(),settings=config().life;
    if(!cycles||!settings.enabled) return pulse(manual);
    const date=t=>new Date(t+28800000).toISOString().slice(0,10),today=date(time);
    const ready=new Date(time+28800000).getUTCHours()>=settings.diaryHour;
    const limit=ready?today:date(time-86400000);
    let used=false;
    const events=(slot,scope)=>(state.events||[]).filter(e=>date(e.at)===slot&&e.selfId===scope.selfId&&e.bindingId===scope.bindingId&&e.botId===scope.botId&&e.text);
    for(const kind of ['diary','review']){
      if(kind==='diary'?!settings.diaryEnabled:!settings.reflectionEnabled)continue;
      try{await cycles.daily(kind,limit,async(slot,live,c)=>{
        const evidence=events(slot,c.scope),evidenceIds=evidence.map(e=>e.id).slice(-32);
        if(!evidence.length)return {reason:'no_evidence'};
        if(kind==='review'){
          organize();
          await reflect(time,settings,{date:slot,replay:slot!==today,live,evidence});live();state.reviewDate=slot;
        }else{
          const read={day:slot,kind:'self'};
          const existing=(await cycles.diary(read)).diary;
          if(existing)return {evidenceIds,resultRef:'diary:'+slot};
          const entries=diaryEntries(evidence);
          if(!entries.length)return {reason:'no_evidence'};
          live();
          const text=['今天，我记下了几句在 QQ 听到的话。',...entries.map(row=>row.line)].join('\n');
          const sources=entries.map(row=>row.id);
          await cycles.diary({...read,expectedRevision:0,reason:'按原消息作者摘录',text},crypto.randomUUID(),sources,()=>{
            live();
            if(JSON.stringify(diaryEntries(events(slot,c.scope)))!==JSON.stringify(entries))throw Error('DIARY_SOURCES_CHANGED');
          });
          live();state.diaryDate=slot;used=slot===today;
          return {evidenceIds:sources};
        }
        return {evidenceIds};
      },(slot,scope)=>kind==='diary'?diaryEntries(events(slot,scope)).length>0:events(slot,scope).length>0);}catch(error){trace(error);}
    }
    const interval=period(settings);
    if(state.period!==interval){state.next=(state.last||time)+interval;state.period=interval;await save();}
    if(!manual&&time<state.next)return {skipped:true};
    const key=manual?'manual:'+time:String(Math.floor(time/interval)*interval);
    const response=await cycles.run('pulse',key,async(live,c)=>{
      organize();
      const evidence=events(today,c.scope);
      if(used&&!Object.values(state.rooms).some(r=>r.care&&r.due<=time)){
        state.last=time;state.next=time+interval;await save();
        return {value:summary(),evidenceIds:evidence.map(e=>e.id)};
      }
      const value=await pulse(manual,live);live();return {value,evidenceIds:evidence.map(e=>e.id)};
    });
    return response.value||{skipped:true};
  }
  function heartbeat(manual=false){return checking??=scheduled(manual).finally(()=>{checking=null;});}
  return {observe,heartbeat,summary,cancel,stopCare};
}
const api={createLife,canContact,keyFor};
if (typeof module !== 'undefined') module.exports = api;
else (globalThis.qqBridge ||= {})['companion-life'] = api;
})();
