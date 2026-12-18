import { useEffect, useState } from 'react';
import { rpc } from '../lib/bridge';
import type { AppSnapshot } from '../types';
import { Dropdown } from './Dropdown';
import { InsetRow, MacButton, SectionTitle } from './ui';

type Grant = {id:string;memberId:string;kind:'draw'|'search';expiresAt:number;active:boolean};

export function WorkGrants({ groups }: { groups: AppSnapshot['groups'] }) {
  const choices=groups.filter(row=>['mention','smart'].includes(row.policy?.mode ?? ''));
  const [groupId,setGroupId]=useState('');
  const [memberId,setMemberId]=useState('');
  const [kind,setKind]=useState<'draw'|'search'>('draw');
  const [days,setDays]=useState('7');
  const [result,setResult]=useState<{groupId:string;items:Grant[]}>();
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const selected=choices.some(group=>group.groupId===groupId)?groupId:'';
  const labels={draw:'画图',search:'公开搜索'};
  useEffect(()=>{
    if(!selected)return;
    let current=true;
    setNotice('');
    void rpc<{items:Grant[]}>('work_grants.list',{groupId:selected}).then(
      data=>{if(current)setResult({groupId:selected,items:data.items});},
      err=>{if(current)setNotice(err.message);},
    );
    return ()=>{current=false;};
  },[selected]);
  async function change(operation:'put'|'revoke',id?:string){
    setBusy(true);setNotice('');
    try{
      const payload=operation==='put'?{groupId:selected,memberId:memberId.trim(),kind,days:Number(days)}:{groupId:selected,id};
      const data=await rpc<{items:Grant[]}>('work_grants.'+operation,payload);
      setResult({groupId:selected,items:data.items});
      setNotice(operation==='put'?'授权已保存':'授权已收回');
      if(operation==='put')setMemberId('');
    }catch(err){setNotice(err instanceof Error?err.message:'未能更新授权');}
    finally{setBusy(false);}
  }
  return <section aria-label="群成员工具授权">
    <SectionTitle title="群成员工具授权" subtitle="默认逐项审核。按群与 QQ 号授权，实际执行仍受宿主权限约束。" />
    <div className="mac-inset-group">
      <InsetRow label="来源群" description="只有启用回复的群可以设置授权。">
        <Dropdown label="授权群聊" disabled={busy} value={selected}
          options={[{value:'',label:'选择群聊'},...choices.map(row=>({value:row.groupId,label:row.groupName}))]}
          onChange={setGroupId} />
      </InsetRow>
      {selected&&<>
        <InsetRow label="新授权" description="仅覆盖所选能力，不含管理或再次授权。">
          <div className="flex min-w-0 flex-wrap gap-2">
            <input className="mac-input !w-32" aria-label="成员 QQ 号" inputMode="numeric" maxLength={16}
              placeholder="成员 QQ 号" value={memberId} disabled={busy} onChange={event=>setMemberId(event.target.value)} />
            <Dropdown label="授予能力" value={kind} options={[{value:'draw',label:labels.draw},{value:'search',label:labels.search}]}
              disabled={busy} onChange={setKind} />
            <Dropdown label="授权有效期" value={days} options={[{value:'1',label:'1 天'},{value:'7',label:'7 天'},{value:'30',label:'30 天'}]}
              disabled={busy} onChange={setDays} />
            <MacButton size="sm" disabled={busy||!/^[1-9]\d{0,15}$/u.test(memberId.trim())}
              onClick={()=>void change('put')}>授予</MacButton>
          </div>
        </InsetRow>
        {result?.groupId===selected&&result.items.map(row=><InsetRow key={row.id} label={row.memberId+' · '+labels[row.kind]}
          description={(row.active?'到期':'已到期')+' '+new Date(row.expiresAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})}>
          <MacButton size="sm" disabled={busy} onClick={()=>void change('revoke',row.id)}>收回</MacButton>
        </InsetRow>)}
      </>}
      {notice&&<p className="px-3 py-2 text-[12px]" role="status">{notice}</p>}
    </div>
  </section>;
}
