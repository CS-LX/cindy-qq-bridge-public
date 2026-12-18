# QQ 伙伴通道（v1.0.0-dev）协作契约与口径说明

> 面向 Cindy 官方原生伙伴消息平台的第一个正式 `dev` 版本。产品文案、界面与说明统一按正式产品设计口径编写，不出现“重构”“旧双槽”“迁移版”等历史工程词。

## 1. 分工与文件所有权（避免并行冲突）

| 角色 | 负责模块 | 所有权文件 |
|---|---|---|
| 宿主与编排 | 复杂核心编排与原生 IM 宿主通道 | `main.js`、`lib/host-im.cjs`、`lib/inbound.cjs`、`lib/context-builder.cjs`、`lib/outbound.cjs`、`lib/tickets.cjs`、`lib/companion-life.cjs`、`ghost.json`、`defaults.json`、`test/v1-orchestration.test.cjs` |
| Worker 与存储 | 常规底层能力、版本化配置、隐私隔离、回放单测与最终代码审查 | `lib/config-store.cjs`、`node/instance-runtime.cjs`、`node/media-bridge.cjs`、`node/life-store.cjs`、`node/worker.cjs`、`test/v1-storage-isolation.test.cjs`、`test/v1-replay.test.cjs` |
| 界面 | 全新 macOS 风格前端设计、实现与视觉验收、联调收口 | `ui-src/**`、`ui/**`、`assets/qq.png`、`docs/DEV-1.0-CONTRACT.md` |

## 2. 产品版本与清单元数据

- `ghost.json`：
  - `id`: `"cindy-qq-bridge"`
  - `name`: `"QQ 伙伴通道"`（或保持 `"QQ Bot Bridge"` 视安装兼容；`imEntranceMetadata.name`: `"QQ"`）
  - `version`: `"1.0.14-dev"`
  - `imEntrance`: `true`
  - `icon`: `"assets/qq.png"`
  - `imEntranceMetadata`: `{ "name": "QQ" }`
  - `showTaskPreferences`: `false`

### 2.1 Windows 本机执行范围

- LLBot OneBot v11 把超级表情表示为 `face` 段和 `sub_type: 3`。候选来自绑定账号在当前会话收到的真实段。合并转发通过 `send_group_forward_msg` 或 `send_private_forward_msg`，成功回执需有 `message_id`。超时或回执不完整时保留折叠稿供核对，迟到回执只作为对账证据。
- 获准工单由已配对伙伴主对话调用 `qq_research`。查询取自同一条完整原消息，调用携带宿主的 `callId` 与 `callerTool`。已有结果、无可引用来源与宿主失败分别返回。定时探索还需要宿主签发的调度身份与实际费用回执。
- `will-tool-call` 和 `did-tool-result` 适用于选中该插件的本机 Claude Code 或 Pi 执行实例。进度回执在派发工单前校验。钩子只关联插件创建的独立 QQ 工单，使用内存授权状态即时裁决，工具结果仅记录对应调用是否出错。宿主的每次调用共享 1 秒预算，未选择插件及静默超时走宿主原有处理。
- 本机伙伴主对话的工单交接使用稳定请求键和原消息凭据。自动 Orca 调度需要宿主提供本机限定的提交、状态、结果和取消接口，回执须绑定同一工单、任务和来源。Windows 自迭代执行需要主人逐批指定仓库、设备和授权范围，由开发任务走测试、Forge 更新和健康核对。插件内自动化还需要宿主提供这些步骤的可信回执以及对同一安装实例的回滚入口。

## 3. UI ↔ Brain BroadcastChannel RPC 契约

通道名保持 `cindy-qq-bridge`，方向 `ui->brain` / `brain->ui`，推送事件 `type: 'state-update'` 附带 `{ state: AppSnapshot, revision: number }`。

### 3.1 `AppSnapshot` 核心字段

