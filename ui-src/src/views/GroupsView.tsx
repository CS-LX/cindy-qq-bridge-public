import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GroupHistory } from '../components/GroupHistory';
import {
  AlertCircle,
  Archive,
  ArrowRight,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Eye,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  RotateCcw,
  Search,
} from 'lucide-react';
import type { AppConfig, AppSnapshot, GroupPolicy, GroupPolicyMode, NavTab, Page, RouteObservation } from '../types';
import { pickLocalModel, rpc, supportsRemoteRoutes } from '../lib/bridge';
import { formatModelName, formatRelativeTime, GROUP_MODE_META } from '../lib/format';
import { EmptyState, InsetRow, MacButton, MacSegmented, MacSwitch, Pill, QqAvatar, SectionTitle } from '../components/ui';
import { Dropdown } from '../components/Dropdown';

interface GroupsViewProps {
  snap: AppSnapshot;
  initialGroupId?: string | null;
  onPatchConfig: (patch: Partial<AppConfig>, toastMsg?: string) => Promise<boolean>;
  onRefresh: () => Promise<void>;
  onNavigate: (tab: NavTab) => void;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

function GroupRouteDiagnostics({groupId}: {groupId: string}) {
  const [page, setPage] = useState<Page<RouteObservation> | null>(null);
  const [purpose,setPurpose]=useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function fetchRoutes(cursor?: string) {
    const request = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const next = await rpc<Page<RouteObservation>>('routes.list', {groupId, purpose:purpose||undefined, limit:10, ...(cursor ? {cursor} : {})});
      if (request !== generation.current) return;
      setPage(previous => cursor && previous ? {...next,items:[...previous.items,...next.items]} : next);
    } catch (error) {
      if (request === generation.current) setError(error instanceof Error ? error.message : '群路由诊断读取失败');
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }
  return <div className="mac-inset-group">
    <InsetRow label="本群路由诊断" description="查看本群的请求、宿主回执及各阶段时间">
      <div className="flex min-w-0 flex-wrap gap-2">
        <Dropdown label="路由用途" value={purpose} options={[{value:'',label:'所有用途'},{value:'group',label:'正式聊天'},
          {value:'judge',label:'插话与社交判断'}]} onChange={value=>{generation.current++;setLoading(false);setPage(null);setPurpose(value);}} />
        <MacButton size="sm" disabled={loading} onClick={() => void fetchRoutes()}>读取</MacButton>
      </div>
    </InsetRow>
    {error && <p role="alert" className="p-3 text-[12px]">{error}</p>}
    {page && !page.items.length && <p className="p-3 text-[12px]">本群暂无路由回执</p>}
    {page?.items.map(row => (
      <div key={row.id} className="px-3 py-2 text-[12px] border-t border-[var(--c-hairline)]">
        <p className="font-semibold">{row.purpose==='judge'?'插话与社交判断':'正式聊天'} · {formatRelativeTime(row.at)}</p>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-1">
          <div className="min-w-0"><dt>请求</dt><dd className="break-words">{!row.requested?'未指定':
            typeof row.requested==='string'?row.requested:`${row.requested.model??'型号未明确'} · ${row.requested.providerId??'来源未明确'}`}</dd></div>
          <div className="min-w-0"><dt>实际 · {row.source==='run'?'宿主运行':row.source==='response'?'宿主响应':'无宿主回执'}</dt>
            <dd className="break-words">{row.actual.model??'型号未返回'} · {row.actual.providerId??'来源未返回'}</dd></div>
        </dl>
        <p className="mt-1 break-words">{row.verification==='matched'?'路由一致':row.verification==='mismatch'?'路由不一致':'路由未验证'}
          {' · '}{({ok:'完成',timeout:'超时',error:'异常',unsupported:'宿主未采用指定路由',unverified:'回执字段不足',degraded:'已降级'})[row.status]}
          {row.fallbackReason&&' · '+row.fallbackReason}</p>
        <p className="mt-1 break-words">总耗时 {row.latencyMs==null?'—':row.latencyMs+' ms'} · {([
          ['queue','排队'],['context','上下文'],['generation','生成'],['fetch','取回'],['delivery','回发']
        ] as const).map(([phase,label])=>label+' '+(row.stages?.[phase]==null?'—':row.stages[phase]+' ms')).join(' · ')}</p>
      </div>
    ))}
    {page?.nextCursor && <div className="p-3"><MacButton size="sm" disabled={loading} onClick={() => void fetchRoutes(page.nextCursor!)}>加载更多</MacButton></div>}
  </div>;
}

export function GroupsView({
  snap,
  initialGroupId,
  onPatchConfig,
  onRefresh,
  onNavigate,
  onToast,
}: GroupsViewProps) {
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(initialGroupId || snap.groups[0]?.groupId || '');
  const [savingLane, setSavingLane] = useState(false);
  const modelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (initialGroupId) setSelectedId(initialGroupId);
  }, [initialGroupId]);

  const filteredGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return snap.groups.filter((g) => !q || g.groupName.toLowerCase().includes(q) || g.groupId.includes(q));
  }, [snap.groups, search]);

  useEffect(() => {
    if (!selectedId && snap.groups.length > 0) setSelectedId(snap.groups[0].groupId);
  }, [selectedId, snap.groups]);

  const selectedGroup = snap.groups.find((g) => g.groupId === selectedId) || filteredGroups[0] || null;

  const policy: GroupPolicy = useMemo(() => {
    if (!selectedGroup) return { mode: 'ignore' };
    return snap.config.groupPolicies[selectedGroup.groupId] || selectedGroup.policy || { mode: 'ignore', memoryScope: 'group' };
  }, [selectedGroup, snap.config.groupPolicies]);

  const lane = useMemo(() => {
    if (!selectedGroup) return null;
    return selectedGroup.lane || snap.lanes.find((l) => l.routeKey === `qq:group:${selectedGroup.groupId}`) || null;
  }, [selectedGroup, snap.lanes]);

  const updatePolicy = async (partial: Partial<GroupPolicy>, toastMsg?: string): Promise<boolean> => {
    if (!selectedGroup) return false;
    const nextPolicy: GroupPolicy = {
      ...policy,
      ...partial,
      label: partial.label ?? policy.label ?? selectedGroup.groupName,
    };
    return onPatchConfig(
      { groupPolicies: { ...snap.config.groupPolicies, [selectedGroup.groupId]: nextPolicy } },
      toastMsg || '群配置已更新',
    );
  };

  const handlePickGroupModel = async (clear=false) => {
    if (!selectedGroup) return;
    setSavingLane(true);
    try {
      const res = clear?{ok:true,cleared:true,route:null}:
        await pickLocalModel(modelBtnRef.current, policy.modelRoute, '跟随默认模型', supportsRemoteRoutes(snap,'im'));
      if (!res.ok) { onToast('已取消选择模型'); return; }
      const nextRoute = res.cleared ? null : res.route || null;
      if (lane) {
        await rpc('native.set_lane_model', {
          botId: lane.botId,
          routeKey: lane.routeKey,
          route: nextRoute || 'plugin-default',
          expectedConfigVersion: snap.configVersion,
        });
        await onRefresh();
        onToast(nextRoute ? '已更新并同步群模型' : '已恢复跟随默认模型');
      } else {
        await updatePolicy({modelRoute:nextRoute}, nextRoute ? '已更新群模型' : '已恢复跟随默认模型');
      }
    } catch (err: any) {
      if (err?.code === 'CONFIG_VERSION_CONFLICT') {
        await onRefresh().catch(() => {});
        onToast('配置刚在别处更新，请重试', 'err');
      } else onToast(err?.message || '设置群模型失败', 'err');
    } finally {
      setSavingLane(false);
    }
  };

  const handleLaneAction = async (kind: 'reset' | 'archive' | 'open') => {
    if (!lane) return;
    setSavingLane(true);
    try {
      if (kind === 'open') {
        await rpc('native.open_lane', { sessionId: lane.sessionId });
        onToast('已在 Cindy 打开该群会话');
      } else if (kind === 'reset') {
        await rpc('native.reset_lane', { botId: lane.botId, routeKey: lane.routeKey });
        await onRefresh();
        onToast('已重置该群对话，旧排队和等待已清理');
      } else {
        await rpc('native.archive_lane', { botId: lane.botId, routeKey: lane.routeKey });
        await onRefresh();
        onToast('已归档该群会话，新消息到来时自动恢复');
      }
    } catch (err: any) {
      onToast(err?.message || '会话操作失败', 'err');
    } finally {
      setSavingLane(false);
    }
  };

  const voiceCfg = policy.voice || {
    enabled: Boolean(snap.config.voiceDefaults?.enabledByDefault),
    maxChars: snap.config.voiceDefaults?.maxChars ?? 240,
    dailyLimit: snap.config.voiceDefaults?.dailyLimit ?? 12,
    cooldownSec: snap.config.voiceDefaults?.cooldownSec ?? 45,
  };

  return (
    <div className="animate-view flex h-full min-h-0 flex-col gap-3 md:flex-row md:gap-5">
      {/* Left Master Group List */}
      <div className="w-full h-32 shrink-0 flex flex-col gap-3 min-h-0 md:w-[260px] md:h-auto">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--c-ink-3)]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索群名或群号"
            className="mac-input !pl-8 !py-1.5 !text-[12.5px] !rounded-[11px]"
          />
        </div>

        <div className="mac-card flex-1 min-h-0 overflow-y-auto p-2 flex flex-col gap-1">
          {filteredGroups.length === 0 ? (
            <EmptyState icon={<MessageSquare className="h-5 w-5" />} title="没有匹配的群" description="连接 QQ 后会自动同步已加入的群聊列表。" />
          ) : (
            filteredGroups.map((g) => {
              const gp = snap.config.groupPolicies[g.groupId] || g.policy || { mode: 'ignore' as GroupPolicyMode };
              const meta = GROUP_MODE_META[gp.mode || 'ignore'];
              const active = selectedGroup?.groupId === g.groupId;
              return (
                <button
                  key={g.groupId}
                  type="button"
                  onClick={() => setSelectedId(g.groupId)}
                  className="w-full flex items-center gap-2.5 rounded-[11px] px-2.5 py-2 text-left transition-all cursor-pointer border"
                  style={{
                    background: active ? 'var(--c-blue-bg)' : 'transparent',
                    borderColor: active ? 'color-mix(in srgb, var(--c-blue) 36%, transparent)' : 'transparent',
                    color: 'var(--c-ink)',
                  }}
                >
                  <QqAvatar
                    groupId={g.groupId}
                    label={g.groupName || '群'}
                    seed={g.groupId}
                    className="h-9 w-9 rounded-[10px] text-[13px]"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[12.5px] font-medium truncate">{g.groupName}</span>
                      {g.blockReason && gp.mode !== 'ignore' ? (
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--c-amber)' }} />
                      ) : null}
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-1 text-[11px]">
                      <span className="inline-flex items-center gap-1.5" style={{ color: active ? 'var(--c-ink-2)' : 'var(--c-ink-3)' }}>
                        <span className="h-1.5 w-1.5 rounded-full" style={{ background: meta.dot }} />
                        {meta.label}
                      </span>
                      <span style={{ color: active ? 'var(--c-ink-2)' : 'var(--c-ink-3)' }}>
                        {g.todayMessages ? `今日 ${g.todayMessages}` : formatRelativeTime(g.lastActiveAt)}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right Detail Inspector */}
      <div className="flex-1 min-w-0 min-h-0 overflow-y-auto pr-1 pb-10 flex flex-col gap-5">
        {!selectedGroup ? (
          <div className="mac-card p-10">
            <EmptyState
              icon={<MessageSquare className="h-6 w-6" style={{ color: 'var(--c-blue)' }} />}
              title="从左侧选择一个 QQ 群"
              description="选中后可一站式管理参与策略、模型生效状态、受控短语音与本群公开工作板。"
            />
          </div>
        ) : (
          <>
            <div className="mac-card p-4 flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <QqAvatar
                    groupId={selectedGroup.groupId}
                    label={selectedGroup.groupName || '群'}
                    seed={selectedGroup.groupId}
                    className="h-11 w-11 rounded-[13px] text-[16px]"
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h2 className="m-0 text-[16px] font-semibold tracking-[-0.015em] text-[var(--c-ink)] truncate">
                        {selectedGroup.groupName}
                      </h2>
                      <Pill tone={GROUP_MODE_META[policy.mode].tone} dot>
                        {GROUP_MODE_META[policy.mode].label}
                      </Pill>
                    </div>
                    <div className="mt-0.5 text-[11.5px] text-[var(--c-ink-3)] selectable">
                      群号 {selectedGroup.groupId}
                      {selectedGroup.memberCount ? ` · ${selectedGroup.memberCount} 人` : ''}
                      {selectedGroup.lastActiveAt ? ` · 最近活跃 ${formatRelativeTime(selectedGroup.lastActiveAt)}` : ''}
                    </div>
                  </div>
                </div>

                {lane ? (
                  <div className="flex items-center gap-1.5">
                    <MacButton variant="secondary" size="sm" disabled={savingLane} onClick={() => void handleLaneAction('open')}>
                      <ExternalLink className="h-3.5 w-3.5" /> 打开会话
                    </MacButton>
                    <MacButton variant="ghost" size="sm" disabled={savingLane} onClick={() => void handleLaneAction('reset')}>
                      <RotateCcw className="h-3.5 w-3.5" /> 重置
                    </MacButton>
                    <MacButton variant="ghost" size="sm" disabled={savingLane} onClick={() => void handleLaneAction('archive')}>
                      <Archive className="h-3.5 w-3.5" /> 归档
                    </MacButton>
                  </div>
                ) : null}
              </div>

              <div
                className="flex items-center gap-2.5 rounded-[11px] px-3 py-2 text-[12px]"
                style={{
                  background: selectedGroup.canReply === false ? 'var(--c-amber-bg)' : 'var(--c-green-bg)',
                  color: selectedGroup.canReply === false ? 'var(--c-amber)' : 'var(--c-green)',
                }}
              >
                {selectedGroup.canReply === false ? <AlertCircle className="h-4 w-4 shrink-0" /> : <CheckCircle2 className="h-4 w-4 shrink-0" />}
                <span>
                  {selectedGroup.canReply === false
                    ? selectedGroup.blockReason || '当前不可回复，请检查 LLBot 连接、Cindy 伙伴绑定或群策略。'
                    : '该群已接入 Cindy 原生隔离会话，消息单轮直出回复并严格隔离私密记忆。'}
                </span>
              </div>
            </div>

            <div>
              <SectionTitle title="互动策略与模型" subtitle="按群独立设置参与度与模型" />
              <div className="mac-inset-group">
                <InsetRow label="参与方式" description={GROUP_MODE_META[policy.mode].desc}>
                  <MacSegmented<GroupPolicyMode>
                    value={policy.mode}
                    options={[
                      { value: 'ignore', label: '忽略' },
                      { value: 'observe', label: '旁听' },
                      { value: 'mention', label: '仅 @' },
                      { value: 'smart', label: '智能' },
                    ]}
                    onChange={(mode) => void updatePolicy({ mode }, `已切换为「${GROUP_MODE_META[mode].label}」`)}
                  />
                </InsetRow>

                <InsetRow
                  label="本群模型"
                  description={
                    lane?.effectiveModel
                      ? `实际生效：${formatModelName(lane.effectiveModel)}`
                      : supportsRemoteRoutes(snap,'im') ? '本机、共享或远程来源' : snap.companion?.capabilities?.imRemoteRoutes?.reason || '仅本机模型，包含本机插件提供的模型'
                  }
                >
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <button
                      ref={modelBtnRef}
                      type="button"
                      disabled={savingLane}
                      onClick={() => void handlePickGroupModel()}
                      className="mac-btn mac-btn-secondary !py-1.5"
                    >
                      <Cpu className="h-3.5 w-3.5" style={{ color: 'var(--c-blue)' }} />
                      <span>{formatModelName(policy.modelRoute)}</span>
                    </button>
                    {policy.modelRoute&&<MacButton size="sm" disabled={savingLane} onClick={()=>void handlePickGroupModel(true)}>跟随默认</MacButton>}
                  </div>
                </InsetRow>

                <InsetRow label="记忆可见范围" description="决定群内预检索是否可引用跨群公开摘要，私密记忆始终不可见">
                  <MacSegmented<'group' | 'group_and_public'>
                    value={policy.memoryScope || 'group'}
                    options={[
                      { value: 'group', label: '仅本群' },
                      { value: 'group_and_public', label: '本群 + 公开摘要' },
                    ]}
                    onChange={(memoryScope) => void updatePolicy({ memoryScope }, '记忆范围已更新')}
                  />
                </InsetRow>

                {policy.mode === 'smart' ? (
                  <InsetRow label="智能接话冷却" description="两次主动接梗的最短间隔，避免在群里刷屏">
                    <MacSegmented<string>
                      value={String(policy.smartChimeCooldownSec ?? snap.config.smartChimeCooldownSec ?? 60)}
                      options={[
                        { value: '45', label: '45秒' },
                        { value: '60', label: '60秒' },
                        { value: '90', label: '90秒' },
                        { value: '180', label: '3分钟' },
                      ]}
                      onChange={(sec) => void updatePolicy({ smartChimeCooldownSec: Number(sec) }, '接话冷却已更新')}
                    />
                  </InsetRow>
                ) : null}
              </div>
            </div>

            <div>
              <GroupRouteDiagnostics key={selectedGroup.groupId} groupId={selectedGroup.groupId} />
              <GroupHistory key={'history:'+selectedGroup.groupId} group={selectedGroup.groupId} />
            </div>

            <div>
              <SectionTitle title="受控短语音与表情" subtitle="表情包已升级为统一打标库，所有群共用同一份语义表情" />
              <div className="mac-inset-group">
                <InsetRow label="允许本群发送短语音" description="仅朗读本轮已审查公开文本（≤240字），失败未发自动降级同文">
                  <div className="flex items-center gap-2">
                    <Mic className="h-4 w-4" style={{ color: voiceCfg.enabled ? 'var(--c-green)' : 'var(--c-ink-3)' }} />
                    <MacSwitch
                      checked={voiceCfg.enabled}
                      onChange={(enabled) =>
                        void updatePolicy({ voice: { ...voiceCfg, enabled } }, enabled ? '已开启本群短语音' : '已关闭本群短语音')
                      }
                    />
                  </div>
                </InsetRow>
                {voiceCfg.enabled ? (
                  <InsetRow label="每日语音上限" description={`单条上限 ${voiceCfg.maxChars ?? 240} 字`}>
                    <MacSegmented<string>
                      value={String(voiceCfg.dailyLimit ?? 10)}
                      options={[
                        { value: '5', label: '5条/天' },
                        { value: '10', label: '10条/天' },
                        { value: '20', label: '20条/天' },
                      ]}
                      onChange={(v) => void updatePolicy({ voice: { ...voiceCfg, dailyLimit: Number(v) } }, '语音上限已更新')}
                    />
                  </InsetRow>
                ) : null}
                <InsetRow label="本群图片表情包发送" description="QQ 原生表情和贴消息反应保持各自的行为。">
                  <Dropdown label="本群图片表情包发送" value={policy.stickerSendMode ?? ''}
                    options={[{value:'',label:'使用全局设置'},{value:'natural',label:'按语境发送'},
                      {value:'requested',label:'有请求才发送'},{value:'off',label:'关闭发送'}]}
                    onChange={value=>void updatePolicy({stickerSendMode:value||null},'已更新本群图片表情包设置')} />
                </InsetRow>
                <InsetRow label="表情库管理" description={`当前统一库共 ${snap.stickerStats?.total ?? 0} 张（已打标 ${snap.stickerStats?.tagged ?? 0} 张）`}>
                  <MacButton variant="secondary" size="sm" onClick={() => onNavigate('stickers')}>
                    <ImageIcon className="h-3.5 w-3.5" style={{ color: 'var(--c-violet)' }} />
                    打开表情库
                    <ArrowRight className="h-3 w-3" />
                  </MacButton>
                </InsetRow>
              </div>
            </div>

            <div>
              <SectionTitle title="本群公开工作板" subtitle="只存放允许在本群公开的进展与主脑结案结论" />
              <div className="mac-card p-4">
                {selectedGroup.workState?.summary || (selectedGroup.workState?.recentConclusions?.length ?? 0) > 0 ? (
                  <div className="flex flex-col gap-3">
                    {selectedGroup.workState?.summary ? (
                      <p className="m-0 text-[13px] text-[var(--c-ink)] leading-relaxed">{selectedGroup.workState.summary}</p>
                    ) : null}
                    {selectedGroup.workState?.recentConclusions?.map((c, idx) => (
                      <div
                        key={c.id || idx}
                        className="rounded-[11px] px-3 py-2.5 flex items-start justify-between gap-3"
                        style={{ background: 'var(--c-green-bg)' }}
                      >
                        <div className="flex items-start gap-2 min-w-0">
                          <Eye className="h-3.5 w-3.5 mt-0.5 shrink-0" style={{ color: 'var(--c-green)' }} />
                          <span className="text-[12px] text-[var(--c-ink)] leading-relaxed">{c.text}</span>
                        </div>
                        <span className="text-[11px] text-[var(--c-ink-3)] shrink-0">{formatRelativeTime(c.deliveredAt)}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[12px] text-[var(--c-ink-3)]">暂无本群公开进展；有群反馈经主脑验收后会自动写回这里。</div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
