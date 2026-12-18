import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  CheckCircle2,
  Clock,
  Heart,
  Image as ImageIcon,
  KeyRound,
  Link2,
  MessageCircle,
  Play,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Sparkles,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import type { AppSnapshot, NavTab } from '../types';
import { formatRelativeTime, TICKET_STATUS_META } from '../lib/format';
import { EmptyState, MacButton, Pill, QqAvatar, SectionTitle } from '../components/ui';

interface TodayViewProps {
  snap: AppSnapshot;
  busyAction: string | null;
  onRuntimeAction: (action: 'connect' | 'disconnect' | 'reconnect' | 'refresh_groups' | 'launch_llbot') => Promise<void>;
  onTicketAction: (id: string, action: 'approve' | 'dismiss' | 'retry_deliver') => Promise<void>;
  onTriggerHeartbeat: () => Promise<void>;
  onNavigate: (tab: NavTab, groupId?: string) => void;
}

const AFFECT_ITEMS: Array<{ key: 'mood' | 'energy' | 'patience' | 'missingOwner' | 'socialUrge'; label: string; color: string }> = [
  { key: 'mood', label: '心境', color: 'var(--c-blue)' },
  { key: 'energy', label: '精力', color: 'var(--c-green)' },
  { key: 'patience', label: '耐心', color: 'var(--c-violet)' },
  { key: 'missingOwner', label: '想你', color: 'var(--c-pink)' },
  { key: 'socialUrge', label: '社交感', color: 'var(--c-amber)' },
];

const NOISE_RE = /^(?:已用表情回应|戳啥|别戳了|干嘛|又来|嗯|哦|啊|哈+)$/;