```ts
export interface NativeBindingView {
  id: string;
  botId: string;
  botName: string;
  ownerPaired: boolean;
  allowGroupPluginTools: boolean;
  status: 'idle' | 'connecting' | 'connected' | 'offline' | 'error';
  detail?: string;
}

export interface NativeLaneView {
  botId: string;
  routeKey: string;
  sessionId: string;
  title: string;
  target: 'channel' | 'canonical';
  chatType: 'direct' | 'group';
  isOwnerLane: boolean;
  revision: number;
  requestedModel?: ModelRoute | null;
  effectiveModel?: ModelRoute | null;
  lastActiveAt?: number;
}

export type TicketStatus = 'pending_review' | 'approved' | 'in_progress' | 'verified' | 'delivered' | 'dismissed' | 'failed';

export interface TicketItem {
  id: string;
  groupId: string;
  groupName: string;
  requesterId: string;
  requesterName: string;
  requesterIsOwner: boolean;
  sourceMessageId: string;
  summary: string;
  detail?: string;
  status: TicketStatus;
  publicConclusion?: string;
  deliveredAt?: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface LatencySegmentStats {
  p50: number | null;
  p95: number | null;
  samples: number;
}

export interface LatencyMetrics {
  inbound: LatencySegmentStats;
  preprocess: LatencySegmentStats;
  queue: LatencySegmentStats;
  inference: LatencySegmentStats;
  fetch: LatencySegmentStats;
  deliver: LatencySegmentStats;
}
```

`AppSnapshot` 必须包含：
- `revision: number`（状态推送单调递增版本号）
- `configVersion: number`（持久化配置单调递增版本号，用于防止旧草稿覆盖）
- `config: AppConfig`（含 `carrier`、`wsUrl`、`dataDir`、`autoConnect`、`ownerUins`、`allowOwnerPrivate`、`allowGuestPrivate`、`allowMemberAt`、`botName`、`avatarUrl`、`motto`、`ownerCall`、`systemPrompt`、`maxBubbles`、`pokeAndMedia`、`linkPreviewEnabled`、`contextLimit`、`smartChimeCooldownSec`、`smartChimeBatchWindowMs`、`autoCollectStickers`、`maxCollectedStickers`、`voiceDefaults`、`groupPolicies`、`life`）
- `runtime`: `{ connected, loggedIn, running, carrier, selfId, selfName, wsUrl, lastError, startedAt, companionImSupported, activeBindingCount, canReply, blockReason? }`
- `nativeBindings: NativeBindingView[]`
- `lanes: NativeLaneView[]`
- `groups: GroupInfo[]`（每群含 `groupId`, `groupName`, `memberCount`, `policy`, `lane?`, `workState?`, `todayMessages`, `lastActiveAt`, `canReply`, `blockReason?`, `stickerCount`）
- `tickets: TicketItem[]`
- `pendingApprovals: ApprovalItem[]`
- `stickerStats: { total, tagged, pending, byGroup?: Record<string, number>, publicCount?: number }`
- `life`: 含五维情绪 `affect`（`mood`, `energy`, `patience`, `missingOwner`, `socialUrge`）、`innerMonologue`、`arcs`、`diaries`、`recentPublicEvents`、`backoffStatus`
- `metrics?: { mention: LatencyMetrics; smart: LatencyMetrics; voice: LatencyMetrics }`

### 3.2 统一 RPC Actions

