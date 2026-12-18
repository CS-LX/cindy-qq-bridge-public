import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { CheckCircle2, KeyRound, Link2, Play, RefreshCw, Save, Wifi } from 'lucide-react';
import './styles/app.css';
import type { AppSnapshot, CarrierType } from './types';
import { onStatePush, rpc, wakeBrain } from './lib/bridge';
import { InsetRow, MacButton, MacSegmented, MacSwitch, Pill, SectionTitle, TagInput } from './components/ui';
import { AboutOpenSource } from './components/AboutOpenSource';

function QuickSettings() {
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [carrier, setCarrier] = useState<CarrierType>('llbot');
  const [wsUrl, setWsUrl] = useState('ws://127.0.0.1:3001');
  const [tokenDraft, setTokenDraft] = useState('');
  const [autoConnect, setAutoConnect] = useState(true);
  const [ownerUins, setOwnerUins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  const dirtyRef = useRef(false);
  const lastRevRef = useRef(-1);

  const syncFromSnap = useCallback((s: AppSnapshot, rev?: number) => {
    const incomingRev = Number(rev ?? s.revision ?? 0);
    if (incomingRev > 0 && incomingRev < lastRevRef.current) return;
    if (incomingRev > 0) lastRevRef.current = incomingRev;
    setSnap(s);
    if (!dirtyRef.current) {
      setCarrier(s.config.carrier);
      setWsUrl(s.config.wsUrl);
      setAutoConnect(Boolean(s.config.autoConnect));
      setOwnerUins(s.config.ownerUins || []);
    }
  }, []);

  const load = useCallback(async () => {
    try {
      await wakeBrain();
      const s = await rpc<AppSnapshot>('get_state', {}, { timeoutMs: 10_000, retries: 4 });
      if (s) syncFromSnap(s, s.revision);
    } catch (err: any) {
      setNotice({ text: err?.message || '读取设置失败', tone: 'err' });
    }
  }, [syncFromSnap]);

  useEffect(() => {
    void load();
    return onStatePush((s, rev) => syncFromSnap(s, rev));
  }, [load, syncFromSnap]);

  const handleSave = async () => {
    if (!snap) return;
    setBusy(true);
    setNotice(null);
    try {
      const res = await rpc<{ state?: AppSnapshot }>('patch_config', {
        expectedConfigVersion: snap.configVersion,
        patch: { carrier, wsUrl: wsUrl.trim(), autoConnect, ownerUins },
      });
      if (tokenDraft.trim()) {
        await rpc('onebot.set_token', { token: tokenDraft.trim() });
        setTokenDraft('');
      }
      dirtyRef.current = false;
      if (res?.state) syncFromSnap(res.state, res.state.revision);
      else await load();
      setNotice({ text: '快捷设置已保存', tone: 'ok' });
    } catch (err: any) {
      if (err?.code === 'CONFIG_VERSION_CONFLICT') {
        dirtyRef.current = false;
        await load();
        setNotice({ text: '配置已在主界面更新，已同步最新版本，请重试', tone: 'err' });
      } else {
        setNotice({ text: err?.message || '保存失败', tone: 'err' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async (action: 'reconnect' | 'launch_llbot' = 'reconnect') => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await rpc<{ message?: string }>('runtime_action', { action });
      await load();
      setNotice({ text: res?.message || (action === 'launch_llbot' ? '已启动本机 LLBot 并开始连接' : '已发起重新连接'), tone: 'ok' });
    } catch (err: any) {
      setNotice({ text: err?.message || '操作失败', tone: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const isOnline = Boolean(snap?.runtime.connected && snap?.runtime.loggedIn);
  const statusHint = isOnline
    ? `QQ ${snap?.runtime.selfId || ''} 已在线 · 正常收发中`
    : snap?.runtime.statusMessage || snap?.runtime.lastError || '等待连接本地 OneBot / LLBot 服务';

  return (
    <div className="h-full w-full overflow-y-auto px-4 py-3.5 flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-[var(--c-ink)] truncate">{statusHint}</div>
          <div className="mt-0.5 text-[11.5px] text-[var(--c-ink-3)]">
            群聊、统一表情库与熟人印象请在左侧打开「QQ 伙伴通道」主界面
          </div>
        </div>
        <Pill tone={isOnline ? 'green' : 'amber'} dot pulse={isOnline}>
          {isOnline ? '在线' : '未连接'}
        </Pill>
      </div>

      <div>
        <SectionTitle title="Cindy 原生伙伴绑定" subtitle="在 Cindy「伙伴 → 消息平台」管理绑定与一键配对" />
        <div className="mac-inset-group">
          {!snap || snap.nativeBindings.length === 0 ? (
            <div className="p-3.5 flex items-center gap-2.5 text-[12px] text-[var(--c-ink-2)]">
              <Link2 className="h-4 w-4 shrink-0" style={{ color: 'var(--c-blue)' }} />
              <span>尚未绑定伙伴，请前往 Cindy「伙伴 → 消息平台 → 添加平台」选择 QQ。</span>
            </div>
          ) : (
            snap.nativeBindings.map((b) => (
              <InsetRow key={b.id} label={b.botName} description={b.detail || (b.ownerPaired ? '主人私聊已配对' : '未配对主人私聊')}>
                <Pill tone={b.status === 'connected' ? 'green' : b.status === 'error' ? 'red' : 'amber'} dot>
                  {b.status === 'connected' ? '在线' : b.status === 'error' ? '连接异常' : '离线'}
                </Pill>
              </InsetRow>
            ))
          )}
        </div>
      </div>

      <div>
        <SectionTitle title="QQ 协议连接" />
        <div className="mac-inset-group">
          <InsetRow label="协议端">
            <MacSegmented<CarrierType>
              value={carrier}
              options={[
                { value: 'llbot', label: 'LLBot' },
                { value: 'lagrange', label: 'Lagrange' },
                { value: 'external', label: '外部' },
              ]}
              onChange={(v) => { dirtyRef.current = true; setCarrier(v); }}
            />
          </InsetRow>
          <InsetRow label="WebSocket 地址">
            <input
              value={wsUrl}
              onChange={(e) => { dirtyRef.current = true; setWsUrl(e.target.value); }}
              className="mac-input !w-[230px] !py-1.5 !text-[12.5px]"
            />
          </InsetRow>
          <InsetRow label="OneBot Token">
            <div className="flex items-center gap-1.5 w-[230px]">
              <KeyRound className="h-3.5 w-3.5 text-[var(--c-ink-3)] shrink-0" />
              <input
                type="password"
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
                placeholder={snap?.runtime.tokenConfigured ? '已配置（留空保持不变）' : '粘贴 OneBot Token'}
                className="mac-input !py-1.5 !text-[12.5px]"
              />
            </div>
          </InsetRow>
          <InsetRow label="启动时自动连接">
            <MacSwitch checked={autoConnect} onChange={(v) => { dirtyRef.current = true; setAutoConnect(v); }} />
          </InsetRow>
          <div className="mac-inset-row !flex-col !items-stretch !gap-1.5">
            <div className="text-[12.5px] font-medium text-[var(--c-ink)]">主人 QQ 白名单</div>
            <TagInput values={ownerUins} onChange={(v) => { dirtyRef.current = true; setOwnerUins(v); }} />
          </div>
        </div>
      </div>

      {notice ? (
        <div
          className="rounded-xl px-3.5 py-2 text-[12px] flex items-center gap-2"
          style={{
            background: notice.tone === 'err' ? 'var(--c-red-bg)' : 'var(--c-green-bg)',
            color: notice.tone === 'err' ? 'var(--c-red)' : 'var(--c-green)',
          }}
        >
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
          <span>{notice.text}</span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="flex items-center gap-2">
          {carrier === 'llbot' && !isOnline ? (
            <MacButton variant="primary" size="sm" disabled={busy} onClick={() => void handleReconnect('launch_llbot')}>
              <Play className="h-3.5 w-3.5" /> 启动 LLBot
            </MacButton>
          ) : null}
          <MacButton variant="secondary" size="sm" disabled={busy} onClick={() => void handleReconnect('reconnect')}>
            <Wifi className="h-3.5 w-3.5" /> 重连
          </MacButton>
        </div>
        <div className="flex items-center gap-2">
          <MacButton variant="ghost" size="sm" disabled={busy} onClick={() => void load()}>
            <RefreshCw className="h-3.5 w-3.5" /> 刷新
          </MacButton>
          <MacButton variant="primary" size="sm" disabled={busy || !snap} onClick={() => void handleSave()}>
            <Save className="h-3.5 w-3.5" /> 保存
          </MacButton>
        </div>
      </div>
      <AboutOpenSource showAnnouncements />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QuickSettings />
  </React.StrictMode>,
);
