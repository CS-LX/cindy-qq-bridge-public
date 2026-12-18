import type { AppConfig, AppSnapshot, Availability, IntegrationName, MemoryTimelineItem, ModelRoute, StickerItem, TokenStatus, TraceItem } from '../types';

declare global {
  interface Window {
    cindyUI?: {
      pickModel?: (opts: {
        anchor?: { x: number; y: number; width: number; height: number };
        allowRemote?: boolean;
        initial?: ModelRoute;
        clearOption?: { label: string; selected: boolean };
      }) => Promise<PickerResult>;
      supportsClearOption?: boolean;
    };
  }
}

interface PickerResult {
  ok?: boolean;
  route?: ModelRoute | null;
  cleared?: boolean;
  errorCode?: string;
  message?: string;
}

export function supportsRemoteRoutes(snap: AppSnapshot, purpose: 'im' | 'tasks' = 'tasks'): boolean {
  if (purpose==='im') return snap.companion?.capabilities?.imRemoteRoutes?.available === true;
  return (snap.companion?.capabilities?.remoteRoutes?.available ?? snap.runtime.remoteRoutes) === true;
}

export function oneshotRoutes(snap: AppSnapshot): Availability {
  return snap.companion?.capabilities?.oneshotRoutes ?? {available:false,reason:'当前宿主尚未确认单次选模能力'};
}

export function integration(snap: AppSnapshot,name: IntegrationName): Availability {
  return snap.companion?.integrations?.[name] ?? snap.integrations?.[name] ?? {available:false,reason:'宿主尚未确认可用'};
}

const CHANNEL_NAME = 'cindy-qq-bridge';
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;

interface PendingEntry {
  resolve: (data: any) => void;
  reject: (err: Error & { code?: string; currentVersion?: number }) => void;
}

const pending = new Map<string, PendingEntry>();
const stateListeners = new Set<(state: AppSnapshot, revision: number) => void>();

