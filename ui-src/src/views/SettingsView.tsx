import React, { useEffect, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  FlaskConical,
  FolderOpen,
  KeyRound,
  Link2,
  Mic,
  Play,
  RefreshCw,
  Send,
  Shield,
  Terminal,
  Wifi,
} from 'lucide-react';
import type { AppConfig, AppSnapshot, CarrierType, LatencyMetrics, LifeConfig, Page, PreferenceChange, TokenStatus } from '../types';
import { integration, oneshotRoutes, pickLocalModel, rpc, supportsRemoteRoutes } from '../lib/bridge';
import { formatClockTime, formatModelName, formatMs, formatRelativeTime } from '../lib/format';
import { InsetRow, MacButton, MacSegmented, MacSwitch, Pill, SectionTitle, TagInput } from '../components/ui';
import { ExploreSettings } from '../components/ExploreSettings';
import { PersonaSettings } from '../components/PersonaSettings';
import { EmotionModelSetting } from '../components/EmotionModelSetting';
import { Dropdown, hourOptions } from '../components/Dropdown';
import { AboutOpenSource } from '../components/AboutOpenSource';
import { WorkGrants } from '../components/WorkGrants';

interface SettingsViewProps {
  snap: AppSnapshot;
  busyAction: string | null;
  onPatchConfig: (patch: Partial<AppConfig>, toastMsg?: string) => Promise<boolean>;
  onRuntimeAction: (action: 'connect' | 'disconnect' | 'reconnect' | 'refresh_groups' | 'probe_voice' | 'launch_llbot') => Promise<void>;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, tone?: 'ok' | 'err') => void;
}

