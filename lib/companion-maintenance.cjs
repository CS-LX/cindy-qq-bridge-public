(() => {
'use strict';
const MINUTE=60000, SHANGHAI=8*3600000;
const inHours=(hour,start,end)=>start<=end?hour>=start&&hour<end:hour>=start||hour<end;

function feedUrl(value){
  if(typeof value!=='string') return;
  let url;
  try{url=new URL(value);}catch{return;}
  if(!['http:','https:'].includes(url.protocol)||url.username||url.password||
    [...url.searchParams.keys()].some(key=>/token|auth|key|sig|secret|pass|credential/iu.test(key))) return;
  url.hash='';
  return url.href;
}

function createMaintenance({config,rpc,cycles,model,clean,changed,now=Date.now,random=Math.random}){
  let busy,nextForage=0,nextNight=0;
  async function record(time,next,outcome){
    await rpc('life/update_state',{patch:{schedule:{nextForageAt:next,lastForageAt:time,lastForageOutcome:outcome}}});
    await rpc('trace/append',{roomKey:'runtime',kind:'life',stage:'forage',decision:outcome==='error'?'error':outcome==='foraged'?'ok':'skip',
      message:'公开内容查找已结束',meta:{outcome}}).catch(()=>{});
    changed();
  }
  async function forage(c,time,hour){
    const settings=c.life;
    const {state}=await rpc('life/snapshot');
    nextForage=state.schedule?.nextForageAt||0;
    if(nextForage>time) return;
    const min=Math.max(10,Math.min(1440,Math.max(settings.minWakeMinutes,settings.exploreMinMinutes||0,settings.exploreIntervalMinutes||0)));
    const max=Math.max(min,Math.min(1440,settings.maxWakeMinutes));
    const open=hour=>inHours(hour,settings.activeStartHour,settings.activeEndHour)&&!inHours(hour,settings.quietStartHour,settings.quietEndHour);
    const nextActive=after=>{
      const hour=new Date(after+SHANGHAI).getUTCHours();
      if(open(hour)) return after;
      for(let n=1;n<=24;n++) if(open((hour+n)%24)) return Math.floor(after/3600000)*3600000+n*3600000;
      return after+86400000;
    };
    const next=nextActive(time+Math.round(min+random()*(max-min))*MINUTE);
    if(!nextForage||!open(hour)){
      nextForage=next;
      await rpc('life/update_state',{patch:{schedule:{nextForageAt:next}}});
      return;
    }
    nextForage=next;
    const urls=[...new Set((state.feedUrls||[]).map(feedUrl).filter(Boolean))];
    if(!urls.length||random()<settings.slackOffProbability){
      await record(time,nextForage,urls.length?'slacked':'skipped');
      return;
    }
    const start=Math.floor(random()*urls.length);
    const selected=[...urls.slice(start),...urls.slice(0,start)].slice(0,2);
    try{
      const cards=[];
      for(const url of selected){
        try{
          const result=await rpc('media/fetch_link_preview',{url},7000);
          if(result?.ok!==true||!feedUrl(result.url)||typeof result.excerpt!=='string'||result.excerpt.trim().length<12) continue;
          const title=clean((result.title||new URL(result.url).hostname).slice(0,200),200);
          const excerpt=clean(result.excerpt.trim().slice(0,900),900);
          cards.push({sourceUrl:url,url:feedUrl(result.url),title,excerpt});
        }catch{}
      }
      if(!cards.length){await record(time,nextForage,'skipped');return;}
      if(config()!==c) return;
      const pick=await model({interests:settings.interests??state.interests??[],cards:cards.map(({title,excerpt})=>({title,excerpt}))});
      const selectedCard=Number.isInteger(pick?.index)?cards[pick.index]:undefined;
      const quote=typeof pick?.quote==='string'?pick.quote.trim():'';
      const score=pick?.score;
      if(config()!==c) return;
      if(!selectedCard||quote.length<12||quote.length>120||!selectedCard.excerpt.includes(quote)||
        !Number.isInteger(score)||score<7||score>10){await record(time,nextForage,'skipped');return;}
      const latest=await rpc('life/snapshot');
      if(config()!==c||!(latest.state.feedUrls||[]).map(feedUrl).includes(selectedCard.sourceUrl)) return;
      await rpc('life/add_discovery',{title:selectedCard.title,url:selectedCard.url,sourceUrl:selectedCard.sourceUrl,source:'web',summary:clean(quote,120),score});
      await record(time,nextForage,'foraged');
    }catch{
      if(config()!==c) return;
      nextForage=time+Math.max(min,15)*MINUTE;
      await record(time,nextForage,'error');
    }
  }
  async function tick(){
    if(busy) return;
    const c=config(),settings=c.life,time=now(),hour=new Date(time+SHANGHAI).getUTCHours();
    if(!settings.enabled) return;
    busy=true;
    try{
      if(settings.sleepConsolidationEnabled&&time>=nextNight){
        nextNight=time+MINUTE;
        try{
          const day=new Date(time+SHANGHAI).toISOString().slice(0,10);
          if(cycles&&hour<settings.sleepHour) {nextNight=time+(settings.sleepHour-hour)*3600000-new Date(time).getUTCMinutes()*MINUTE;}
          else {
          const result=cycles?(await cycles.run('sleep',day,async live=>{
            live();const value=await rpc('life/consolidate_night');
            return {value,evidenceIds:value.skipped?[]:['night:'+day]};
          })).value||{skipped:true,date:day}:await rpc('life/consolidate_night');
          if(result.date) {
            const nextDay=Math.floor((time+SHANGHAI)/86400000)*86400000+86400000-SHANGHAI;
            nextNight=nextDay+settings.sleepHour*3600000;
          }
          if(!result.skipped) changed();
          }
        }catch{
          await rpc('trace/append',{roomKey:'runtime',kind:'error',stage:'sleep_consolidation',decision:'error',message:'私密睡前归档写入失败，将重试'}).catch(()=>{});
        }
      }
      if(settings.forageEnabled&&time>=nextForage) await forage(c,time,hour);
    }finally{busy=false;}
  }
  function settingsChanged(){nextForage=nextNight=0;}
  return {tick,settingsChanged};
}
const api={createMaintenance,feedUrl};
if(typeof module!=='undefined') module.exports=api;
else (globalThis.qqBridge||={})['companion-maintenance']=api;
})();
