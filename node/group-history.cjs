'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHmac,randomBytes}=require('node:crypto');
const {atomicWrite,incompleteHistory}=require('./session-buffer.cjs');
const {scopeOf,fault}=require('./scoped-state.cjs');
const {redactGroupInput}=require('../lib/inbound.cjs');
const DAY=86400000, offset=28800000;
const fmt=value=>new Date(value+offset).toISOString().slice(0,19).replace('T',' ')+' 上海';
const normalize=value=>String(value||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,' ').trim();
const exact=(a,b)=>normalize(a)===normalize(b);
const text=value=>redactGroupInput(String(value??'')).replace(/\p{Cc}/gu,character=>character==='\n'?'\n':' ')
  .replace(/(?:[a-z]:[\\/]|file:\/\/|\/(?:home|Users|mnt|tmp)\/)[^\s，。]+/giu,'[本机路径已省略]').slice(0,1800);
const name=value=>String(value??'').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,80);
const labels=[
  ['fault','故障',/报错|崩溃|异常|打不开|失败|没收到/u],['request','需求',/能否|希望|需要|能不能|想要|请支持/u],
  ['suggestion','建议',/建议|可以试试|不如|最好/u],['disagreement','分歧',/不同意|反对|不认同|有分歧|我不建议/u],
  ['conclusion','发言者称已处理',/已解决|已修复|达成一致|结论是/u]
];
function period(args,now){
  const today=Math.floor((now+offset)/DAY)*DAY-offset;
  if(args.fromDay!==undefined||args.toDay!==undefined){
    const start=day(args.fromDay),end=day(args.toDay)+DAY;
    if(start>=end||end-start>7*DAY||start>now)throw fault('HISTORY_RANGE_INVALID');
    return [start,end];
  }
  const days={today:[today,today+DAY],yesterday:[today-DAY,today],week:[today-6*DAY,today+DAY]};
  if(args.period!==undefined&&!Object.hasOwn(days,args.period))throw fault('HISTORY_RANGE_INVALID');
  return days[args.period??'today'];
}
function day(value){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/u.test(value))throw fault('HISTORY_RANGE_INVALID');
  const normalized=Date.parse(value+'T00:00:00+08:00');
  if(!Number.isFinite(normalized)||new Date(normalized+offset).toISOString().slice(0,10)!==value)throw fault('HISTORY_RANGE_INVALID');
  return normalized;
}
function createHistory(root,{sessions,config,self,events,tickets=()=>[],now=Date.now}){
  let secret;
  function digest(value){
    if(!secret){
      const file=path.join(root,'group-history-key');
      try{secret=fs.readFileSync(file,'utf8');}catch{}
      if(!/^[a-f0-9]{64}$/u.test(secret||'')){
        secret=randomBytes(32).toString('hex');
        atomicWrite(file,secret,{durable:true});
      }
    }
    return createHmac('sha256',secret).update(JSON.stringify(value)).digest('hex').slice(0,32);
  }
  function read(input){
    const scope=scopeOf(input.scope),args=input.query;
    if(!scope.roomKey.startsWith('group:')||self()!==scope.selfId||
      !['mention','smart','observe'].includes(config().groupPolicies[scope.roomKey.slice(6)]?.mode))throw fault('PERMISSION_DENIED');
    if(!args||Object.keys(args).some(key=>!['op','member','period','fromDay','toDay','keyword','pr','limit','cursor','ref'].includes(key))||
      !['search','context','feedback'].includes(args.op))throw fault('HISTORY_QUERY_INVALID');
    for(const key of ['keyword','member','pr'])if(args[key]!==undefined&&(typeof args[key]!=='string'||!args[key].trim()||
       args[key].length>100||/[\p{Cc}\p{Cf}]/u.test(args[key])))throw fault('HISTORY_QUERY_INVALID');
    if(args.limit!==undefined&&(!Number.isSafeInteger(args.limit)||args.limit<1||args.limit>20))throw fault('HISTORY_QUERY_INVALID');
    if(args.pr!==undefined&&!/^(?:https:\/\/github\.com\/)?[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9]\d{0,8}$/u.test(args.pr))
      throw fault('HISTORY_QUERY_INVALID');
    if(args.op==='context'&&(!/^[a-f0-9]{32}$/u.test(args.ref||'')||Object.keys(args).some(key=>!['ref','op','limit'].includes(key))))throw fault('HISTORY_QUERY_INVALID');
    if(args.op!=='context'&&args.ref!==undefined||args.period!==undefined&&(args.fromDay!==undefined||args.toDay!==undefined))throw fault('HISTORY_QUERY_INVALID');
    const raw=sessions.rooms.get(scope.roomKey)?.messages??[];
    const scoped=events().filter(row=>row.selfId===scope.selfId&&row.bindingId===scope.bindingId&&row.botId===scope.botId&&row.id.startsWith('qq:'+scope.roomKey+':'));
    const known=new Map(scoped.map(row=>[row.id.split(':').at(-1),row]));
    const originals=raw.filter(row=>!row.simulated&&row.direction==='in'&&row.selfId===scope.selfId&&
      (row.historyBinding?row.historyBinding.bindingId===scope.bindingId&&row.historyBinding.botId===scope.botId:known.get(row.id)?.sourceAt===row.timestamp));
    const ids=new Set(originals.map(row=>row.id));
    const rows=[...originals,...raw.filter(row=>!row.simulated&&row.direction==='out'&&row.senderId===scope.selfId&&
      row.replyToId&&ids.has(row.replyToId))].filter(row=>!incompleteHistory(row)&&Number.isFinite(row.timestamp)&&row.timestamp>=now()-7*DAY&&row.timestamp<=now()+5000)
      .sort((a,b)=>a.timestamp-b.timestamp);
    const byId=new Map(rows.map(row=>[row.id,row]));
    const reference=row=>digest([scope,row.id,row.direction,row.timestamp]);
    const safeLink=value=>{
      try{const u=new URL(typeof value==='string'?value:value?.url);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&
        /^(?:github\.com|www\.github\.com)$/iu.test(u.hostname)&&!u.search&&!u.hash?u.href:undefined;}catch{}
    };
    const project=(row,withQuote=false)=>{
      const reply=byId.get(row.replyToId);
      const p={ref:reference(row),time:fmt(row.timestamp),at:row.timestamp,role:row.direction==='out'?'companion':
        row.isOwner&&config().ownerUins.includes(row.senderId)?'owner':'member',speaker:name(row.senderName),
        memberRole:['owner','admin','member'].includes(row.memberRole)?row.memberRole:undefined,
        text:text(row.text),textOmitted:text(row.text)!==row.text,
        forward:/\[合并转发/u.test(row.text||''),attachments:{images:row.images?.length||0,files:row.files?.length||0,
          videos:row.videos?.length||0,links:(row.links??[]).map(safeLink).filter(Boolean).slice(0,3)},
        mentions:(row.mentionIds??[]).slice(0,8).map(id=>({label:name(originals.findLast(m=>m.senderId===id)?.senderName)||'群成员',member:id}))};
      if(row.replyToId)p.reply=reply?{ref:reference(reply),speaker:name(reply.senderName),
        ...(withQuote?{text:text(reply.text),time:fmt(reply.timestamp)}:{})}:{status:'unavailable'};
      return p;
    };
    const coverage={source:'本机同账号、同绑定的有限会话缓存',complete:false,timezone:'Asia/Shanghai',
      firstAt:rows[0]?.timestamp??null,lastAt:rows.at(-1)?.timestamp??null,rows:rows.length,
      gaps:['接入前、缓存淘汰和断线可能缺页','清除、撤回或未经验证的来源不会返回']};
    if(args.op==='context'){
      const anchor=rows.find(row=>reference(row)===args.ref);
      if(!anchor)return {status:'source_missing',coverage,items:[]};
      const at=rows.indexOf(anchor),margin=Math.min(8,args.limit??4);
      const context=rows.slice(Math.max(0,at-margin),at+margin+1);
      const chain=[],seen=new Set([anchor.id]);
      for(let parent=byId.get(anchor.replyToId);parent&&chain.length<5&&!seen.has(parent.id);parent=byId.get(parent.replyToId)){
        seen.add(parent.id);chain.push(project(parent,true));
      }
      return {status:'ok',coverage,anchor:project(anchor,true),items:context.map(row=>project(row,true)),chain,
        participants:[...new Set(context.map(row=>name(row.senderName)).filter(Boolean))]};
    }
    const [from,to]=period(args,now());
    coverage.requestedFrom=fmt(from);coverage.requestedUntil=fmt(to);
    let member;
    if(args.member){
      const found=[...new Map(originals.filter(row=>row.senderId===args.member||exact(row.senderName,args.member))
        .map(row=>[row.senderId,row.senderName])).entries()];
      if(found.length!==1)return {status:found.length?'ambiguous_member':'member_missing',coverage,items:[],
        candidates:found.slice(0,10).map(([member,label])=>({member,label:name(label)}))};
      member=found[0][0];
    }
    const needle=normalize(args.keyword),pr=normalize(args.pr).replace(/^https:\/\/github\.com\//u,'');
    function relatesToPr(row){
      if(!pr)return true;
      const visited=new Set();
      for(let depth=0;row&&depth<6&&!visited.has(row.id);depth++){
        visited.add(row.id);
        const refs=normalize(row.text)+' '+(row.links??[]).map(safeLink).join(' ');
        const index=refs.indexOf(pr);
        if(index>=0&&!/[A-Za-z0-9_-]/u.test(refs[index-1]||'')&&!/[A-Za-z0-9_-]/u.test(refs[index+pr.length]||''))return true;
        row=byId.get(row.replyToId);
      }
      return false;
    }
    const matches=rows.filter(row=>row.timestamp>=from&&row.timestamp<to&&(!member||row.senderId===member)&&
      (!needle||normalize(row.text).includes(needle))&&relatesToPr(row));
    const groups=new Map();
    const work=args.op==='feedback'?new Map(tickets().filter(t=>t.selfId===scope.selfId&&t.bindingId===scope.bindingId&&
      t.botId===scope.botId&&'group:'+t.groupId===scope.roomKey).map(t=>[t.sourceMessageId,t])):new Map();
    if(args.op==='feedback')for(const row of matches){
      if(row.direction!=='in'||row.replyToId&&row.text==='')continue;
      const category=labels.find(([, ,pattern])=>pattern.test(row.text))??['discussion','讨论'];
      const subject=normalize(row.text).replace(/[\p{P}\p{Z}]/gu,'');
      if(!subject)continue;
      const key=category[0]+':'+subject,entry=groups.get(key)??{category:category[0],label:category[1],
        status:'unknown',inferred:true,count:0,evidence:[]};
      const ticket=work.get(row.id);
      if(ticket&&ticket.sources?.some(source=>source.messageId===row.id&&source.text===row.text)){
        if(['verified','delivered'].includes(ticket.status))entry.status='verified';
        else if(entry.status==='unknown'&&['pending_review','approved','in_progress','review_pending'].includes(ticket.status))entry.status='pending';
      }
      entry.count++;
      if(entry.evidence.length<4)entry.evidence.push(project(row,true));
      groups.set(key,entry);
    }
    const result=args.op==='feedback'?[...groups.values()].reverse():matches.reverse().map(row=>project(row,true));
    const limit=args.limit??10;
    const fingerprint=digest([scope,args.op,from,to,member,needle,pr,rows.map(reference)]);
    let start=0;
    if(args.cursor!==undefined){
      if(typeof args.cursor!=='string'||args.cursor.length>40)throw fault('HISTORY_QUERY_INVALID');
      const cursor=/^(\d{1,4})\.([a-f0-9]{32})$/u.exec(args.cursor);
      if(!cursor||cursor[2]!==digest([fingerprint,Number(cursor[1])]))return {status:'page_changed',coverage,items:[]};
      start=Number(cursor[1]);
    }
    const next=start+limit<result.length?start+limit:undefined;
    return {status:result.length?'ok':'no_result',coverage,items:result.slice(start,start+limit),
      nextCursor:next===undefined?null:next+'.'+digest([fingerprint,next])};
  }
  return {read};
}
module.exports={createHistory};
