import { useEffect, useId, useRef, useState } from 'react';
import { Megaphone } from 'lucide-react';
import catalog from '../../../releases.json';
import { rpc } from '../lib/bridge';
import { MacButton, Pill } from './ui';

const groups=['added','improved','fixed','limits'] as const;
const labels={added:'新增',improved:'优化',fixed:'修复',limits:'适用范围'};

export function ReleaseAnnouncements(){
  const [read,setRead]=useState<string[]>();
  const [selected,setSelected]=useState(catalog.current);
  const [showHistory,setShowHistory]=useState(false);
  const historyId=useId();
  const recent=catalog.entries.slice(0,3);
  const history=catalog.entries.slice(3);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const dialog=useRef<HTMLDialogElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const headline=useRef<HTMLHeadingElement>(null);
  const body=useRef<HTMLDivElement>(null);
  const initial=useRef<Promise<{autoOpen:boolean;read:string[]}>>(undefined);
  const entry=catalog.entries.find(row=>row.version===selected)??catalog.entries[0];
  const unread=read!==undefined&&!read.includes(catalog.current);

  function open(){
    setSelected(catalog.current);
    setShowHistory(false);
    if(dialog.current&&!dialog.current.open){
      dialog.current.showModal();
      headline.current?.focus();
    }
  }
  function close(){
    dialog.current?.close();
    trigger.current?.focus();
  }
  useEffect(()=>{
    let active=true;
    initial.current??=rpc<{autoOpen:boolean;read:string[]}>('releases.open',{version:catalog.current});
    initial.current
      .then(result=>{
        if(!active)return;
        setRead(result.read);
        if(result.autoOpen)open();
      }).catch(()=>{if(active)setError('已读状态暂时无法读取。');});
    return ()=>{active=false;};
  },[]);
  useEffect(()=>{body.current?.scrollTo(0,0);},[selected]);
  async function mark(){
    setSaving(true);setError('');
    try{
      const response=await rpc<{read:string[]}>('releases.read',{version:catalog.current,entry:entry.version});
      setRead(response.read);
    }catch{setError('已读状态未能保存，请重试。');}
    finally{setSaving(false);}
  }
  const versionButton=(row:(typeof catalog.entries)[number])=><button type="button" key={row.version} aria-pressed={row.version===selected}
    className="rounded-md border border-[var(--c-hairline)] px-2 py-1 text-[12px] hover:bg-[var(--c-blue-bg)] aria-pressed:bg-[var(--c-blue-bg)] focus-visible:outline-2 focus-visible:outline-[var(--c-blue)]"
    onClick={()=>setSelected(row.version)}>{row.version}</button>;
  return <>
    <button ref={trigger} type="button" onClick={open}
      className="flex items-center gap-1.5 rounded-md px-2 py-1 text-[12px] text-[var(--c-ink)] hover:bg-[var(--c-blue-bg)] focus-visible:outline-2 focus-visible:outline-[var(--c-blue)]">
      <Megaphone className="h-3.5 w-3.5" aria-hidden="true" />
      <span>更新公告</span>
      {unread&&<Pill tone="amber">未读</Pill>}
    </button>
    <dialog ref={dialog} aria-label="插件版本公告" className="fixed inset-0 m-auto w-[min(92vw,36rem)] max-h-[90vh] rounded-xl border border-[var(--c-hairline)] bg-[var(--c-base)] p-0 text-[var(--c-ink)] shadow-xl backdrop:bg-black/35"
      onCancel={event=>{event.preventDefault();close();}} onKeyDown={event=>{
        if(event.key==='Escape'&&!event.defaultPrevented){event.preventDefault();close();}
      }}>
      <div className="flex max-h-[90vh] min-w-0 flex-col">
        <header className="flex flex-wrap items-start justify-between gap-2 border-b border-[var(--c-hairline)] p-4">
          <div>
            <h2 ref={headline} tabIndex={-1} className="text-[16px] font-semibold">插件版本公告</h2>
            <p className="mt-1 text-[12px] text-[var(--c-ink-2)]">本机 {catalog.current}</p>
          </div>
          <MacButton size="sm" variant="ghost" onClick={close}>关闭公告</MacButton>
        </header>
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto p-4 text-[13px]">
          <nav aria-label="选择公告版本" className="flex flex-wrap items-center gap-1.5">
            {recent.map(versionButton)}
            {history.length>0&&<MacButton size="sm" variant="ghost" aria-expanded={showHistory} aria-controls={historyId}
              onClick={()=>setShowHistory(value=>!value)}>{showHistory?'收起历史版本':'展开历史版本'}</MacButton>}
          </nav>
          <div id={historyId} hidden={!showHistory} className="mt-2 max-h-28 overflow-y-auto">
            <div className="flex flex-wrap gap-1.5">{history.map(versionButton)}</div>
          </div>
          <h3 className="mt-3 font-semibold">{entry.version}</h3>
          <p className="mb-3 text-[12px] text-[var(--c-ink-2)]">{entry.previous?'相较 '+entry.previous:'首个独立公开源码快照'}</p>
          <p className="break-words">{entry.summary}</p>
          {groups.map(group=>entry[group].length>0&&<section key={group} className="mt-4">
            <h3 className="font-semibold">{labels[group]}</h3>
            <ul className="mt-1 list-disc space-y-1 pl-5">{entry[group].map(line=><li key={line} className="break-words">{line}</li>)}</ul>
          </section>)}
        </div>
        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--c-hairline)] p-3">
          {error&&<p role="alert" className="mr-auto text-[12px]">{error}</p>}
          <MacButton size="sm" variant="primary" disabled={saving||read?.includes(entry.version)} onClick={()=>void mark()}>
            {read?.includes(entry.version)?'已读':'标为已读'}
          </MacButton>
        </footer>
      </div>
    </dialog>
  </>;
}
