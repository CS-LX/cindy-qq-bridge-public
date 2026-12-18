import React, { useEffect, useState } from 'react';
import type { DecisionDirectory, EmotionClassification, EmotionDecisionModel } from '../types';
import { rpc } from '../lib/bridge';
import { modelDisplayName } from '../lib/format';
import { InsetRow, MacButton } from './ui';
import { Dropdown, type DropdownOption } from './Dropdown';

const directoryMessages: Record<string,string> = {
  permission_denied:'Cindy 尚未批准情感分类模型权限',
  unavailable:'本机决策模型目录没有可用选项',
  unsupported:'当前 Cindy 不支持决策模型接口',
  timeout:'读取决策模型目录超时',
  failed:'暂时无法读取决策模型目录',
  unknown:'目录暂不可用',
};

const outcomeMessages: Record<string,string> = {
  applied:'分类已写入',
  permission_denied:'权限未获批准，已沿用原判断',
  unavailable:'所选模型已不可用，已沿用原判断',
  unsupported:'宿主不支持所选能力，已沿用原判断',
  timeout:'决策模型目录读取超时，已沿用原判断',
  unknown:'模型执行结果未知，本条不会重提。已沿用原判断',
  mismatch:'宿主型号或来源与选择不符，已沿用原判断',
  uncertain:'分类置信度不足，已沿用原判断',
  invalid:'分类回执无效，已沿用原判断',
  failed:'分类失败，已沿用原判断',
  busy:'分类已达并发上限，已沿用原判断',
  source_unavailable:'无法核对入站原文，已沿用原判断',
};

const key = (value: EmotionDecisionModel) => JSON.stringify([value.providerId,value.model]);
async function providerNames(): Promise<Map<string,string>> {
  try {
    const response = await fetch('/agent-models', {signal:AbortSignal.timeout(2000)});
    if (!response.ok) return new Map();
    const data = await response.json();
    const names = new Map<string,string>();
    for (const row of Array.isArray(data?.models) ? data.models : []) {
      if (typeof row?.providerId !== 'string' || typeof row?.providerName !== 'string') continue;
      const label = modelDisplayName(row.providerName);
      if (label) names.set(row.providerId, label);
    }
    return names;
  } catch { return new Map(); }
}

function modelOptions(choices: DecisionDirectory['items'], names: Map<string,string>): DropdownOption<string>[] {
  const byName = new Map<string,string[]>();
  const providers = [...new Set(choices.map(row=>row.providerId))].sort();
  for (const providerId of providers) {
    const label = names.get(providerId) || (providerId === 'xd' ? 'Cindy 本机' : '其他供应商');
    const accounts = byName.get(label) || [];
    accounts.push(providerId);
    byName.set(label, accounts);
  }
  const groups = new Map<string,string>();
  for (const [label, accounts] of byName) {
    accounts.forEach((providerId, index) => groups.set(providerId, accounts.length > 1 ? `${label} · 账号 ${index + 1}` : label));
  }
  return choices.map(row=>({
    value:key(row), label:modelDisplayName(row.name, row.providerId) || modelDisplayName(row.model, row.providerId) || '未命名模型',
    group:groups.get(row.providerId),
    detail:row.mode==='llm_simulated'?'模拟决策':row.mode==='native'?'原生决策':'执行方式未知',
  }));
}

export function EmotionModelSetting({selected,latest,save}:{
  selected?: EmotionDecisionModel | null;
  latest?: EmotionClassification | null;
  save: (model: EmotionDecisionModel | null) => Promise<boolean>;
}) {
  const [catalog,setCatalog]=useState<DecisionDirectory | null>(null);
  const [names,setNames]=useState(() => new Map<string,string>());
  const [draft,setDraft]=useState('');
  const [busy,setBusy]=useState(false);
  const selectedKey=selected ? key(selected) : '';
  useEffect(()=>setDraft(selectedKey),[selectedKey]);

  async function load() {
    setBusy(true);
    try {
      const [directory, providers] = await Promise.all([rpc<DecisionDirectory>('emotion.models'), providerNames()]);
      setCatalog(directory);
      setNames(providers);
      if (directory.status === 'available') setDraft(previous =>
        directory.items.some(row=>key(row)===previous) ? previous : selectedKey);
    }
    catch { setCatalog({status:'failed',items:[]}); }
    finally { setBusy(false); }
  }

  async function persist(row: EmotionDecisionModel | null) {
    setBusy(true);
    try { await save(row ? {model:row.model,providerId:row.providerId} : null); }
    finally { setBusy(false); }
  }

  const choices=catalog?.items ?? [];
  const option=choices.find(row=>key(row)===draft);
  const options=modelOptions(choices,names);
  const saved=options.find(row=>row.value===selectedKey);
  const selectedLabel=saved?.label || (selected ? modelDisplayName(selected.model,selected.providerId) : '') || '未命名模型';
  const missing=!!selected&&catalog?.status==='available'&&!choices.some(row=>key(row)===selectedKey);
  const status=missing?'所选模型已不在本机目录，可重新选择或清除':
    catalog&&catalog.status!=='available'?directoryMessages[catalog.status]||'目录暂不可用':undefined;

  return <InsetRow label="情感分类模型" description="对符合条件的同轮文字合并判断接话、关系、表达、表情、记忆、经历、牵挂和工具意图。清除后沿用原判断。模拟决策可能增加用量。">
    <div className="flex w-full min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <MacButton size="sm" disabled={busy} onClick={()=>void load()}>{catalog?'刷新模型目录':'选择情感分类模型'}</MacButton>
        {selected&&<MacButton size="sm" disabled={busy} onClick={()=>void persist(null)}>清除</MacButton>}
      </div>
      {catalog?.status==='available'&&<div className="flex flex-wrap items-center gap-2">
        <Dropdown label="情感分类模型" className="flex-1 basis-48" search disabled={busy} value={draft}
          options={[{value:'',label:'选择本机决策模型'},
            ...(missing?[{value:selectedKey,label:selectedLabel+' · 已不可用',disabled:true}]:[]), ...options]}
          onChange={setDraft} />
        <MacButton size="sm" disabled={busy||!option||draft===selectedKey} onClick={()=>option&&void persist(option)}>保存</MacButton>
      </div>}
      <span className="text-[12px]">{selected ? ['已选 '+selectedLabel,saved?.group,saved?.detail].filter(Boolean).join(' · ') : '沿用原判断'}</span>
      {status&&<span role="status" className="text-[12px]">{status}</span>}
      {latest&&<span role="status" className="text-[12px]">
        {latest.status==='timeout'&&latest.outcomeUnknown?'分类超时，费用可能已产生，本条不会重提。已沿用原判断':
          outcomeMessages[latest.status]||'分类暂不可用'}
        {latest.receipt?.model&&(' · 宿主回执 '+modelDisplayName(latest.receipt.model,latest.receipt.providerId ?? undefined)+' · '+
          (options.find(row=>row.value===JSON.stringify([latest.receipt?.providerId,latest.receipt?.model]))?.group ||
           (latest.receipt.providerId ? '来源已记录' : '来源未核实')))}
      </span>}
    </div>
  </InsetRow>;
}
