import { useEffect, useRef, useState } from 'react';
import type { AppConfig } from '../types';
import { MacButton, SectionTitle } from './ui';

export function PersonaSettings({config,save}:{
  config:AppConfig; save:(patch:Partial<AppConfig>,message:string)=>Promise<boolean>;
}) {
  const [shared,setShared]=useState(config.globalPersona??'');
  const [privateText,setPrivateText]=useState(config.systemPrompt??'');
  const [busy,setBusy]=useState(false);
  const [selection,setSelection]=useState('');
  const source=useRef<HTMLTextAreaElement>(null);
  useEffect(()=>setShared(config.globalPersona??''),[config.globalPersona]);
  useEffect(()=>{setPrivateText(config.systemPrompt??'');setSelection('');},[config.systemPrompt]);
  function captureSelection() {
    const field=source.current;
    setSelection(field?field.value.slice(field.selectionStart,field.selectionEnd).trim():'');
  }
  async function apply(patch:Partial<AppConfig>,message:string) {
    setBusy(true);
    try { await save(patch,message); }
    finally { setBusy(false); }
  }
  return <section>
    <SectionTitle title="伙伴人设"/>
    <div className="mac-inset-group p-4 space-y-4">
      <div className="space-y-2">
        <label htmlFor="global-persona" className="block font-medium">全局人设</label>
        <p className="text-[12px]">主人私聊、访客私聊和所有群共用。这里只写可以公开的性格、说话习惯和兴趣。</p>
        <textarea id="global-persona" rows={4} maxLength={4000} className="mac-input w-full resize-y" value={shared}
          onChange={event=>setShared(event.target.value)}/>
        <div className="flex flex-wrap gap-2">
          <MacButton size="sm" disabled={busy||shared===config.globalPersona}
            onClick={()=>void apply({globalPersona:shared},'全局人设已保存')}>保存全局人设</MacButton>
          <MacButton size="sm" disabled={busy} onClick={()=>void apply({globalPersona:''},'已恢复默认全局人设')}>恢复默认</MacButton>
        </div>
      </div>
      <div className="space-y-2">
        <label htmlFor="private-persona" className="block font-medium">主人私聊补充</label>
        <p className="text-[12px]">原有人设保存在这里。选中可以公开的一段，加入上方草稿，检查后再保存。</p>
        <textarea id="private-persona" rows={4} ref={source} className="mac-input w-full resize-y" value={privateText}
          onChange={event=>{setPrivateText(event.target.value);setSelection('');}} onSelect={captureSelection}/>
        <div className="flex flex-wrap gap-2">
          <MacButton size="sm" disabled={busy||privateText===config.systemPrompt}
            onClick={()=>void apply({systemPrompt:privateText},'主人私聊补充已保存')}>保存私聊补充</MacButton>
          <MacButton size="sm" disabled={!selection||shared.length+selection.length+2>4000}
            onClick={()=>{setShared(current=>[current.trim(),selection].filter(Boolean).join('\n\n'));setSelection('');}}>将选中内容加入全局草稿</MacButton>
        </div>
      </div>
    </div>
  </section>;
}