| Action | Payload | 返回 / 行为 |
|---|---|---|
| `get_state` | `{}` | 返回完整 `AppSnapshot` |
| `patch_config` | `{ expectedConfigVersion: number, patch: Partial<AppConfig> }` | 单一版本化写入口；仅合并变更字段；版本不匹配抛 `CONFIG_VERSION_CONFLICT`；检测到带 `agentDeviceId` 的群/原生模型路由抛 `REMOTE_ROUTE_UNSUPPORTED` |
| `runtime_action` | `{ action: 'connect' \| 'disconnect' \| 'reconnect' \| 'refresh_groups' \| 'probe_voice' }` | 控制 LLBot / OneBot 连接与自检 |
| `native.refresh` | `{}` | 重新拉取 `listBindings` + `listLanes` 并推送 `state-update` |
| `native.set_lane_model` | `{ botId, routeKey, route: ModelRoute \| 'plugin-default', expectedConfigVersion: number }` | 必填 `expectedConfigVersion`（缺省或过期抛 `CONFIG_VERSION_CONFLICT`）；拒绝带 `agentDeviceId` 的远端路由；持久化群配置并同步返回最新 lane |
| `native.reset_lane` | `{ botId, routeKey }` | 重置会话上下文 |
| `native.archive_lane` | `{ botId, routeKey }` | 归档会话 |
| `native.open_lane` | `{ sessionId }` | 在 Cindy 中打开对应会话 |
| `tickets.resolve` | `{ id, action: 'approve' \| 'dismiss' \| 'retry_deliver' }` | 放行交主脑 / 忽略 / 重试送达 |
| `approvals.resolve` | `{ id, decision: 'approve' \| 'reject' }` | 审批动作 |
| `approvals.reject_all` | `{}` | 忽略全部待审批 |
| `stickers.list` | `{ groupId?, visibility?: 'all' \| 'group' \| 'public', query?, offset?, limit? }` | 返回分页表情列表（默认仅本群可见 + 显式公开） |
| `stickers.preview` | `{ id }` | 返回缩略图 dataUrl |
| `stickers.set_visibility` | `{ id, visibility: 'group' \| 'public' }` | 切换单张表情可见范围（仅主人可操作） |
| `stickers.delete` | `{ id }` | 删除表情并清缓存 |
| `memory.timeline` | `{ filter?: 'all' \| 'event' \| 'memory' \| 'arc' \| 'diary', groupId?, query?, offset?, limit? }` | 返回带来源、可见范围、权重衰减、时间戳的统一生活与记忆时间轴 |
| `memory.correct` | `{ id, kind, content, visibility? }` | 人工纠正记忆/印象口径 |
| `memory.forget` | `{ id, kind }` | 彻底遗忘：删除条目并清理关联索引与摘要 |
| `life.trigger_heartbeat` | `{ manual?: boolean }` | 触发一次心流脉搏检查 |
| `life.upsert_arc` / `life.delete_arc` | `{ item }` / `{ id }` | 管理跨天牵挂/生活线 |
| `diagnostics.traces` | `{ groupId?, limit? }` | 折叠诊断页专用：查看最近判定轨迹（排查某群为何不回） |
| `sandbox.send` | `{ roomType, groupId?, senderId, senderName, isOwner, text }` | 独立调试沙盒，与真实 QQ 发送彻底隔离 |
| `pick_model` | `{ initial?, allowRemote?: false }` | 调 Cindy 原生模型选择器（原生群聊强制 `allowRemote: false`） |

## 4. `lib/config-store.cjs`接口约定

```js
// 导出工厂 createConfigStore({ dataDir, defaults, validateRoute })
// - load(): { config, configVersion, backupPath? }  // 首次升级自动备份旧配置与数据，归属不明的旧记忆/素材默认 visibility:'private_legacy'
// - patch(expectedVersion, partialPatch): { ok, config, configVersion } | throws { code: 'CONFIG_VERSION_CONFLICT' | 'REMOTE_ROUTE_UNSUPPORTED', currentVersion }
// - snapshot(): { config, configVersion }
```

## 5. `node/media-bridge.cjs` 与 `node/life-store.cjs` 隔离约束

1. `media-bridge.cjs`：
   - 收录表情默认 `visibility: 'group'` 且绑定 `sourceGroupId`；旧数据无 `sourceGroupId` 默认不可在群内公开（`visibility: 'legacy_unscoped'`，需主人显式设为公开或绑定群才可发送）；
   - `listStickers`、`searchStickers`、`resolveStickerForSend` 三处均强制传 `groupId` 并校验 `item.visibility === 'public' || (item.visibility === 'group' && item.sourceGroupId === groupId)`。
2. `life-store.cjs`：
   - 记忆条目保留 `sourceGroupId`、`sourceType`、`visibility`（`private` / `group` / `public`）、`weight`（衰减权重）、`updatedAt`；
   - `forgetMemory(id)` 同步清理主存储、倒排/摘要索引和近期缓存，避免旧上下文回灌；
   - `queryTimeline(...)` 支撑前端「生活与记忆」时间轴与「纠正 / 遗忘」操作；
   - `recordPublicOutcome(groupId, summary, meta)` 写入本群公开事件流，供日记按需引用，严禁将私密日记写入本群公开视图。