let reqSeq = 0;
function nextReqId(): string {
  reqSeq += 1;
  return `req_${Date.now().toString(36)}_${reqSeq.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function isPreviewMode(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('preview') === '1';
  } catch {
    return false;
  }
}

// Allow ?theme=dark or ?theme=light for visual QA only; production follows Cindy host color-scheme
try {
  const qs = new URLSearchParams(window.location.search);
  const forcedTheme = qs.get('theme');
  if (forcedTheme === 'dark' || forcedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', forcedTheme);
  }
  if (qs.get('preview') === '1') {
    document.documentElement.setAttribute('data-preview-bg', '1');
  }
} catch {
  // ignore
}

if (channel) {
  channel.addEventListener('message', (ev: MessageEvent) => {
    const msg = ev.data;
    if (!msg || msg.dir !== 'brain->ui') return;
    if (msg.reqId && pending.has(msg.reqId)) {
      const entry = pending.get(msg.reqId)!;
      pending.delete(msg.reqId);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        const err = new Error(msg.error || '操作失败') as Error & { code?: string; currentVersion?: number };
        if (msg.code) err.code = msg.code;
        if (typeof msg.currentVersion === 'number') err.currentVersion = msg.currentVersion;
        entry.reject(err);
      }
      return;
    }
    if (msg.type === 'state-update' && msg.state) {
      const rev = Number(msg.revision || msg.state.revision || 0);
      for (const fn of stateListeners) {
        try {
          fn(msg.state as AppSnapshot, rev);
        } catch {
          // Isolate listener errors
        }
      }
    }
  });
}

export function onStatePush(fn: (state: AppSnapshot, revision: number) => void): () => void {
  stateListeners.add(fn);
  return () => {
    stateListeners.delete(fn);
  };
}

export async function wakeBrain(): Promise<void> {
  if (isPreviewMode()) return;
  try {
    await fetch('/wake', { method: 'GET' });
  } catch {
    // Non-fatal in standalone preview
  }
}

/* Preview fixture strictly gated behind ?preview=1 for Light/Dark visual QA */
let previewState: AppSnapshot | null = null;
let previewTokenStatus: TokenStatus = {
  configured: true,
  source: 'dedicated',
  length: 32,
  dataDir: 'C:/Users/Demo/qq-bot/cindy-qq-bridge',
};

function buildPreviewSnapshot(): AppSnapshot {
  const now = Date.now();
  return {
    revision: 14,
    configVersion: 3,
    config: {
      carrier: 'llbot',
      wsUrl: 'ws://127.0.0.1:3001',
      dataDir: 'C:/Users/Demo/qq-bot/cindy-qq-bridge',
      autoConnect: true,
      ownerUins: ['10001'],
      allowOwnerPrivate: true,
      allowGuestPrivate: false,
      allowMemberAt: true,
      botName: '小汐',
      motto: '爱看热闹、记得住梗，也能陪你把正事做成',
      ownerCall: '主人',
      systemPrompt: '自然机灵、不端着；闲聊简短有梗，正事靠谱直给。',
      maxBubbles: 3,
      pokeAndMedia: true,
      linkPreviewEnabled: true,
      contextLimit: 24,
      smartChimeCooldownSec: 60,
      smartChimeBatchWindowMs: 2200,
      autoCollectStickers: true,
      maxCollectedStickers: 400,
      voiceDefaults: { enabledByDefault: false, maxChars: 240, dailyLimit: 12, cooldownSec: 45 },
      groupPolicies: {
        '88421001': {
          mode: 'smart',
          label: '核心研发群',
          modelRoute: { model: 'hydrogen-low', label: 'Hydrogen · 低思考' },
          smartChimeCooldownSec: 60,
          voice: { enabled: true, maxChars: 240, dailyLimit: 10, cooldownSec: 60 },
          memoryScope: 'group_and_public',
        },
        '88421002': {
          mode: 'mention',
          label: '摸鱼吹水群',
          modelRoute: { model: 'hydrogen-low', label: 'Hydrogen · 低思考' },
          voice: { enabled: true, maxChars: 180, dailyLimit: 15, cooldownSec: 30 },
          memoryScope: 'group',
        },
        '88421003': {
          mode: 'observe',
          label: '公告情报站',
          memoryScope: 'group',
        },
      },
      life: {
        enabled: true,
        activeStartHour: 9,
        activeEndHour: 23,
        diaryEnabled: true,
        diaryHour: 23,
        proactiveDmEnabled: true,
        quietStartHour: 0,
        quietEndHour: 8,
        dailyProactiveLimit: 3,
        proactiveMinGapMinutes: 120,
        proactiveGroupEnabled: true,
        proactiveGroupCooldownMinutes: 180,
        proactiveGroupDailyLimit: 2,
      },
    },
    runtime: {
      connected: true,
      loggedIn: true,
      running: true,
      carrier: 'llbot',
      selfId: '3890123456',
      selfName: '小汐',
      wsUrl: 'ws://127.0.0.1:3001',
      dataDir: 'C:/Users/Demo/qq-bot/cindy-qq-bridge',
      tokenConfigured: true,
      statusMessage: 'QQ 已在线',
      lastError: null,
      startedAt: now - 3600_000 * 5,
      companionImSupported: true,
      activeBindingCount: 1,
      canReply: true,
      blockReason: null,
    },
    nativeBindings: [
      {
        id: 'bind_xiaoxi',
        botId: 'bot_xiaoxi',
        botName: '小汐',
        ownerPaired: true,
        allowGroupPluginTools: false,
        status: 'connected',
        detail: 'QQ 在线 · 已配对主人私聊',
      },
    ],
    lanes: [
      {
        botId: 'bot_xiaoxi',
        routeKey: 'qq:group:88421001',
        sessionId: 'sess_dev_group',
        title: '核心研发群',
        target: 'channel',
        chatType: 'group',
        isOwnerLane: false,
        revision: 4,
        requestedModel: { model: 'hydrogen-low', label: 'Hydrogen · 低思考' },
        effectiveModel: { model: 'hydrogen-low', label: 'Hydrogen · 低思考' },
        lastActiveAt: now - 180_000,
      },
    ],
    groups: [
      {
        groupId: '88421001',
        groupName: '核心研发群',
        memberCount: 28,
        todayMessages: 64,
        lastActiveAt: now - 180_000,
        canReply: true,
        workState: {
          summary: '正在跟进合并转发视频解析与新界面联调，主脑已验证关键帧提取方案。',
          recentConclusions: [
            { id: 'c1', text: '合并转发内嵌 MP4 预览已完成帧提取与摘要，开发群可直接查看解析结果。', deliveredAt: now - 1800_000 },
          ],
        },
      },
      {
        groupId: '88421002',
        groupName: '摸鱼吹水群',
        memberCount: 53,
        todayMessages: 112,
        lastActiveAt: now - 1400_000,
        canReply: true,
        workState: { summary: '周末约联机打本，大家在吵选什么职业。' },
      },
      {
        groupId: '88421003',
        groupName: '公告情报站',
        memberCount: 19,
        todayMessages: 6,
        lastActiveAt: now - 7200_000,
        canReply: false,
        blockReason: '当前群策略为「旁听」，仅记录公开语境，不会主动回复',
      },
    ],
    tickets: [
      {
        id: 'tkt_101',
        groupId: '88421001',
        groupName: '核心研发群',
        requesterId: '20481122',
        requesterName: '阿哲',
        requesterIsOwner: false,
        sourceMessageId: 'msg_99182',
        summary: '群友反馈转发里的长音频转写偶尔截断，希望排查 60 秒以上语音段',
        detail: '原消息附带一条 78 秒 SILK 语音转发，群前台已登记待主人放行后交由主脑排查。',
        status: 'pending_review',
        createdAt: now - 420_000,
        updatedAt: now - 420_000,
      },
    ],
    pendingApprovals: [],
    stickerStats: { total: 64, tagged: 61, pending: 3 },
    life: {
      affect: { mood: 82, energy: 76, patience: 88, missingOwner: 44, socialUrge: 63 },
      innerMonologue: '今天在研发群帮阿哲记下了语音截断的线索，等主人拍板就能拉主脑把根因挖出来。',
      lastHeartbeatAt: now - 2400_000,
      nextHeartbeatAt: now + 4800_000,
      backoffStatus: { pausedSessions: 0, summary: '节奏正常，无退避中的会话' },
      arcs: [
        {
          id: 'arc_1',
          title: '周末和群友开黑的新副本攻略',
          category: 'game',
          status: 'active',
          progress: '看到二阶段机制，准备周五晚上再轻问一句组队情况',
          feeling: '期待又有点怕坑队友',
          shareableInGroup: true,
          updatedAt: now - 3600_000,
        },
        {
          id: 'arc_2',
          title: '打磨 QQ 伙伴通道的主题与顺滑体验',
          category: 'thought',
          status: 'active',
          progress: '已完成明暗色自适应与独立数据目录收口',
          feeling: '神清气爽',
          shareableInGroup: false,
          updatedAt: now - 900_000,
        },
      ],
      recentPublicEvents: [
        {
          id: 'ev_1',
          groupId: '88421001',
          groupName: '核心研发群',
          title: '合并转发视频预览已回写结论',
          summary: '主脑验收通过后，已把公开结论写进本群工作板并回复原消息。',
          source: '工单结案',
          at: now - 1800_000,
        },
        {
          id: 'ev_2',
          groupId: '88421002',
          groupName: '摸鱼吹水群',
          title: '接住了大家关于“周五加不加班”的梗',
          summary: '挑了一张摊平猫猫表情回群，大家反响挺乐呵，没有刷屏。',
          source: '群聊互动',
          at: now - 3100_000,
        },
      ],
    },
    metrics: {
      mention: {
        inbound: { p50: 18, p95: 42, samples: 38 },
        preprocess: { p50: 120, p95: 380, samples: 38 },
        queue: { p50: 65, p95: 410, samples: 38 },
        inference: { p50: 1850, p95: 3420, samples: 38 },
        fetch: { p50: 210, p95: 540, samples: 38 },
        deliver: { p50: 95, p95: 220, samples: 38 },
      },
    },
  };
}

let previewStickers: StickerItem[] = [
  { id: 'stk_1', caption: '摊平摆烂猫猫', moods: ['放松', '调侃'], usageHint: '加班或喊累时贴一张', status: 'tagged', createdAt: Date.now() - 86400_000 },
  { id: 'stk_2', caption: '认真记小本本', moods: ['干活', '收到'], usageHint: '答应帮人记事或跟进时', status: 'tagged', createdAt: Date.now() - 43200_000 },
  { id: 'stk_3', caption: '暗中观察探头', moods: ['吃瓜', '旁听'], usageHint: '群里突然爆瓜时冒个泡', status: 'tagged', createdAt: Date.now() - 21600_000 },
  { id: 'stk_4', caption: '星星眼夸夸', moods: ['开心', '赞美'], usageHint: '有人秀出好作品时夸奖', status: 'tagged', createdAt: Date.now() - 7200_000 },
  { id: 'stk_5', caption: '疑问歪头小狗', moods: ['困惑', '反问'], usageHint: '没听懂对方在说什么时', status: 'pending', createdAt: Date.now() - 1800_000 },
];

let previewTimeline: MemoryTimelineItem[] = [
  {
    id: 'mem_1',
    kind: 'event',
    title: '合并转发视频预览已回写结论',
    content: '在核心研发群完成了合并转发视频关键帧解析的公开回执，群友已确认可用。',
    sourceLabel: '核心研发群 · 公开经历',
    sourceGroupId: '88421001',
    visibility: 'group',
    weight: 94,
    at: Date.now() - 1800_000,
    editable: true,
    forgettable: true,
  },
  {
    id: 'mem_2',
    kind: 'memory',
    title: '群友阿哲常负责音频排查',
    content: '在核心研发群里阿哲经常测试语音和音频链路，语气偏直接但很靠谱。',
    sourceLabel: '核心研发群 · 成员印象',
    sourceGroupId: '88421001',
    visibility: 'group',
    weight: 78,
    at: Date.now() - 86400_000,
    editable: true,
    forgettable: true,
  },
  {
    id: 'mem_3',
    kind: 'memory',
    title: '主人偏好跟随 Cindy 明暗色主题',
    content: '界面需与 Cindy 风格统一、左右对称平衡，自动随明暗主题切换。',
    sourceLabel: '主人私聊 · 偏好记录',
    sourceGroupId: null,
    visibility: 'private',
    weight: 100,
    at: Date.now() - 3600_000,
    editable: true,
    forgettable: true,
  },
];

const previewTraces: Array<TraceItem & {source?:string;problem?:string}> = [
  { at: Date.now() - 120_000, groupId: '88421003', stage: 'policy_gate', decision: 'ignore', message: '策略为「旁听」，仅记录公开语境', reason: 'mode=observe' },
  { at: Date.now() - 240_000, groupId: '88421001', stage: 'outbound', decision: 'delivered', message: '单轮直出 1 条文本 + 1 张统一库表情', reason: 'latency=2180ms' },
  { at: Date.now() - 60_000, source:'private', problem:'session', stage:'turn_timing', decision:'error', message:'私聊输出等待超限', timing:{judgment:620,generation:1280,delivery:null} },
  { at: Date.now() - 30_000, source:'runtime', problem:'media', stage:'sticker_vlm', decision:'error', message:'表情文件缺失' },
];

async function previewRpc<T>(action: string, payload: Record<string, unknown>): Promise<T> {
  if (!previewState) previewState = buildPreviewSnapshot();
  await new Promise((r) => setTimeout(r, 60));

  switch (action) {
    case 'get_state':
    case 'native.refresh':
      return structuredClone(previewState) as T;
    case 'onebot.token_status':
      return structuredClone(previewTokenStatus) as T;
    case 'onebot.set_token': {
      const tk = String(payload.token || '').trim();
      previewTokenStatus = {
        configured: Boolean(tk),
        source: tk ? 'dedicated' : 'none',
        length: tk.length,
        dataDir: previewState.runtime.dataDir,
      };
      previewState.runtime.tokenConfigured = Boolean(tk);
      return structuredClone(previewTokenStatus) as T;
    }
    case 'patch_config': {
      const expected = Number(payload.expectedConfigVersion);
      if (expected !== previewState.configVersion) {
        const err = new Error('配置已在其他位置更新，请确认最新版本后重试') as Error & { code?: string; currentVersion?: number };
        err.code = 'CONFIG_VERSION_CONFLICT';
        err.currentVersion = previewState.configVersion;
        throw err;
      }
      const patch = (payload.patch || {}) as Partial<AppConfig>;
      previewState = {
        ...previewState,
        revision: previewState.revision + 1,
        configVersion: previewState.configVersion + 1,
        config: {
          ...previewState.config,
          ...patch,
          groupPolicies: patch.groupPolicies
            ? { ...previewState.config.groupPolicies, ...patch.groupPolicies }
            : previewState.config.groupPolicies,
          life: patch.life ? { ...previewState.config.life, ...patch.life } : previewState.config.life,
          voiceDefaults: patch.voiceDefaults
            ? { ...(previewState.config.voiceDefaults || { enabledByDefault: false, maxChars: 240, dailyLimit: 12, cooldownSec: 45 }), ...patch.voiceDefaults }
            : previewState.config.voiceDefaults,
        },
      };
      for (const fn of stateListeners) fn(structuredClone(previewState), previewState.revision);
      return { ok: true, configVersion: previewState.configVersion, state: structuredClone(previewState) } as T;
    }
    case 'tickets.resolve': {
      const id = String(payload.id || '');
      const act = String(payload.action || '');
      previewState.tickets = previewState.tickets.map((t) =>
        t.id === id ? { ...t, status: act === 'approve' ? 'in_progress' : act === 'dismiss' ? 'dismissed' : 'delivered', updatedAt: Date.now() } : t,
      );
      previewState.revision += 1;
      for (const fn of stateListeners) fn(structuredClone(previewState), previewState.revision);
      return { ok: true } as T;
    }
    case 'stickers.list': {
      const q = String(payload.query || '').trim().toLowerCase();
      const status = String(payload.status || 'all');
      const items = previewStickers.filter((s) => {
        if (status !== 'all' && s.status !== status) return false;
        if (q && !`${s.caption || ''} ${(s.moods || []).join(' ')} ${s.usageHint || ''}`.toLowerCase().includes(q)) return false;
        return true;
      });
      return { items, total: items.length } as T;
    }
    case 'stickers.update': {
      const id = String(payload.id || '');
      previewStickers = previewStickers.map((s) =>
        s.id === id
          ? {
              ...s,
              caption: payload.caption !== undefined ? String(payload.caption) : s.caption,
              moods: Array.isArray(payload.moods) ? payload.moods.map(String) : s.moods,
              usageHint: payload.usageHint !== undefined ? String(payload.usageHint) : s.usageHint,
              status: 'tagged',
            }
          : s,
      );
      return { ok: true } as T;
    }
    case 'stickers.retag':
      return { queued: true } as T;
    case 'stickers.delete': {
      const id = String(payload.id || '');
      previewStickers = previewStickers.filter((s) => s.id !== id);
      return { ok: true } as T;
    }
    case 'memory.timeline': {
      const filter = String(payload.filter || 'all');
      const query = String(payload.query || '').trim().toLowerCase();
      const items = previewTimeline.filter((item) => {
        if (filter !== 'all' && item.kind !== filter) return false;
        if (query && !`${item.title} ${item.content} ${item.sourceLabel}`.toLowerCase().includes(query)) return false;
        return true;
      });
      return { items, total: items.length } as T;
    }
    case 'memory.correct': {
      const id = String(payload.id || '');
      const content = String(payload.content || '');
      previewTimeline = previewTimeline.map((m) => (m.id === id ? { ...m, content, weight: 100, at: Date.now() } : m));
      return { ok: true } as T;
    }
    case 'life.organized':
      return { rooms: [] } as T;
    case 'memory.forget': {
      const id = String(payload.id || '');
      previewTimeline = previewTimeline.filter((m) => m.id !== id);
      return { ok: true } as T;
    }
    case 'diagnostics.traces':
      return {items:previewTraces.filter(row=>(row.source??'group')===(payload.source??'group')&&
        (!payload.groupId||payload.groupId===row.groupId)&&(!payload.problem||(payload.problem==='all_errors'?row.problem:row.problem===payload.problem)))} as T;
    case 'sandbox.send':
      return { ok: true, reply: `（本地模拟）收到「${String(payload.text || '')}」，不会发往真实 QQ。`, decision: 'reply' } as T;
    default:
      return { ok: true } as T;
  }
}

export function rpc<T = any>(
  action: string,
  payload: Record<string, unknown> = {},
  opts: { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  if (isPreviewMode()) return previewRpc<T>(action, payload);

  const timeoutMs = opts.timeoutMs ?? 15000;
  const retries = opts.retries ?? 5;

  return new Promise<T>((resolve, reject) => {
    if (!channel) {
      reject(new Error('当前环境不支持 BroadcastChannel'));
      return;
    }
    const reqId = nextReqId();
    let attempts = 0;
    let retryTimer: ReturnType<typeof setInterval> | null = null;
    let done = false;

    const cleanup = () => {
      done = true;
      if (retryTimer) clearInterval(retryTimer);
      clearTimeout(timeoutTimer);
      pending.delete(reqId);
    };

    const timeoutTimer = setTimeout(() => {
      if (done) return;
      cleanup();
      reject(new Error(`请求超时：${action}`));
    }, timeoutMs);

    pending.set(reqId, {
      resolve: (data) => {
        if (done) return;
        cleanup();
        resolve(data);
      },
      reject: (err) => {
        if (done) return;
        cleanup();
        reject(err);
      },
    });

    const post = () => {
      attempts += 1;
      channel.postMessage({ dir: 'ui->brain', reqId, action, payload });
    };

    post();
    if (retries > 1) {
      retryTimer = setInterval(() => {
        if (done || attempts >= retries) {
          if (retryTimer) clearInterval(retryTimer);
          return;
        }
        void wakeBrain();
        post();
      }, 900);
    }
  });
}

export async function pickLocalModel(
  anchorEl: HTMLElement | null,
  initial?: ModelRoute | null,
  clearLabel?: string,
  allowRemote = false,
): Promise<{ ok: boolean; route?: ModelRoute | null; cleared?: boolean; cancelled?: boolean }> {
  if (isPreviewMode()) {
    return { ok: true, route: { model: 'hydrogen-low', label: 'Hydrogen · 低思考（本机）' } };
  }
  const rect = anchorEl?.getBoundingClientRect();
  const anchor = rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : undefined;

  const saved = initial && (allowRemote||!initial.agentDeviceId) && (initial.model?.trim() || initial.modelGroup?.trim()) ? initial : undefined;
  const options = { allowRemote, ...(saved ? {initial: saved} : {}) };
  const picker = window.cindyUI;
  let result: PickerResult;
  try {
    result = typeof picker?.pickModel === 'function'
      ? await picker.pickModel({
        ...options, ...(anchor ? {anchor} : {}),
        ...(picker.supportsClearOption === true && clearLabel
          ? {clearOption: {label: clearLabel, selected: !saved}} : {}),
      })
      : await rpc<PickerResult>('pick_model', options);
  } catch (error) {
    const detail = error as PickerResult | undefined;
    if (detail?.errorCode !== 'CANCELLED' && !detail?.errorCode) {
      throw new Error(typeof detail?.message === 'string' ? detail.message : '无法打开模型选择器');
    }
    result = {ok:false,errorCode:detail?.errorCode,message:detail?.message};
  }
  if (result?.ok && result.cleared) return {ok:true, cleared:true, route:null};
  if (result?.ok && result.route && (result.route.model || result.route.modelGroup)) {
    if (result.route.agentDeviceId&&!allowRemote) throw new Error('当前用途只支持本机模型');
    return {ok:true, route:result.route};
  }
  if (!result || result.errorCode === 'CANCELLED' || result.ok === false && !result.errorCode && !result.message) {
    return {ok:false, cancelled:true};
  }
  const errors: Record<string,string> = {
    BUSY:'已有一个模型选择窗口打开',
    UNAVAILABLE:'当前设备无法打开模型选择器',
    PERMISSION_DENIED:'模型来源或账号已变化，请重新选择',
    INVALID_REQUEST:'模型选择参数无效',
    RATE_LIMITED:'模型选择器暂不可用，请稍后重试',
  };
  throw new Error(result.message || errors[result.errorCode || ''] || '模型选择器未返回可用的模型');
}
