import { useEffect, useState } from 'react';
import type { AppSnapshot, TraceItem } from '../types';
import { rpc } from '../lib/bridge';
import { formatClockTime } from '../lib/format';
import { MacButton, Pill, SectionTitle } from '../components/ui';
import { Dropdown } from '../components/Dropdown';

type Source = 'group' | 'private' | 'runtime';
const failures = [ ['', '全部记录'], ['all_errors', '全部异常'], ['timeout', '超时'], ['session', '会话与回执'],
  ['media', '表情读取'], ['error', '其他异常'] ] as const;
const phases = [ ['judgment','判断'], ['generation','生成'], ['fetch','取回'], ['delivery','回传'] ] as const;
const labels: Record<string, string> = {ok:'完成', error:'异常', retry:'重试', partial:'部分完成', skip:'跳过', timeout:'超时',
  reply:'准备回复', delivered:'已收到回执', invalid:'结果无效', ignore:'忽略', send:'发送', react:'反应'};

export function TraceView({snap}: {snap:AppSnapshot}) {
  const [source, setSource] = useState<Source>('group');
  const [groupId, setGroupId] = useState('');
  const [problem, setProblem] = useState('');
  const [reload, setReload] = useState(0);
  const [rows, setRows] = useState<TraceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setRows([]); setLoading(true); setFailed(false);
    rpc<{items:TraceItem[]}>('diagnostics.traces', {source, groupId:source==='group' && groupId || undefined, problem:problem || undefined, limit:80})
      .then(data => {if(current)setRows(data.items);})
      .catch(() => {if(current)setFailed(true);})
      .finally(() => {if(current)setLoading(false);});
    return () => {current=false;};
  }, [source,groupId,problem,reload]);
  return <section className="pb-5 flex flex-col gap-4" aria-label="判定轨迹">
    <SectionTitle title="判定轨迹" />
    <div className="flex flex-wrap items-center gap-2">
      <Dropdown<Source> label="消息来源" value={source}
        options={[{value:'group',label:'群聊'},{value:'private',label:'私聊'},{value:'runtime',label:'插件后台'}]}
        onChange={value=>{setRows([]);setGroupId('');setSource(value);}} />
      {source==='group' && <Dropdown label="群聊" value={groupId}
        options={[{value:'',label:'所有启用或保存的群'}, ...snap.groups
          .filter(group=>Object.hasOwn(snap.config.groupPolicies,group.groupId))
          .map(group=>({value:group.groupId,label:group.groupName}))]}
        onChange={value=>{setRows([]);setGroupId(value);}} />}
      <Dropdown label="异常类型" value={problem} options={failures.map(([value,label])=>({value,label}))}
        onChange={value=>{setRows([]);setProblem(value);}} />
      <MacButton size="sm" onClick={()=>setReload(value=>value+1)}>刷新</MacButton>
    </div>
    {loading || failed || !rows.length ? <p role="status" className="text-[var(--c-ink-2)] text-sm">
      {loading?'正在读取…':failed?'轨迹暂时无法读取':'该筛选下暂无轨迹'}</p> :
      <div className="mac-card px-3 divide-y divide-[var(--c-hairline)]">
        {rows.map((row,index)=><article key={row.id||index} className="py-3 flex flex-col gap-1.5 min-w-0">
          <div className="flex items-center flex-wrap gap-2 text-[12px] text-[var(--c-ink)]">
            <Pill tone={row.decision==='ok'?'green':row.decision==='error'||row.decision==='timeout'?'red':'neutral'}>{labels[row.decision]||row.decision}</Pill>
            <span className="break-words min-w-0">{row.summary||row.message||row.stage}</span>
            {row.groupId&&!groupId&&<span className="text-[var(--c-ink-2)] break-words">{snap.groups.find(group=>group.groupId===row.groupId)?.groupName||row.groupId}</span>}
            <span className="text-[var(--c-ink-2)] ml-auto tabular-nums">{formatClockTime(row.at??row.timestamp)}</span>
          </div>
          {row.reason&&<p className="text-[12px] text-[var(--c-ink-2)] break-words">{row.reason}</p>}
          {row.timing&&<dl className="grid grid-cols-3 gap-2 text-[12px] text-[var(--c-ink)]">
            {phases.map(([name,label])=><div key={name}><dt className="text-[var(--c-ink-2)]">{label}</dt>
              <dd className="tabular-nums">{row.timing?.[name]==null?'未知':`${row.timing[name]} ms`}</dd></div>)}
          </dl>}
        </article>)}
      </div>}
  </section>;
}
