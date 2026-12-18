import { useRef, useState } from 'react';
import { rpc } from '../lib/bridge';
import { Dropdown } from './Dropdown';
import { MacButton, SectionTitle } from './ui';

type RecordCard = {
  ref:string; time:string; role:'companion'|'owner'|'member'; memberRole?:string; speaker:string; text:string;
  forward:boolean; textOmitted?:boolean;
  reply?:{ref?:string;speaker?:string;text?:string;time?:string;status?:string};
  mentions?:{label:string;member:string}[];
  attachments:{images:number;files:number;videos:number;links:string[]};
};
type Feedback = {label:string;status:string;count:number;inferred:boolean;evidence:RecordCard[]};
type Page = {group?:{name:string};status:string;items:(RecordCard|Feedback)[];nextCursor?:string|null;chain?:RecordCard[];
  participants?:string[];anchor?:RecordCard;coverage?:{rows:number;firstAt:number|null;lastAt:number|null;gaps:string[]}};
const actions={search:'查原话',feedback:'整理反馈'};
const status:Record<string,string>={no_result:'这个范围没有匹配项。',source_missing:'消息已离开可查范围，可能已清理、撤回或过期。',
  page_changed:'会话缓存变化，请重新查询。',member_missing:'缓存中未找到该成员。',ambiguous_member:'存在同名成员，请按唯一标识查询。',
  group_missing:'当前群未开放可查记录。'};
const time=(value:number|null|undefined)=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'无';

function Card({row,onContext}:{row:RecordCard;onContext:(ref:string)=>void}) {
  return <article className="p-3 min-w-0 text-[12px] [overflow-wrap:anywhere] border-t border-[var(--c-hairline)]">
    <p className="flex flex-wrap gap-2"><strong>{row.speaker||'发言人未知'}</strong>
      <span>{row.role==='companion'?'小汐回复':row.role==='owner'?'已配置主人':row.memberRole==='admin'?'群管理员':
        row.memberRole==='owner'?'群主':'群成员'}</span><span>{row.time}</span></p>
    {row.reply&&<blockquote className="border-l-2 border-[var(--c-hairline)] pl-2 mt-1 whitespace-pre-wrap">
      {row.reply.status?'引用源不在当前缓存':`回复 ${row.reply.speaker??''} · ${row.reply.time??''}\n${row.reply.text??''}`}
    </blockquote>}
    <p className="whitespace-pre-wrap mt-1">{row.forward&&<span className="block font-semibold">合并转发 · 转发者与原作者分开</span>}
      {row.text||'无文字'}{row.textOmitted&&'…（预览省略）'}</p>
    {!!row.mentions?.length&&<p>明确 @ {row.mentions.map(item=>item.label).join('、')}</p>}
    <p className="mt-1">{[[row.attachments.images,'图片'],[row.attachments.files,'文件'],[row.attachments.videos,'视频']]
      .filter(([n])=>!!n).map(([n,label])=>n+' '+label).join(' · ')}</p>
    {row.attachments.links.map(link=><p key={link}>链接 · {link}</p>)}
    <div className="mt-1 flex flex-wrap gap-2">
      <MacButton size="sm" onClick={()=>onContext(row.ref)}>看前后文</MacButton>
      {row.reply?.ref&&<MacButton size="sm" onClick={()=>onContext(row.reply!.ref!)}>回看引用源</MacButton>}
    </div>
  </article>;
}
export function GroupHistory({group}:{group:string}) {
  const [expanded,setExpanded]=useState(false),[keyword,setKeyword]=useState(''),[member,setMember]=useState(''),[pr,setPr]=useState(''),
    [period,setPeriod]=useState('today'),[page,setPage]=useState<Page>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const last=useRef<Record<string,unknown>>({});
  async function read(query:Record<string,unknown>){
    setBusy(true);setError('');
    try{const result=await rpc<Page>('history.read',{group,...query});setPage(result);}
    catch(err){setPage(undefined);setError(err instanceof Error?err.message:'暂时无法查询');}
    finally{setBusy(false);}
  }
  function find(op:keyof typeof actions){
    const query={op,period,keyword:keyword.trim()||undefined,member:member.trim()||undefined,pr:pr.trim()||undefined,limit:8};
    last.current=query;void read(query);
  }
  const context=(ref:string)=>{if(!busy)void read({op:'context',ref});};
  return <section aria-label="群聊历史" className="mt-4">
    <SectionTitle title="群聊历史与反馈" subtitle="查询本机已授权缓存，限已配对的主人。"/>
    {!expanded?<MacButton size="sm" onClick={()=>setExpanded(true)}>打开群聊历史</MacButton>:
      <div className="mac-card min-w-0">
        <div className="flex flex-wrap gap-2 p-3">
          <Dropdown label="历史时间范围" value={period} disabled={busy} onChange={setPeriod}
            options={[{value:'today',label:'今天'},{value:'yesterday',label:'昨天'},{value:'week',label:'最近七天'}]}/>
          <input className="mac-input !w-40" aria-label="群历史关键词" placeholder="关键词" value={keyword} maxLength={100} onChange={e=>setKeyword(e.target.value)}/>
          <input className="mac-input !w-40" aria-label="群历史成员" placeholder="成员昵称或标识" value={member} maxLength={100} onChange={e=>setMember(e.target.value)}/>
          <input className="mac-input !w-48" aria-label="关联 PR" placeholder="owner/repo/pull/编号" value={pr} maxLength={100} onChange={e=>setPr(e.target.value)}/>
          <MacButton size="sm" disabled={busy} onClick={()=>find('search')}>{actions.search}</MacButton>
          <MacButton size="sm" disabled={busy} onClick={()=>find('feedback')}>{actions.feedback}</MacButton>
        </div>
        {error&&<p role="alert" className="p-3 text-[12px] break-words">{error}</p>}
        {page?.coverage&&<p className="px-3 text-[12px]">缓存 {page.coverage.rows} 条 · {time(page.coverage.firstAt)} 至 {time(page.coverage.lastAt)} · 上海时间。可能缺页。</p>}
        {page?.status&&status[page.status]&&<p className="p-3 text-[12px]">{status[page.status]}</p>}
        {page?.anchor&&<p className="px-3 text-[12px]">围绕 {page.anchor.speaker} · {page.anchor.time} · {page.participants?.join('、')}
          <MacButton size="sm" disabled={busy} onClick={()=>void read(last.current)}>返回检索</MacButton></p>}
        {page?.items.map((row,index)=>'evidence' in row?
          <details className="p-3 text-[12px]" key={index}><summary>{row.label} · {row.count} 条 · {row.status==='verified'?'有验收证据':row.status==='pending'?'工单待处理':'状态未知'}</summary>
            {row.evidence.map(evidence=><Card key={evidence.ref} row={evidence} onContext={context}/>)}</details>:
          <Card key={row.ref} row={row} onContext={context}/>)}
        {!!page?.chain?.length&&<details><summary className="p-3 text-[12px]">同群引用链</summary>
          {page.chain.map(row=><Card key={row.ref} row={row} onContext={context}/>)}</details>}
        {page?.nextCursor&&<div className="p-3"><MacButton size="sm" disabled={busy}
          onClick={()=>void read({...last.current,cursor:page.nextCursor})}>下一页</MacButton></div>}
      </div>}
  </section>;
}