function MetricTable({ label, data }: { label: string; data?: LatencyMetrics }) {
  if (!data) return null;
  const rows: Array<{ name: string; stat: LatencyMetrics[keyof LatencyMetrics] }> = [
    { name: '入站', stat: data.inbound },
    { name: '预处理', stat: data.preprocess },
    { name: '排队', stat: data.queue },
    { name: '推理', stat: data.inference },
    { name: '取回', stat: data.fetch },
    { name: '送达', stat: data.deliver },
  ];
  return (
    <div className="rounded-[12px] border border-[var(--c-hairline)] p-3" style={{ background: 'var(--c-inset)' }}>
      <div className="mb-2 flex items-center justify-between">
        <span className="text-[12px] font-semibold text-[var(--c-ink)]">{label}</span>
        <span className="text-[11px] text-[var(--c-ink-3)]">{data.inference.samples} 样本</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {rows.map((r) => (
          <div key={r.name} className="rounded-lg px-2.5 py-1.5" style={{ background: 'var(--c-subtle)' }}>
            <div className="text-[10.5px] text-[var(--c-ink-3)]">{r.name}</div>
            <div className="mt-0.5 text-[12px] font-semibold tabular-nums text-[var(--c-ink)]">{formatMs(r.stat.p50)}</div>
            <div className="text-[10px] tabular-nums text-[var(--c-ink-3)]">p95 {formatMs(r.stat.p95)}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

const routeSettings = [
  ['defaultModelRoute','群聊默认模型'], ['socialModelRoute','社交插话判断模型'],
  ['lifeModelRoute','生活模型'], ['exploreModelRoute','公开探索模型'], ['reviewModelRoute','复盘模型'],
] as const;
type ModelSetting = typeof routeSettings[number][0] | 'stickerVisionModelRoute';

export function SettingsView({
  snap,
  busyAction,
  onPatchConfig,
  onRuntimeAction,
  onRefresh,
  onToast,
}: SettingsViewProps) {
  const { config, nativeBindings, runtime, companion } = snap;
  const [modelBusy, setModelBusy] = useState(false);
  const [history, setHistory] = useState<Page<PreferenceChange> | null>(null);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [pulseDraft, setPulseDraft] = useState(String(config.life.pulseMinutes ?? 120));
  const [exploreDraft, setExploreDraft] = useState(String(config.life.exploreIntervalMinutes ?? 0));
  useEffect(() => setPulseDraft(String(config.life.pulseMinutes ?? 120)), [config.life.pulseMinutes]);
  useEffect(() => setExploreDraft(String(config.life.exploreIntervalMinutes ?? 0)), [config.life.exploreIntervalMinutes]);

  function patchLife(patch: Partial<LifeConfig>) {
    return onPatchConfig({life:{...config.life,...patch}}, '陪伴偏好已保存');
  }

  const oneshot=oneshotRoutes(snap);
  async function pickModel(anchor: HTMLButtonElement, field: ModelSetting) {
    setModelBusy(true);
    try {
      const group=field==='defaultModelRoute';
      if(!group&&field!=='stickerVisionModelRoute'&&!oneshot.available) {
        onToast(oneshot.reason||'当前宿主不支持此用途的单次选模','err');return;
      }
      const picked = await pickLocalModel(anchor, config[field], '使用默认模型', supportsRemoteRoutes(snap,group?'im':'tasks'));
      if (!picked.ok) { onToast('已取消选择模型'); return; }
      await onPatchConfig({[field]:picked.route ?? null}, picked.cleared ? '已恢复默认模型' : '模型已保存');
    } catch (error) {
      onToast(error instanceof Error ? error.message : '模型设置失败', 'err');
    } finally { setModelBusy(false); }
  }

  async function readHistory(cursor?: string, undoId?: string) {
    setHistoryBusy(true);
    try {
      if (undoId) {
        await rpc('preferences.undo',{changeId:undoId,expectedConfigVersion:snap.configVersion});
        await onRefresh();
        onToast('已撤销该次偏好修改');
      }
      const next = await rpc<Page<PreferenceChange>>('preferences.history',{limit:10,...(cursor ? {cursor} : {})});
      setHistory(previous => cursor && previous ? {...next,items:[...previous.items,...next.items]} : next);
    } catch (error) {
      onToast(error instanceof Error ? error.message : '偏好历史操作失败', 'err');
      if (undoId) await onRefresh().catch(() => {});
    } finally { setHistoryBusy(false); }
  }

  const savedFeeds = (snap.life?.feedUrls ?? []).join('\n');
  const [feeds, setFeeds] = useState(savedFeeds);
  useEffect(() => setFeeds(savedFeeds), [savedFeeds]);
  const [asr,setAsr] = useState(config.transcriptionModel || '');
  useEffect(()=>setAsr(config.transcriptionModel || ''),[config.transcriptionModel]);
  const [wsUrl, setWsUrl] = useState(config.wsUrl);
  const [dataDir, setDataDir] = useState(config.dataDir || runtime.dataDir || '');
  const [botName, setBotName] = useState(config.botName);
  const [ownerCall, setOwnerCall] = useState(config.ownerCall);
  const [motto, setMotto] = useState(config.motto || '');
  const [maxBubblesDraft, setMaxBubblesDraft] = useState(String(config.maxBubbles));
  const [savingMaxBubbles, setSavingMaxBubbles] = useState(false);
  const maxBubbles = Number(maxBubblesDraft.trim());
  const validMaxBubbles = /^[0-9]+$/.test(maxBubblesDraft.trim()) && maxBubbles >= 1 && maxBubbles <= 16;

  // Inline OneBot Token configuration (writes directly to dedicated dataDir/onebot-token)
  const [tokenStatus, setTokenStatus] = useState<TokenStatus | null>(null);
  const [tokenDraft, setTokenDraft] = useState('');
  const [savingToken, setSavingToken] = useState(false);

  // Diagnostics (collapsed by default)
  const [diagOpen, setDiagOpen] = useState(false);

  // Strictly isolated local sandbox
  const [sandboxGroupId, setSandboxGroupId] = useState(snap.groups[0]?.groupId || '88421001');
  const [sandboxIsOwner, setSandboxIsOwner] = useState(false);
  const [sandboxText, setSandboxText] = useState('');
  const [sandboxResult, setSandboxResult] = useState<string | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState(false);

  useEffect(() => {
    setWsUrl(config.wsUrl);
    setDataDir(config.dataDir || runtime.dataDir || '');
    setBotName(config.botName);
    setOwnerCall(config.ownerCall);
    setMotto(config.motto || '');
  }, [snap.configVersion, runtime.dataDir]);

  useEffect(() => {
    setMaxBubblesDraft(String(config.maxBubbles));
  }, [config.maxBubbles]);

  useEffect(() => {
    void rpc<TokenStatus>('onebot.token_status', {})
      .then((res) => setTokenStatus(res))
      .catch(() => {});
  }, [snap.revision]);

  const saveToken = async (value: string) => {
    setSavingToken(true);
    try {
      const res = await rpc<TokenStatus>('onebot.set_token', { token: value.trim() });
      setTokenStatus(res);
      setTokenDraft('');
      onToast(value.trim() ? 'OneBot Token 已保存到专属目录并尝试重连' : '已清除 OneBot Token');
      await onRefresh();
    } catch (err: any) {
      onToast(err?.message || '保存 Token 失败', 'err');
    } finally {
      setSavingToken(false);
    }
  };

  const runSandbox = async () => {
    if (!sandboxText.trim()) return;
    setSandboxBusy(true);
    try {
      const res = await rpc<{ reply?: string; decision?: string }>('sandbox.send', {
        roomType: 'group',
        groupId: sandboxGroupId,
        senderId: sandboxIsOwner ? config.ownerUins[0] || '10001' : '99990001',
        senderName: sandboxIsOwner ? config.ownerCall || '主人' : '模拟群友',
        isOwner: sandboxIsOwner,
        text: sandboxText.trim(),
      });
      setSandboxResult(res?.reply || `判定结果：${res?.decision || '已处理'}`);
    } catch (err: any) {
      onToast(err?.message || '模拟失败', 'err');
    } finally {
      setSandboxBusy(false);
    }
  };

  const voiceDef = config.voiceDefaults || { enabledByDefault: false, maxChars: 240, dailyLimit: 12, cooldownSec: 45 };
  const tokenConfigured = tokenStatus?.configured ?? runtime.tokenConfigured ?? false;

  return (
    <div className="animate-view mx-auto w-full max-w-[820px] flex flex-col gap-6 pb-12">
      {/* 1. Cindy Native Companion Bindings */}
      <div>
        <SectionTitle
          title="Cindy 伙伴原生连接"
          subtitle="绑定与主人私聊配对统一由 Cindy「伙伴 → 消息平台」管理，此处实时同步展示"
          action={
            <MacButton variant="ghost" size="sm" onClick={() => void onRefresh()}>
              <RefreshCw className="h-3.5 w-3.5" /> 同步
            </MacButton>
          }
        />
        <div className="mac-inset-group">
          {nativeBindings.length === 0 ? (
            <div className="p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl" style={{ background: 'var(--c-blue-bg)', color: 'var(--c-blue)' }}>
                  <Link2 className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-[13px] font-medium text-[var(--c-ink)]">尚未绑定任何 Cindy 伙伴</div>
                  <div className="text-[11.5px] text-[var(--c-ink-3)]">打开左侧目标伙伴 →「消息平台 → 添加平台」选择 QQ 即可一键绑定与配对。</div>
                </div>
              </div>
              <Pill tone="amber">未绑定</Pill>
            </div>
          ) : (
            nativeBindings.map((b) => (
              <InsetRow
                key={b.id}
                label={b.botName}
                description={b.detail || (b.ownerPaired ? '主人私聊已直通伙伴主对话' : '可在 Cindy 绑定弹窗中一键勾选主人私聊')}
              >
                <Pill tone={b.ownerPaired ? 'green' : 'amber'}>{b.ownerPaired ? '私聊已配对' : '未配对私聊'}</Pill>
                <Pill tone={b.status === 'connected' ? 'green' : b.status === 'error' ? 'red' : 'amber'} dot>
                  {b.status === 'connected' ? '在线' : b.status === 'error' ? '连接异常' : '离线'}
                </Pill>
              </InsetRow>
            ))
          )}
        </div>
      </div>

      {/* 2. QQ Protocol & OneBot Token & Dedicated Data Dir */}
      <div>
        <SectionTitle
          title="QQ 协议连接与专属数据目录"
          subtitle="所有配置、Token、统一表情库、记忆与日记均保存在插件专属独立目录中"
        />
        <div className="mac-inset-group">
          <InsetRow label="协议端类型" description="默认使用本机 LLBot 正向 WebSocket">
            <MacSegmented<CarrierType>
              value={config.carrier}
              options={[
                { value: 'llbot', label: 'LLBot' },
                { value: 'lagrange', label: 'Lagrange' },
                { value: 'external', label: '外部 OneBot' },
              ]}
              onChange={(carrier) => void onPatchConfig({ carrier }, '协议端已更新')}
            />
          </InsetRow>

          <InsetRow label="WebSocket 地址" description={runtime.lastError || runtime.statusMessage || '确认 LLBot 正向 WS 监听地址一致'}>
            <div className="flex items-center gap-2 w-[300px]">
              <input value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} className="mac-input !py-1.5 !text-[12.5px]" />
              {wsUrl.trim() && wsUrl.trim() !== config.wsUrl ? (
                <MacButton variant="primary" size="sm" onClick={() => void onPatchConfig({ wsUrl: wsUrl.trim() }, 'WebSocket 地址已保存')}>
                  保存
                </MacButton>
              ) : null}
            </div>
          </InsetRow>

          <InsetRow
            label="OneBot 访问 Token"
            description={
              tokenConfigured
                ? `已配置（${tokenStatus?.length || '已加密'} 字符，来源：${tokenStatus?.source === 'legacy' ? '已自动读取旧 Token' : '专属目录'}）`
                : '如果 LLBot 设置了正向 WS Token，请直接粘贴到这里保存'
            }
          >
            <div className="flex items-center gap-2 w-[300px]">
              <input
                type="password"
                value={tokenDraft}
                onChange={(e) => setTokenDraft(e.target.value)}
                placeholder={tokenConfigured ? '输入新 Token 覆盖' : '粘贴 OneBot Token'}
                className="mac-input !py-1.5 !text-[12.5px]"
              />
              <MacButton variant="primary" size="sm" disabled={savingToken || !tokenDraft.trim()} onClick={() => void saveToken(tokenDraft)}>
                <KeyRound className="h-3.5 w-3.5" /> 保存
              </MacButton>
            </div>
          </InsetRow>

          <InsetRow
            label="插件专属数据目录"
            description="配置、Token、统一表情库、记忆与工作板均集中存放在此单独目录（绝对路径）"
          >
            <div className="flex items-center gap-2 w-[320px]">
              <FolderOpen className="h-4 w-4 text-[var(--c-ink-3)] shrink-0" />
              <input
                value={dataDir}
                onChange={(e) => setDataDir(e.target.value)}
                placeholder="默认：~/qq-bot/cindy-qq-bridge"
                className="mac-input !py-1.5 !text-[12px]"
              />
              {dataDir.trim() !== (config.dataDir || runtime.dataDir || '') ? (
                <MacButton variant="primary" size="sm" onClick={() => void onPatchConfig({ dataDir: dataDir.trim() }, '专属数据目录已更新')}>
                  应用
                </MacButton>
              ) : null}
            </div>
          </InsetRow>

          <InsetRow label="启动时自动连接" description="打开 Cindy 时自动建立 QQ 连接">
            <MacSwitch checked={config.autoConnect} onChange={(autoConnect) => void onPatchConfig({ autoConnect })} />
          </InsetRow>

          <div className="mac-inset-row !flex-col !items-stretch !gap-2">
            <div>
              <div className="text-[13px] font-medium text-[var(--c-ink)]">主人 QQ 白名单</div>
              <div className="mt-0.5 text-[11.5px] text-[var(--c-ink-3)]">仅白名单内且与 Cindy 配对核验一致的 QQ 账号拥有主人直通与审批放行权限</div>
            </div>
            <TagInput values={config.ownerUins} onChange={(ownerUins) => void onPatchConfig({ ownerUins }, '主人白名单已更新')} />
          </div>

          <InsetRow label="允许主人 QQ 私聊" description="配对后直连 Cindy 伙伴主对话，复用原生记忆与工具">
            <MacSwitch checked={config.allowOwnerPrivate} onChange={(allowOwnerPrivate) => void onPatchConfig({ allowOwnerPrivate })} />
          </InsetRow>

          <InsetRow label="允许访客私聊" description="默认关闭；开启后陌生人私聊运行在隔离零工具会话中">
            <MacSwitch checked={config.allowGuestPrivate} onChange={(allowGuestPrivate) => void onPatchConfig({ allowGuestPrivate })} />
          </InsetRow>

          <InsetRow label="连接操作" description="一键启动本机 LLBot、重连、刷新群列表或检测语音编码器">
            <div className="flex flex-wrap items-center gap-2">
              {config.carrier === 'llbot' ? (
                <MacButton variant="primary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('launch_llbot')}>
                  <Play className="h-3.5 w-3.5" /> {busyAction === 'launch_llbot' ? '启动中…' : '启动并连接 LLBot'}
                </MacButton>
              ) : null}
              <MacButton variant={config.carrier === 'llbot' ? 'secondary' : 'primary'} size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('reconnect')}>
                <Wifi className="h-3.5 w-3.5" /> 连接 / 重连
              </MacButton>
              <MacButton variant="secondary" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('refresh_groups')}>
                刷新群列表
              </MacButton>
              <MacButton variant="ghost" size="sm" disabled={busyAction !== null} onClick={() => void onRuntimeAction('probe_voice')}>
                <Mic className="h-3.5 w-3.5" /> 语音自检
              </MacButton>
            </div>
          </InsetRow>
        </div>
      </div>

      <PersonaSettings config={config} save={onPatchConfig}/>

      {/* 3. Global Companion Preferences */}
      <div>
        <SectionTitle title="全局陪伴偏好" subtitle="塑造自然不打扰的聊天节奏与默认表现" />
        <div className="mac-inset-group">
          <InsetRow label="导入 QQ 设置" description="读取设置 JSON，校验成功后应用到当前实例。">
            <input aria-label="导入 QQ 设置" type="file" accept=".json,application/json" className="mac-input !w-[225px]" onChange={async event => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = '';
              if (!file) return;
              try {
                if (file.size > 256 * 1024) throw Error('QQ 设置文件不能超过 256 KiB');
                const raw = JSON.parse(await file.text());
                await rpc('import_config', { raw, expectedConfigVersion: snap.configVersion });
                await onRefresh();
                onToast('QQ 设置已导入');
              } catch (error) {
                onToast(error instanceof Error ? error.message : 'QQ 设置导入失败', 'err');
              }
            }} />
          </InsetRow>

          <InsetRow label="伙伴名称与称呼" description="用于页面展示与群内喊名字唤醒">
            <div className="flex items-center gap-2">
              <input
                value={botName}
                onChange={(e) => setBotName(e.target.value)}
                onBlur={() => botName.trim() && botName.trim() !== config.botName && void onPatchConfig({ botName: botName.trim() }, '伙伴名称已更新')}
                className="mac-input !w-[110px] !py-1.5 !text-[12.5px]"
              />
              <input
                value={ownerCall}
                onChange={(e) => setOwnerCall(e.target.value)}
                onBlur={() => ownerCall.trim() && ownerCall.trim() !== config.ownerCall && void onPatchConfig({ ownerCall: ownerCall.trim() }, '称呼已更新')}
                className="mac-input !w-[100px] !py-1.5 !text-[12.5px]"
              />
            </div>
          </InsetRow>

          <InsetRow label="个性签名" description="显示在「今天」顶部卡片的默认陪伴语">
            <input
              value={motto}
              onChange={(e) => setMotto(e.target.value)}
              onBlur={() => motto !== (config.motto || '') && void onPatchConfig({ motto }, '签名已更新')}
              className="mac-input !w-[280px] !py-1.5 !text-[12.5px]"
            />
          </InsetRow>

          <InsetRow label="伙伴主对话模型" description="跟随 Cindy 伙伴主对话设置">
            <span className="text-[12px]">{companion?.routes?.canonical?.actual.model ?? '尚无型号回执'}</span>
          </InsetRow>
          {routeSettings.map(([field,label]) => {
            const group=field==='defaultModelRoute';
            const unavailable=!group&&!oneshot.available;
            const description=group&&!supportsRemoteRoutes(snap,'im')
              ? companion?.capabilities?.imRemoteRoutes?.reason || '群聊仅支持本机模型，包含本机插件提供的模型'
              : unavailable ? oneshot.reason || '此宿主不支持按用途单次选模' : undefined;
            return <InsetRow key={field} label={label} description={description}>
              <div className="flex flex-wrap gap-2">
                <MacButton size="sm" disabled={modelBusy||unavailable} onClick={event => void pickModel(event.currentTarget,field)}>
                  {unavailable?'暂不可选':formatModelName(config[field],field==='exploreModelRoute'||field==='reviewModelRoute'?'跟随生活模型':'使用默认模型')}
                </MacButton>
                {group&&config[field]&&<MacButton size="sm" disabled={modelBusy} onClick={()=>void onPatchConfig({defaultModelRoute:null},'已恢复群聊默认模型')}>清除覆盖</MacButton>}
              </div>
            </InsetRow>;
          })}
          <EmotionModelSetting selected={config.emotionDecisionModel} latest={companion?.emotionClassification}
            save={model=>onPatchConfig({emotionDecisionModel:model},model?'情感分类模型已保存':'已恢复原情感判断')}/>
          <InsetRow label="心流检查间隔" description={companion?.nextPulseAt ? `下次检查 ${formatClockTime(companion.nextPulseAt)}` : '60–360 分钟，无新动静时保持安静'}>
            <form className="flex items-center gap-2" onSubmit={event => {
              event.preventDefault();
              const value = Number(pulseDraft.trim());
              if (!/^\d+$/.test(pulseDraft.trim()) || value < 60 || value > 360) {
                onToast('请输入 60–360 的整数分钟','err'); return;
              }
              void patchLife({pulseMinutes:value});
            }}>
              <input aria-label="心流检查间隔" inputMode="numeric" value={pulseDraft} onChange={event => setPulseDraft(event.target.value)} className="mac-input !w-20" />
              <MacButton type="submit" size="sm">保存</MacButton>
            </form>
          </InsetRow>
          <InsetRow label="相处模式">
            <MacSegmented<'adaptive' | 'work'> value={config.life.workMode ?? 'adaptive'} options={[{value:'adaptive',label:'自适应'},{value:'work',label:'工作'}]} onChange={workMode => void patchLife({workMode})}/>
          </InsetRow>
          <InsetRow label="日记" description="按上海时间保存">
            <div className="flex items-center gap-2">
              <Dropdown label="日记时间" value={String(config.life.diaryHour)} options={hourOptions}
                onChange={value=>void patchLife({diaryHour:Number(value)})} />
              <MacSwitch checked={config.life.diaryEnabled} onChange={diaryEnabled => void patchLife({diaryEnabled})}/>
            </div>
          </InsetRow>
          <InsetRow label="日常活跃时段">
            <div className="flex items-center gap-2">
              {(['activeStartHour','activeEndHour'] as const).map((field,index)=><Dropdown key={field}
                label={index ? '活跃结束时间' : '活跃开始时间'} value={String(config.life[field])} options={hourOptions}
                onChange={value=>void patchLife({[field]:Number(value)})} />)}
            </div>
          </InsetRow>
          <InsetRow label="探索最短间隔" description="0 使用默认间隔，单位为分钟">
            <form className="flex items-center gap-2" onSubmit={event => {
              event.preventDefault();
              const interval = Number(exploreDraft.trim());
              const min = Math.max(60,config.life.exploreMinMinutes ?? 0,config.life.minWakeMinutes ?? 0);
              if (!/^\d+$/.test(exploreDraft.trim()) || interval !== 0 && (interval < min || interval > 1440)) {
                onToast(`请输入 0 或 ${min}–1440 的整数分钟`,'err'); return;
              }
              void patchLife({exploreIntervalMinutes:interval});
            }}>
              <input aria-label="探索最短间隔" inputMode="numeric" className="mac-input !w-20" value={exploreDraft} onChange={event => setExploreDraft(event.target.value)} />
              <MacButton type="submit" size="sm">保存</MacButton>
            </form>
          </InsetRow>
          <InsetRow label="自主探索"><MacSwitch checked={config.life.curiosityEnabled !== false} onChange={curiosityEnabled => void patchLife({curiosityEnabled})}/></InsetRow>
          <InsetRow label="每日复盘" description={companion?.lastReviewDay ? `上次复盘 ${companion.lastReviewDay}` : undefined}><MacSwitch checked={config.life.reflectionEnabled !== false} onChange={reflectionEnabled => void patchLife({reflectionEnabled})}/></InsetRow>
          <InsetRow label="兴趣主题" description="最多 10 个主题，每项 1–32 字">
            <TagInput values={config.life.interests ?? []} digitsOnly={false} placeholder="输入兴趣后按回车" onChange={interests => {
              if (!interests.length || interests.length > 10 || interests.some(value => value.length > 32)) {
                onToast('请保留 1–10 个主题，每项 1–32 字','err'); return;
              }
              void patchLife({interests});
            }}/>
          </InsetRow>
          <InsetRow label="偏好修改历史" description="查看修改来源与字段，撤销前会校验当前版本">
            <MacButton size="sm" disabled={historyBusy} onClick={() => void readHistory()}>读取</MacButton>
          </InsetRow>
          {history && !history.items.length && <p className="p-3 text-[12px]">暂无偏好修改记录</p>}
          {history?.items.map((change,index) => {
            const superseded = history.items.slice(0,index).some(newer => newer.keys.some(key => change.keys.includes(key)));
            const actor = change.actor === 'owner' ? '主人' : change.actor === 'companion' ? '伙伴' : '定时任务';
            return <InsetRow key={change.id} label={change.reason}
                description={`${actor} · ${formatRelativeTime(change.at)} · ${change.keys.join('、')}`}>
              <MacButton size="sm" disabled={historyBusy || superseded} onClick={() => void readHistory(undefined,change.id)}>撤销</MacButton>
            </InsetRow>;
          })}
          {history?.nextCursor && <div className="p-3"><MacButton size="sm" disabled={historyBusy} onClick={() => void readHistory(history.nextCursor!)}>加载更多</MacButton></div>}
          <InsetRow label="允许闲聊群主动分享" description="仅在智能模式的活跃闲聊群，且有同群话题依据时尝试。工作群保持安静。">
            <MacSwitch checked={!!config.life.proactiveGroupEnabled} onChange={proactiveGroupEnabled=>void onPatchConfig({life:{...config.life,proactiveGroupEnabled}})}/>
          </InsetRow>
          <InsetRow label="语音和视频转写" description="填入支持 audio.transcribe 的 Cindy 模型 ID 后，会把收到的音频交给该模型处理。留空关闭。">
            <input className="w-48 rounded-lg bg-transparent border border-[var(--c-hairline)] p-2" placeholder="未启用" value={asr} onChange={e=>setAsr(e.target.value)} onBlur={()=>asr.trim()!==(config.transcriptionModel||'') && void onPatchConfig({transcriptionModel:asr.trim()})}/>
          </InsetRow>
          <InsetRow label="主人私聊短语音" description="仅在明确要求用语音回复时朗读，最多 240 字">
            <MacSwitch checked={!!config.privateVoiceEnabled} onChange={privateVoiceEnabled=>void onPatchConfig({privateVoiceEnabled})}/>
          </InsetRow>
          <InsetRow label="单轮最多气泡数" description="群聊回复上限，填写 1–16 的整数。默认 3 条。">
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={async (event) => {
                event.preventDefault();
                if (!validMaxBubbles || savingMaxBubbles || maxBubbles === config.maxBubbles) return;
                setSavingMaxBubbles(true);
                try {
                  await onPatchConfig({ maxBubbles }, '单轮最多气泡数已保存');
                } finally {
                  setSavingMaxBubbles(false);
                }
              }}
            >
              <input
                type="text"
                inputMode="numeric"
                aria-label="单轮最多气泡数"
                aria-invalid={!validMaxBubbles}
                aria-describedby={!validMaxBubbles ? 'max-bubbles-error' : undefined}
                disabled={savingMaxBubbles}
                value={maxBubblesDraft}
                onChange={(e) => setMaxBubblesDraft(e.target.value)}
                className="mac-input !w-[64px] !py-1.5 !text-[12.5px]"
              />
              <MacButton type="submit" variant="primary" size="sm" disabled={!validMaxBubbles || savingMaxBubbles || maxBubbles === config.maxBubbles}>
                保存
              </MacButton>
              {!validMaxBubbles && (
                <span id="max-bubbles-error" role="status" className="text-[11px] text-[var(--c-red)]">请输入 1–16 的整数</span>
              )}
            </form>
          </InsetRow>

          <InsetRow label="2 小时心流与未回应退避" description="先纯代码检查新证据或到期约定，连续未回自动停发不打扰">
            <MacSwitch checked={config.life.enabled} onChange={(enabled) => void onPatchConfig({ life: { ...config.life, enabled } })} />
          </InsetRow>

          <InsetRow label="主动找内容" description="只读已保存的公开网页。没有原文可引用时不生成发现。">
            <MacSwitch checked={config.life.forageEnabled !== false} onChange={(forageEnabled) => void onPatchConfig({ life: { ...config.life, forageEnabled } })} />
          </InsetRow>

          <InsetRow label="公开来源" description="每行一个公开网页地址，最多 30 个。留空暂停查找。">
            <form className="flex items-end gap-2" onSubmit={async (event) => {
              event.preventDefault();
              try {
                const urls = feeds.split(/\r?\n/).map(value => value.trim()).filter(Boolean);
                await rpc('life.set_feed_urls', { urls });
                await onRefresh();
                onToast('公开来源已保存');
              } catch (error) {
                onToast(error instanceof Error ? error.message : '公开来源保存失败', 'err');
              }
            }}>
              <textarea aria-label="公开来源" rows={2} value={feeds} onChange={event => setFeeds(event.target.value)} className="mac-input !w-[200px]" />
              <MacButton type="submit" size="sm">保存</MacButton>
            </form>
          </InsetRow>

          <InsetRow label="私密睡前归档" description="按北京时间，每天在设定时刻后整理新增日志并保留原文。">
            <div className="flex items-center gap-2">
              <Dropdown label="睡前归档小时" value={String(config.life.sleepHour ?? 3)} options={hourOptions}
                onChange={value=>void onPatchConfig({life:{...config.life,sleepHour:Number(value)}})} />
              <MacSwitch checked={config.life.sleepConsolidationEnabled !== false}
                onChange={(sleepConsolidationEnabled) => void onPatchConfig({ life: { ...config.life, sleepConsolidationEnabled } })} />
            </div>
          </InsetRow>

          <InsetRow label="自动收录表情到统一库" description="群里收到的好玩图片自动进入统一表情库打标">
            <MacSwitch checked={config.autoCollectStickers} onChange={(autoCollectStickers) => void onPatchConfig({ autoCollectStickers })} />
          </InsetRow>
          <InsetRow label="图片表情包发送" description="单个群可以覆盖这个默认设置。">
            <Dropdown label="默认图片表情包发送" value={config.stickerSendMode ?? 'natural'}
              options={[{value:'natural',label:'按语境发送'},{value:'requested',label:'有请求才发送'},{value:'off',label:'关闭发送'}]}
              onChange={stickerSendMode=>void onPatchConfig({stickerSendMode})} />
          </InsetRow>
          <InsetRow label="长文合并转发" description="对方明确选择合订后，可以把长回复发成一份聊天记录。">
            <MacSwitch checked={config.forwardLongReport!==false} onChange={forwardLongReport=>void onPatchConfig({forwardLongReport})} />
          </InsetRow>

          {config.autoCollectStickers && (
            <InsetRow label="表情视觉模型" description="复用插件详情中的后台任务。缺少后台权限或图片能力时，表情保留在待打标列表。">
              <MacButton size="sm" disabled={modelBusy} onClick={event => void pickModel(event.currentTarget,'stickerVisionModelRoute')}>
                {formatModelName(config.stickerVisionModelRoute, '跟随插件默认模型')}
              </MacButton>
            </InsetRow>
          )}

          <InsetRow label="新群默认允许短语音" description="单个群仍可在「群聊」页独立开关与限频">
            <MacSwitch
              checked={voiceDef.enabledByDefault}
              onChange={(enabledByDefault) => void onPatchConfig({ voiceDefaults: { ...voiceDef, enabledByDefault } })}
            />
          </InsetRow>
        </div>
      </div>

      <div>
        <SectionTitle title="公开探索预算" />
        {!integration(snap,'search').available&&<p className="mb-2 text-[12px]">搜索适配器不可用 · {integration(snap,'search').reason||'宿主未接通授权搜索'}</p>}
        <ExploreSettings value={config.life.explore} save={explore=>patchLife({explore})} onToast={onToast}/>
      </div>

      {/* 4. Collapsible Advanced & Diagnostics */}
      <div>
        <button
          type="button"
          onClick={() => setDiagOpen((v) => !v)}
          className="w-full flex items-center justify-between rounded-[14px] border border-[var(--c-hairline)] px-4 py-3 text-left hover:bg-[var(--c-hover)] transition-colors cursor-pointer"
          style={{ background: 'var(--c-inset)' }}
        >
          <div className="flex items-center gap-2.5">
            <Terminal className="h-4 w-4 text-[var(--c-ink-2)]" />
            <div>
              <div className="text-[13px] font-semibold text-[var(--c-ink)]">高级与诊断（耗时统计 · 独立沙盒）</div>
              <div className="text-[11.5px] text-[var(--c-ink-3)]">平时折叠收起；需要排查某群不回或测试本地模拟时展开</div>
            </div>
          </div>
          {diagOpen ? <ChevronDown className="h-4 w-4 text-[var(--c-ink-3)]" /> : <ChevronRight className="h-4 w-4 text-[var(--c-ink-3)]" />}
        </button>

        {diagOpen ? (
          <div className="mt-3 flex flex-col gap-4 animate-view">
            {snap.metrics ? (
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center gap-2 px-0.5 text-[12px] font-semibold text-[var(--c-ink)]">
                  <Activity className="h-3.5 w-3.5" style={{ color: 'var(--c-blue)' }} />
                  <span>分段实测耗时（p50 / p95）</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <MetricTable label="普通 @" data={snap.metrics.mention} />
                  <MetricTable label="智能接话" data={snap.metrics.smart} />
                  <MetricTable label="短语音" data={snap.metrics.voice} />
                </div>
              </div>
            ) : null}

            <div className="rounded-[15px] border p-4 flex flex-col gap-3" style={{ background: 'var(--c-amber-bg)', borderColor: 'color-mix(in srgb, var(--c-amber) 28%, transparent)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <FlaskConical className="h-4 w-4" style={{ color: 'var(--c-amber)' }} />
                  <span className="text-[13px] font-semibold text-[var(--c-ink)]">独立本地调试沙盒</span>
                </div>
                <Pill tone="amber">仅本地模拟 · 绝不向真实 QQ 发送</Pill>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <input value={sandboxGroupId} onChange={(e) => setSandboxGroupId(e.target.value)} placeholder="模拟群号" className="mac-input !w-[140px] !py-1.5 !text-[12.5px]" />
                <MacSegmented<'member' | 'owner'>
                  value={sandboxIsOwner ? 'owner' : 'member'}
                  options={[
                    { value: 'member', label: '模拟群友' },
                    { value: 'owner', label: '模拟主人' },
                  ]}
                  onChange={(v) => setSandboxIsOwner(v === 'owner')}
                />
              </div>

              <div className="flex items-center gap-2">
                <input
                  value={sandboxText}
                  onChange={(e) => setSandboxText(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void runSandbox()}
                  placeholder="输入一条模拟群消息，测试策略与回复效果"
                  className="mac-input !py-1.5"
                />
                <MacButton variant="primary" size="sm" disabled={sandboxBusy || !sandboxText.trim()} onClick={() => void runSandbox()}>
                  <Send className="h-3.5 w-3.5" /> {sandboxBusy ? '模拟中…' : '模拟'}
                </MacButton>
              </div>

              {sandboxResult ? (
                <div className="rounded-xl px-3.5 py-2.5 text-[12.5px] text-[var(--c-ink)] selectable border border-[var(--c-hairline)]" style={{ background: 'var(--c-inset)' }}>
                  {sandboxResult}
                </div>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      <WorkGrants groups={snap.groups} />
      <AboutOpenSource />
    </div>
  );
}
