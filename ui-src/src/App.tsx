import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  RefreshCw,
  Wifi,
} from 'lucide-react';
import type { AppConfig, AppSnapshot, NavTab } from './types';
import { onStatePush, rpc, wakeBrain } from './lib/bridge';
import { MacButton, MacSegmented, Pill, QqAvatar } from './components/ui';
import { TodayView } from './views/TodayView';
import { GroupsView } from './views/GroupsView';
import { StickersView } from './views/StickersView';
import { LifeMemoryView } from './views/LifeMemoryView';
import { SettingsView } from './views/SettingsView';
import { CompanionWorkView } from './views/CompanionWorkView';
import { CapabilitiesView } from './views/CapabilitiesView';
import { TraceView } from './views/TraceView';
import { ReleaseAnnouncements } from './components/ReleaseAnnouncements';
import { version as pluginVersion } from '../../ghost.json';

export function App() {
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [tab, setTab] = useState<NavTab>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('tab');
      if (q === 'today' || q === 'groups' || q === 'stickers' || q === 'memory' || q === 'companion' || q === 'capabilities' || q === 'traces' || q === 'settings') return q;
    } catch {
      // ignore
    }
    return 'today';
  });
  const [focusGroupId, setFocusGroupId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  const lastRevRef = useRef<number>(-1);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setToast({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 2800);
  }, []);

  const applySnapshot = useCallback((next: AppSnapshot, rev?: number) => {
    const incomingRev = Number(rev ?? next.revision ?? 0);
    if (incomingRev > 0 && incomingRev < lastRevRef.current) return;
    if (incomingRev > 0) lastRevRef.current = incomingRev;
    setSnap(next);
    setLoadError(null);
    setLoading(false);
  }, []);

  const refresh = useCallback(async () => {
    try {
      await wakeBrain();
      const s = await rpc<AppSnapshot>('get_state', {}, { timeoutMs: 12_000, retries: 4 });
      if (s) applySnapshot(s, s.revision);
    } catch (err: any) {
      setLoadError(err?.message || '连接插件后台失败');
      setLoading(false);
    }
  }, [applySnapshot]);

  useEffect(() => {
    void refresh();
    const unsub = onStatePush((next, rev) => applySnapshot(next, rev));
    return () => {
      unsub();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [refresh, applySnapshot]);

  const handlePatchConfig = useCallback(
    async (patch: Partial<AppConfig>, toastMsg?: string): Promise<boolean> => {
      if (!snap) return false;
      try {
        const res = await rpc<{ ok?: boolean; state?: AppSnapshot }>('patch_config', {
          expectedConfigVersion: snap.configVersion,
          patch,
        });
        if (res?.state) applySnapshot(res.state, res.state.revision);
        else await refresh();
        if (toastMsg) showToast(toastMsg, 'ok');
        return true;
      } catch (err: any) {
        if (err?.code === 'CONFIG_VERSION_CONFLICT') {
          await refresh();
          showToast('配置刚在别处更新，已同步最新版本，请确认后重试', 'err');
        } else if (err?.code === 'REMOTE_ROUTE_UNSUPPORTED') {
          showToast('原生群会话仅支持本机可用模型，不支持跨设备远端路由', 'err');
        } else {
          showToast(err?.message || '保存配置失败', 'err');
        }
        return false;
      }
    },
    [snap, applySnapshot, refresh, showToast],
  );

  const handleRuntimeAction = useCallback(
    async (action: 'connect' | 'disconnect' | 'reconnect' | 'refresh_groups' | 'probe_voice' | 'launch_llbot') => {
      setBusyAction(action);
      try {
        const res = await rpc<{ message?: string; state?: AppSnapshot }>('runtime_action', { action });
        if (res?.state) applySnapshot(res.state, res.state.revision);
        else await refresh();
        const labels: Record<string, string> = {
          launch_llbot: res?.message || '已启动本机 LLBot 并开始连接',
          connect: res?.message || '已发起 QQ 连接',
          disconnect: '已断开 QQ 连接',
          reconnect: '已触发重新连接',
          refresh_groups: '群列表已刷新',
          probe_voice: res?.message || '语音编码链路正常',
        };
        showToast(labels[action] || '操作已完成', 'ok');
      } catch (err: any) {
        showToast(err?.message || '操作失败', 'err');
      } finally {
        setBusyAction(null);
      }
    },
    [applySnapshot, refresh, showToast],
  );

  const handleTicketAction = useCallback(
    async (id: string, action: 'approve' | 'dismiss' | 'retry_deliver' | 'accept_review' | 'return_review', batchId?:string) => {
      try {
        await rpc('tickets.resolve', { id, action, batchId });
        await refresh();
        showToast(action === 'approve' ? '已放行并转交主脑' : action === 'dismiss' ? '已忽略' :
          action==='accept_review'?'已通过验收并确认回群':action==='return_review'?'已退回处理':'已确认本次回群', 'ok');
      } catch (err: any) {
        await refresh();
        showToast(err?.message || '处理失败', 'err');
      }
    },
    [refresh, showToast],
  );

  const handleTriggerHeartbeat = useCallback(async () => {
    setBusyAction('heartbeat');
    try {
      await rpc('life.trigger_heartbeat', { manual: true });
      await refresh();
      showToast('心流状态已更新', 'ok');
    } catch (err: any) {
      showToast(err?.message || '心流检查失败', 'err');
    } finally {
      setBusyAction(null);
    }
  }, [refresh, showToast]);

  const handleNavigate = useCallback((nextTab: NavTab, groupId?: string) => {
    setTab(nextTab);
    if (groupId) setFocusGroupId(groupId);
  }, []);

  if (loading) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        <div className="mac-card px-6 py-4 flex items-center gap-3">
          <RefreshCw className="h-4 w-4 animate-spin" style={{ color: 'var(--c-blue)' }} />
          <span className="text-[13px] font-medium text-[var(--c-ink-2)]">正在连接 QQ 伙伴通道…</span>
        </div>
      </div>
    );
  }

  if (!snap) {
    return (
      <div className="flex h-full w-full items-center justify-center p-6">
        <div className="mac-card max-w-[380px] p-6 text-center flex flex-col items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl" style={{ background: 'var(--c-red-bg)', color: 'var(--c-red)' }}>
            <AlertCircle className="h-5 w-5" />
          </div>
          <div className="text-[14px] font-semibold text-[var(--c-ink)]">暂时连不上插件后台</div>
          <div className="text-[12px] text-[var(--c-ink-3)]">{loadError || '请确认 QQ 伙伴通道插件已启用'}</div>
          <MacButton variant="primary" size="sm" onClick={() => void refresh()}>
            <RefreshCw className="h-3.5 w-3.5" /> 重试连接
          </MacButton>
        </div>
      </div>
    );
  }

  const isOnline = Boolean(snap.runtime.connected && snap.runtime.loggedIn);
  const pendingCount =
    new Set(snap.tickets.filter(t=>t.status==='pending_review').map(t=>t.id)).size;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* Centered Balanced macOS Top Glass Toolbar (zero duplicate left sidebar!) */}
      <header className="mac-topbar shrink-0 px-5 py-2.5">
        <div className="mx-auto w-full max-w-[1040px] flex flex-wrap items-center justify-between gap-3">
          {/* Left: Companion Identity */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="relative shrink-0">
              <QqAvatar
                src={snap.config.avatarUrl}
                qq={snap.runtime.selfId}
                label={snap.config.botName || '小汐'}
                seed={snap.config.botName || '小汐'}
                className="h-8 w-8 rounded-[10px] text-[13px]"
                size={100}
              />
              <span
                className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2"
                style={{ background: isOnline ? 'var(--c-green)' : 'var(--c-amber)', borderColor: 'var(--c-base)' }}
              />
            </div>
            <div className="leading-tight">
              <div className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--c-ink)]">
                {snap.config.botName || '小汐'} · QQ
              </div>
              <div className="text-[10.5px] text-[var(--c-ink-3)]">
                {snap.nativeBindings.length > 0 ? '已接入 Cindy' : '待绑定 Cindy 伙伴'} · {pluginVersion}
              </div>
            </div>
          </div>

          <div className="order-last w-full lg:order-none lg:w-auto" aria-label="QQ 通道导航">
          <MacSegmented<NavTab>
            value={tab}
            options={[
              { value: 'today', label: '今天', count: pendingCount },
              { value: 'groups', label: '群聊', count: snap.groups.length },
              { value: 'stickers', label: '表情库' },
              { value: 'memory', label: '生活与印象' },
              { value: 'companion', label: '工作台' },
              { value: 'capabilities', label: '已支持的能力' },
              { value: 'traces', label: '判定轨迹' },
              { value: 'settings', label: '设置' },
            ]}
            onChange={setTab}
            className="max-w-full flex-wrap"
          />
          </div>

          {/* Right: Live Connection Pill + Refresh */}
          <div className="flex flex-wrap items-center gap-2">
            <ReleaseAnnouncements />
            <Pill tone={isOnline ? 'green' : snap.runtime.lastError ? 'red' : 'amber'} dot pulse={isOnline}>
              {isOnline ? 'QQ 在线' : snap.runtime.connected ? '待登录' : '未连接'}
            </Pill>
            {!isOnline ? (
              <MacButton variant="primary" size="sm" disabled={busyAction !== null} onClick={() => void handleRuntimeAction('connect')}>
                <Wifi className="h-3.5 w-3.5" /> 连接
              </MacButton>
            ) : (
              <MacButton variant="ghost" size="sm" onClick={() => void refresh()} title="刷新状态">
                <RefreshCw className="h-3.5 w-3.5" />
              </MacButton>
            )}
          </div>
        </div>
      </header>

      {/* Perfectly Centered Balanced Content Workspace */}
      <main className={`flex-1 min-h-0 px-5 pt-5 ${tab === 'groups' ? 'overflow-hidden pb-4' : 'overflow-y-auto'}`}>
        <div className={`mx-auto w-full max-w-[1040px] ${tab === 'groups' ? 'h-full' : ''}`}>
          {tab === 'today' ? (
            <TodayView
              snap={snap}
              busyAction={busyAction}
              onRuntimeAction={handleRuntimeAction}
              onTicketAction={handleTicketAction}
              onTriggerHeartbeat={handleTriggerHeartbeat}
              onNavigate={handleNavigate}
            />
          ) : tab === 'groups' ? (
            <GroupsView
              snap={snap}
              initialGroupId={focusGroupId}
              onPatchConfig={handlePatchConfig}
              onRefresh={refresh}
              onNavigate={handleNavigate}
              onToast={showToast}
            />
          ) : tab === 'stickers' ? (
            <StickersView snap={snap} onRefresh={refresh} onToast={showToast} />
          ) : tab === 'memory' ? (
            <LifeMemoryView snap={snap} onRefresh={refresh} onToast={showToast} />
          ) : tab === 'traces' ? (
            <TraceView snap={snap} />
          ) : tab === 'companion' ? (
            <CompanionWorkView snap={snap} onTicketAction={handleTicketAction} />
          ) : tab === 'capabilities' ? (
            <CapabilitiesView companion={snap.companion} refresh={refresh} />
          ) : (
            <SettingsView
              snap={snap}
              busyAction={busyAction}
              onPatchConfig={handlePatchConfig}
              onRuntimeAction={handleRuntimeAction}
              onRefresh={refresh}
              onToast={showToast}
            />
          )}
        </div>
      </main>

      {/* Floating macOS HUD Toast */}
      {toast ? (
        <div
          className="animate-sheet fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full px-4 py-2 text-[12.5px] font-medium border"
          style={{
            background: 'var(--c-sheet)',
            borderColor: toast.tone === 'err' ? 'color-mix(in srgb, var(--c-red) 35%, transparent)' : 'var(--c-hairline-strong)',
            color: toast.tone === 'err' ? 'var(--c-red)' : 'var(--c-ink)',
            boxShadow: 'var(--c-shadow-popover)',
          }}
        >
          {toast.tone === 'err' ? (
            <AlertCircle className="h-4 w-4 shrink-0" style={{ color: 'var(--c-red)' }} />
          ) : (
            <CheckCircle2 className="h-4 w-4 shrink-0" style={{ color: 'var(--c-green)' }} />
          )}
          <span>{toast.text}</span>
        </div>
      ) : null}
    </div>
  );
}
