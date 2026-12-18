import { useEffect, useState } from 'react';
import type { ExploreConfig } from '../types';
import { InsetRow, MacButton, MacSwitch } from './ui';

type Props = {value?:ExploreConfig; save:(next:ExploreConfig)=>Promise<boolean>; onToast:(text:string,tone?:'ok'|'err')=>void;};
const defaults: ExploreConfig = {enabled:false,dailyQueries:0,dailyCostMicros:0,currency:'CNY',allowedHosts:[],maxPagesPerQuery:4};

function formValue(settings:ExploreConfig) {
  return {enabled:settings.enabled,queries:String(settings.dailyQueries),cost:String(settings.dailyCostMicros),
    currency:settings.currency,hosts:settings.allowedHosts.join('\n'),pages:String(settings.maxPagesPerQuery)};
}

export function ExploreSettings({value,save,onToast}:Props) {
  const [draft,setDraft] = useState(()=>formValue(value??defaults));
  const [saving,setSaving] = useState(false);
  useEffect(()=>setDraft(formValue(value??defaults)),[value]);
  const edit = <K extends keyof typeof draft,>(field:K,next:(typeof draft)[K])=>setDraft(previous=>({...previous,[field]:next}));

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const dailyQueries = Number(draft.queries), dailyCostMicros=Number(draft.cost), maxPagesPerQuery=Number(draft.pages);
    const currency=draft.currency.trim().toUpperCase();
    const allowedHosts=[...new Set(draft.hosts.split(/[\s,，]+/u).map(value=>value.trim()).filter(Boolean))];
    if (![draft.queries,draft.cost,draft.pages].every(value=>/^\d+$/u.test(value))||
        ![dailyQueries,dailyCostMicros,maxPagesPerQuery].every(Number.isSafeInteger)||dailyQueries>100||
        maxPagesPerQuery<1||maxPagesPerQuery>4||!/^[A-Z]{3}$/u.test(currency)||allowedHosts.length>30) {
      onToast('请核对预算、币种和允许网页域名','err');
      return;
    }
    setSaving(true);
    try { await save({enabled:draft.enabled,dailyQueries,dailyCostMicros,currency,allowedHosts,maxPagesPerQuery}); }
    finally { setSaving(false); }
  }

  return <form onSubmit={event=>void submit(event)} className="mac-inset-group">
    <InsetRow label="开启公开探索" description="每日预算为 0 时暂停。只访问下方指定域名">
      <MacSwitch checked={draft.enabled} onChange={value=>edit('enabled',value)}/>
    </InsetRow>
    <InsetRow label="每日查询 / 每次页数" description="最多 100 次查询，每次 1–4 页">
      <div className="flex gap-2">
        <input aria-label="每日查询次数" inputMode="numeric" className="mac-input !w-20" value={draft.queries} onChange={e=>edit('queries',e.target.value)}/>
        <input aria-label="每次最多页数" inputMode="numeric" className="mac-input !w-20" value={draft.pages} onChange={e=>edit('pages',e.target.value)}/>
      </div>
    </InsetRow>
    <InsetRow label="每日支出预算" description="单位为币种的百万分之一">
      <div className="flex gap-2">
        <input aria-label="支出预算" inputMode="numeric" className="mac-input !w-28" value={draft.cost} onChange={e=>edit('cost',e.target.value)}/>
        <input aria-label="币种" maxLength={3} className="mac-input !w-16" value={draft.currency} onChange={e=>edit('currency',e.target.value)}/>
      </div>
    </InsetRow>
    <InsetRow label="允许访问的域名" description="每行填一个域名，最多 30 个">
      <textarea aria-label="允许访问的域名" rows={3} className="mac-input !w-64 max-w-full" value={draft.hosts} onChange={e=>edit('hosts',e.target.value)}/>
    </InsetRow>
    <InsetRow label="应用探索设置">
      <MacButton type="submit" size="sm" disabled={saving}>{saving?'正在保存':'保存'}</MacButton>
    </InsetRow>
  </form>;
}