export function TodayView({
  snap,
  busyAction,
  onRuntimeAction,
  onTicketAction,
  onTriggerHeartbeat,
  onNavigate,
}: TodayViewProps) {
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const { runtime, config, nativeBindings, tickets, groups, life } = snap;

  const isOnline = Boolean(runtime.connected && runtime.loggedIn);
  const boundCount = nativeBindings.length;
  const pairedBinding = nativeBindings.find((b) => b.ownerPaired);
  const canReply = runtime.canReply ?? (isOnline && boundCount > 0);
  const pendingTickets = [...new Map(tickets.filter(t=>t.status==='pending_review').map(t=>[t.id,t])).values()];
  const activeArcs = (life?.arcs ?? []).filter((a) => a.status === 'active');

  // Keep highlights curated and balanced (max 5 meaningful items, skip repetitive poke/reaction noise)
  const curatedEvents = useMemo(() => {
    const raw = life?.recentPublicEvents ?? [];
    const meaningful = raw.filter((ev) => {
      const txt = (ev.summary || ev.title || '').trim();
      return txt.length >= 6 && !NOISE_RE.test(txt);
    });
    return (meaningful.length > 0 ? meaningful : raw).slice(0, 5);
  }, [life?.recentPublicEvents]);

  const blockedGroups = groups.filter((g) => {
    const mode = config.groupPolicies[g.groupId]?.mode || g.policy?.mode || 'ignore';
    return Boolean(g.blockReason) && mode !== 'ignore';
  });
  const activeGroupCount = groups.filter((g) => {
    const mode = config.groupPolicies[g.groupId]?.mode || g.policy?.mode || 'ignore';
    return mode === 'smart' || mode === 'mention';
  }).length;
  const pendingTotal = pendingTickets.length;

  const handleTicket = async (id: string, action: 'approve' | 'dismiss' | 'retry_deliver') => {
    setResolvingId(id);
    try {
      await onTicketAction(id, action);
    } finally {
      setResolvingId(null);
    }
  };

  // Clear 3-step live connection diagnostics
  const steps = [
    {
      label: '1. 本机 LLBot / OneBot',
      ok: Boolean(runtime.connected),
      detail: runtime.connected
        ? `已连上 ${runtime.wsUrl || config.wsUrl}`
        : runtime.lastError || `未连上 ${config.wsUrl}，请先启动 LLBot 或核对 Token`,
    },
    {
      label: '2. QQ 账号登录',
      ok: Boolean(runtime.loggedIn),
      detail: runtime.loggedIn
        ? `已登录${runtime.selfName || runtime.nickname ? `（${runtime.selfName || runtime.nickname}）` : ''}`
        : runtime.connected
          ? '请在 LLBot 窗口中扫码登录机器人 QQ'
          : '等待 OneBot 连上后自动检测',
    },
    {
      label: '3. Cindy 伙伴绑定',
      ok: boundCount > 0 && Boolean(pairedBinding),
      detail:
        boundCount === 0
          ? '在 Cindy「伙伴 → 消息平台 → 添加平台」选 QQ'
          : pairedBinding
            ? `已绑定「${pairedBinding.botName}」且主人私聊已配对`
            : `已绑定「${nativeBindings[0].botName}」，可在 Cindy 一键勾选主人私聊`,
    },
  ];

  const needsSetup = !isOnline || boundCount === 0 || !pairedBinding;

  return (
    <div className="animate-view flex flex-col gap-5 pb-10">
      {/* Hero Companion Presence Card */}
      <div className="mac-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0 flex-1">
            <div className="relative shrink-0">
              <QqAvatar
                src={config.avatarUrl}
                qq={runtime.selfId}
                label={config.botName || '小汐'}
                seed={config.botName || '小汐'}
                className="h-14 w-14 rounded-[16px] text-[22px]"
                size={160}
              />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-3.5 w-3.5 rounded-full border-2 ${isOnline ? 'presence-pulse' : ''}`}
                style={{ background: isOnline ? 'var(--c-green)' : 'var(--c-amber)', borderColor: 'var(--c-inset)' }}
              />
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="m-0 text-[18px] font-semibold tracking-[-0.02em] text-[var(--c-ink)]">
                  {config.botName || '小汐'}
                </h2>
                <Pill tone={isOnline ? 'green' : 'amber'} dot pulse={isOnline}>
                  {isOnline ? `QQ 在线${runtime.selfName ? ` · ${runtime.selfName}` : ''}` : runtime.connected ? '待登录 QQ' : '未连上 LLBot'}
                </Pill>
                <Pill tone={canReply ? 'blue' : 'amber'}>
                  {canReply ? '可正常回复' : runtime.blockReason || '等待就绪'}
                </Pill>
                <Pill tone={boundCount > 0 ? 'violet' : 'neutral'}>
                  {boundCount > 0 ? `Cindy · ${nativeBindings[0].botName}` : '未绑定 Cindy'}
                </Pill>
              </div>

              <p className="m-0 mt-2 text-[13px] text-[var(--c-ink-2)] leading-relaxed">
                {life?.innerMonologue || config.motto || '正在静静候着群里的动静，有正事随时喊我。'}
              </p>

              {life?.affect ? (
                <div className="mt-3.5 flex flex-wrap items-center gap-x-5 gap-y-2">
                  {AFFECT_ITEMS.map((item) => {
                    const raw = life.affect?.[item.key] ?? 60;
                    const val = Math.max(0, Math.min(100, Math.round(raw <= 1 && raw > 0 ? raw * 100 : raw)));
                    return (
                      <div key={item.key} className="flex items-center gap-2">
                        <span className="text-[11px] font-medium text-[var(--c-ink-3)]">{item.label}</span>
                        <div className="h-[5px] w-14 overflow-hidden rounded-full" style={{ background: 'var(--c-subtle)' }}>
                          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${val}%`, background: item.color }} />
                        </div>
                        <span className="text-[11px] tabular-nums text-[var(--c-ink-2)]">{val}</span>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <MacButton variant="secondary" size="sm" disabled={busyAction !== null} onClick={() => void onTriggerHeartbeat()}>
              <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--c-violet)' }} />
              {busyAction === 'heartbeat' ? '感受中…' : '更新心流'}
            </MacButton>
            {isOnline ? (
              <MacButton variant="secondary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('reconnect')}>
                <RefreshCw className={`h-3.5 w-3.5 ${busyAction === 'reconnect' ? 'animate-spin' : ''}`} />
                重连
              </MacButton>
            ) : config.carrier === 'llbot' && !runtime.connected ? (
              <>
                <MacButton variant="primary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('launch_llbot')}>
                  <Play className="h-3.5 w-3.5" />
                  {busyAction === 'launch_llbot' ? '启动中…' : '启动并连接 LLBot'}
                </MacButton>
                <MacButton variant="secondary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('reconnect')}>
                  <Wifi className="h-3.5 w-3.5" />
                  仅重连
                </MacButton>
              </>
            ) : (
              <MacButton variant="primary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('connect')}>
                <Wifi className="h-3.5 w-3.5" />
                {busyAction === 'connect' ? '连接中…' : '连接 QQ'}
              </MacButton>
            )}
          </div>
        </div>

        {/* Intuitive 3-Step Connection Diagnostic Strip when anything is disconnected/unpaired */}
        {needsSetup ? (
          <div className="mt-4 pt-4 border-t border-[var(--c-hairline)]">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {steps.map((st) => (
                <div
                  key={st.label}
                  className="rounded-[12px] px-3 py-2.5 border flex items-start gap-2.5"
                  style={{
                    background: st.ok ? 'var(--c-green-bg)' : 'var(--c-subtle)',
                    borderColor: st.ok ? 'color-mix(in srgb, var(--c-green) 24%, transparent)' : 'var(--c-hairline)',
                  }}
                >
                  {st.ok ? (
                    <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" style={{ color: 'var(--c-green)' }} />
                  ) : (
                    <WifiOff className="h-4 w-4 mt-0.5 shrink-0" style={{ color: 'var(--c-amber)' }} />
                  )}
                  <div className="min-w-0">
                    <div className="text-[12px] font-semibold text-[var(--c-ink)]">{st.label}</div>
                    <div className="mt-0.5 text-[11px] leading-snug text-[var(--c-ink-2)] break-words">{st.detail}</div>
                  </div>
                </div>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--c-ink-3)]">
              <span>
                {runtime.tokenConfigured === false
                  ? '提示：尚未配置 OneBot Token，如果 LLBot 开启了 Token 鉴权请前往设置粘贴。'
                  : `专属数据目录：${runtime.dataDir || config.dataDir || '默认独立目录'}`}
              </span>
              <div className="flex items-center gap-2">
                {!runtime.connected && config.carrier === 'llbot' ? (
                  <MacButton variant="primary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('launch_llbot')}>
                    <Play className="h-3.5 w-3.5" />
                    {busyAction === 'launch_llbot' ? '启动中…' : '启动并连接 LLBot'}
                  </MacButton>
                ) : null}
                <MacButton variant="secondary" size="sm" onClick={() => onNavigate('settings')}>
                  <KeyRound className="h-3.5 w-3.5" />
                  检查地址与 Token
                </MacButton>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      {/* 4 Symmetric Quick Glance Tiles */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <button type="button" onClick={() => onNavigate('groups')} className="mac-card mac-card-interactive p-3.5 text-left cursor-pointer">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--c-ink-3)]">
            <span>活跃群聊</span>
            <MessageCircle className="h-3.5 w-3.5" style={{ color: 'var(--c-blue)' }} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--c-ink)]">{activeGroupCount}</span>
            <span className="text-[11.5px] text-[var(--c-ink-3)]">/ {groups.length} 群</span>
          </div>
        </button>

        <div className="mac-card p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--c-ink-3)]">
            <span>待你拍板</span>
            <ShieldCheck className="h-3.5 w-3.5" style={{ color: 'var(--c-amber)' }} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--c-ink)]">{pendingTotal}</span>
            <span className="text-[11.5px] text-[var(--c-ink-3)]">
              {pendingTotal > 0 ? '等待确认' : '暂无待放行'}
            </span>
          </div>
        </div>

        <button type="button" onClick={() => onNavigate('stickers')} className="mac-card mac-card-interactive p-3.5 text-left cursor-pointer">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--c-ink-3)]">
            <span>统一表情库</span>
            <ImageIcon className="h-3.5 w-3.5" style={{ color: 'var(--c-violet)' }} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--c-ink)]">{snap.stickerStats?.total ?? 0}</span>
            <span className="text-[11.5px] text-[var(--c-ink-3)]">已打标 {snap.stickerStats?.tagged ?? 0}</span>
          </div>
        </button>

        <button type="button" onClick={() => onNavigate('memory')} className="mac-card mac-card-interactive p-3.5 text-left cursor-pointer">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--c-ink-3)]">
            <span>跨天牵挂</span>
            <Heart className="h-3.5 w-3.5" style={{ color: 'var(--c-pink)' }} />
          </div>
          <div className="mt-1.5 flex items-baseline gap-1.5">
            <span className="text-[22px] font-semibold tracking-[-0.02em] tabular-nums text-[var(--c-ink)]">{activeArcs.length}</span>
            <span className="text-[11.5px] text-[var(--c-ink-3)]">
              <Clock className="inline h-3 w-3 mr-0.5" />
              {formatRelativeTime(life?.lastHeartbeatAt)}
            </span>
          </div>
        </button>
      </div>

      {/* Balanced 2-Column Main Deck */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
        {/* Left Column: Decisions + Group Attention */}
        <div className="flex flex-col gap-5">
          <div>
            <SectionTitle title="待你拍板" subtitle="群友请求实操或待核实的反馈，你点头后才会交给主脑处理" />
            <div className="mac-card overflow-hidden">
              {pendingTotal === 0 ? (
                <EmptyState
                  icon={<CheckCircle2 className="h-5 w-5" style={{ color: 'var(--c-green)' }} />}
                  title="眼下没有需要你拍板的事"
                  description="日常聊天与接梗小汐会在群里直接搞定，涉及实操或查问题才会递到这里。"
                />
              ) : (
                <div className="divide-y divide-[var(--c-hairline)]">
                  {pendingTickets.map((tkt) => {
                    const meta = TICKET_STATUS_META[tkt.status];
                    return (
                      <div key={tkt.id} className="p-4 flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <Pill tone={meta.tone}>{meta.label}</Pill>
                            <span className="text-[12.5px] font-medium text-[var(--c-ink)] truncate">{tkt.groupName}</span>
                            <span className="text-[11.5px] text-[var(--c-ink-3)]">· {tkt.requesterIsOwner ? '主人' : tkt.requesterName}</span>
                          </div>
                          <span className="text-[11px] text-[var(--c-ink-3)] shrink-0">{formatRelativeTime(tkt.updatedAt)}</span>
                        </div>
                        <p className="m-0 text-[13px] font-medium text-[var(--c-ink)] leading-snug">{tkt.summary}</p>
                        {tkt.sources?.length ? <ol className="m-0 pl-4 text-[12px] text-[var(--c-ink-2)] leading-relaxed break-words whitespace-pre-wrap">
                          {tkt.sources.map(row=><li key={row.messageId}>{row.text}</li>)}
                        </ol> : tkt.detail ? <p className="m-0 text-[12px] text-[var(--c-ink-2)] leading-relaxed">{tkt.detail}</p> : null}
                        <div className="flex items-center justify-end gap-2 pt-1">
                          {tkt.status === 'pending_review' ? (
                            <>
                              <MacButton variant="ghost" size="sm" disabled={resolvingId === tkt.id} onClick={() => void handleTicket(tkt.id, 'dismiss')}>
                                忽略
                              </MacButton>
                              <MacButton variant="primary" size="sm" disabled={resolvingId === tkt.id || !tkt.sources?.length} title={!tkt.sources?.length?'缺少完整原消息，请重新提交工单':undefined} onClick={() => void handleTicket(tkt.id, 'approve')}>
                                <Check className="h-3.5 w-3.5" /> 放行给主脑
                              </MacButton>
                            </>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {blockedGroups.length > 0 ? (
            <div>
              <SectionTitle title="留意这些群的状态" subtitle="点击可直接调整对应群策略" />
              <div className="mac-inset-group">
                {blockedGroups.slice(0, 4).map((g) => (
                  <button
                    key={g.groupId}
                    type="button"
                    onClick={() => onNavigate('groups', g.groupId)}
                    className="mac-inset-row w-full text-left hover:bg-[var(--c-hover)] transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <AlertTriangle className="h-4 w-4 shrink-0" style={{ color: 'var(--c-amber)' }} />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[var(--c-ink)] truncate">{g.groupName}</div>
                        <div className="text-[11.5px] text-[var(--c-ink-3)] truncate">{g.blockReason}</div>
                      </div>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-[var(--c-ink-3)] shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {/* Right Column: Curated Highlights (capped) + Active Arcs */}
        <div className="flex flex-col gap-5">
          <div>
            <SectionTitle
              title="最近精选动态"
              subtitle="只保留有信息量的公开经历与回执，自动过滤碎杂流水"
              action={
                <MacButton variant="ghost" size="sm" onClick={() => onNavigate('memory')}>
                  全部印象 <ArrowRight className="h-3 w-3" />
                </MacButton>
              }
            />
            <div className="mac-card overflow-hidden">
              {curatedEvents.length === 0 ? (
                <EmptyState
                  icon={<Sparkles className="h-5 w-5" style={{ color: 'var(--c-blue)' }} />}
                  title="今天还很安静"
                  description="群里有新的公开互动或主脑结案后，这里会精选展示最近 5 条。"
                />
              ) : (
                <div className="divide-y divide-[var(--c-hairline)]">
                  {curatedEvents.map((ev) => (
                    <div key={ev.id} className="px-4 py-3 hover:bg-[var(--c-hover)] transition-colors">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {ev.groupName ? <Pill tone="blue">{ev.groupName}</Pill> : null}
                          {ev.source ? <span className="text-[11px] text-[var(--c-ink-3)]">{ev.source}</span> : null}
                        </div>
                        <span className="text-[11px] text-[var(--c-ink-3)] shrink-0">{formatRelativeTime(ev.at)}</span>
                      </div>
                      {ev.title ? <div className="mt-1.5 text-[13px] font-semibold text-[var(--c-ink)]">{ev.title}</div> : null}
                      <p className="m-0 mt-0.5 text-[12px] text-[var(--c-ink-2)] leading-relaxed line-clamp-2">{ev.summary}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {activeArcs.length > 0 ? (
            <div>
              <SectionTitle title="最近挂在心上的事" subtitle="到时机自然轻问，没人回应自动停发不打扰" />
              <div className="flex flex-col gap-2.5">
                {activeArcs.slice(0, 3).map((arc) => (
                  <div key={arc.id} className="mac-card p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[var(--c-ink)] truncate">{arc.title}</span>
                      <Pill tone={arc.shareableInGroup ? 'green' : 'neutral'}>
                        {arc.shareableInGroup ? '可聊进群' : '仅私密'}
                      </Pill>
                    </div>
                    {arc.progress ? <p className="m-0 mt-1 text-[12px] text-[var(--c-ink-2)] leading-relaxed">{arc.progress}</p> : null}
                    {arc.feeling ? <div className="mt-1 text-[11.5px] text-[var(--c-ink-3)]">感受：{arc.feeling}</div> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
