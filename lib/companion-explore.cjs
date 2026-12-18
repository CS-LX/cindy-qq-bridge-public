(() => {
'use strict';
const clean=s=>typeof s==='string'?s.normalize('NFKC').replace(/\s+/gu,' ').trim():'';
async function hash(text){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
}
function allowed(url,p){
  try{const u=new URL(url);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&p.allowedHosts.includes(u.hostname)&&
    !/(?:^localhost$|\.local$|^\d+\.|:)/i.test(u.hostname)&&!/[?&](?:token|key|auth)=/i.test(u.search);}
  catch{return false;}
}
function topicFor(settings,events,day){
  const topics=(settings.interests||[]).map(clean).filter(t=>/^[\p{L}\p{N} ·-]{2,32}$/u.test(t)&&!/\d{5}|主人|私聊|密码|密钥|地址|账号|群号|手机号|住址|电话|邮箱|token|QQ/i.test(t));
  if(!topics.length) return;
  const hits=topics.filter(t=>events.some(e=>e.includes(t)));
  const candidates=hits.length?hits:topics;
  return candidates[Math.floor(Date.parse(day)/86400000)%candidates.length];
}
function createExplore({rpc,config,scope,cycles,search,assess,now=Date.now}){
  async function explore(day,events,live,context){
    const settings=config().life,p=settings.explore,topic=topicFor(settings,events,day);
    if(!topic||!p?.enabled||!p.allowedHosts?.length||!(p.dailyQueries>0&&p.dailyCostMicros>0)||!search) return {reason:'disabled'};
    const target=scope(),query=topic+' 最新作品与制作方法',queryHash=await hash(clean(query).toLowerCase()),topicId=await hash(topic);
    const maxCostMicros=Math.floor(p.dailyCostMicros/p.dailyQueries);
    if(!maxCostMicros)return {reason:'zero_budget'};
    live();
    const {reservationId}=await rpc('explore/reserve',{scope:target,topicId,queryHash,day,requestId:crypto.randomUUID(),maxCostMicros});
    let actualCostMicros=null,pages=[],finished=false;
    try{
      live();const result=await search({query,maxCostMicros,allowedHosts:p.allowedHosts,currency:p.currency,reservationId},context);
      if(!Number.isSafeInteger(result?.actualCostMicros)||result.actualCostMicros<0) throw Error('OUTCOME_UNKNOWN');
      actualCostMicros=result.actualCostMicros;
      if(actualCostMicros>maxCostMicros) throw Error('BUDGET_EXCEEDED');
      const addresses=[...new Set(result.urls.filter(u=>allowed(u,p)))].slice(0,Math.min(4,p.maxPagesPerQuery));
      for(const url of addresses){
        live();const page=await rpc('explore/fetch',{scope:target,reservationId,url});
        if(allowed(page.url,p)&&!pages.some(x=>x.hash===page.hash||x.url===page.url)) pages.push(page);
      }
      finished=true;
    }finally{
      const status=actualCostMicros===null?'unknown':finished?'ok':'failed';
      const {settled}=await rpc('explore/settle',{scope:target,reservationId,status,actualCostMicros});
      if(!settled&&finished) throw Error('OUTCOME_UNKNOWN');
    }
    if(!pages.length)return {reason:'no_evidence'};
    live();const answer=await assess({topic,pages:pages.map(({excerpt})=>excerpt)});
    const sources=pages.flatMap(({url,hash,fetchedAt,excerpt},i)=>{
      const quote=clean(answer.quotes?.[i]);
      return quote.length>=12&&quote.length<=240&&excerpt.includes(quote)?[{url,hash,fetchedAt,quote}]:[];
    });
    if(!sources.length||!clean(answer.claim))return {reason:'no_evidence'};
    const independent=new Set(sources.map(s=>new URL(s.url).hostname.split('.').slice(-2).join('.'))).size>=2;
    const status=answer.conflict===true?'disputed':independent&&answer.conflict===false&&answer.supported===true?'verified':'draft';
    const card={id:await hash(topicId+':'+clean(answer.claim)),topicId,title:topic,claim:clean(answer.claim).slice(0,400),sources,status,
      expiresAt:now()+7*86400000,visibility:'public'};
    live();await rpc('knowledge/put',{scope:target,requestId:crypto.randomUUID(),expectedRevision:0,card});
    return {resultRef:card.id,evidenceIds:sources.map(x=>x.hash)};
  }
  async function cards(text){
    const p=config().life.explore;
    if(!p?.enabled)return [];
    const {items}=await rpc('knowledge/list',{scope:scope(),status:'verified',limit:32});
    return items.filter(c=>c.status==='verified'&&c.visibility==='public'&&c.expiresAt>now()&&c.sources.length>=2&&
      c.sources.every(s=>allowed(s.url,p))&&text.includes(c.title)).slice(0,2).map(c=>({id:c.id,topic:c.title,claim:c.claim}));
  }
  return {explore,cards,tick:(date,events,identity)=>cycles.daily('explore',date,(slot,live)=>slot===date?explore(date,events,live,identity):{reason:'past_window'})};
}
const api={createExplore,hash,topicFor};
if(typeof module!=='undefined')module.exports=api;
else (globalThis.qqBridge||={})['companion-explore']=api;
})();
