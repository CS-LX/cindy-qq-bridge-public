# `cindy-qq-bridge` v3.0 Architecture & Interface Contract

> Frozen by Lead Architect on 2026-12-07.
> Core philosophy: **Thin OneBot v11 Bridge + 100% Pure Agent Judgment (ZERO keyword replies / ZERO regex intent classifiers / ZERO brittle text magic tags) + Modern Conversation-Centric React Workbench**.

---

## 1. Strict File Ownership (Zero Conflict Guarantee)

| Owner | Exclusively Owned Files | Must NOT Touch |
| :--- | :--- | :--- |
| **Lead (Frontend & Contract)** | `docs/CONTRACT-v3.md`, `ui-src/**`, `ui/**`, `.gitignore` | `node/**`, `main.js`, `ghost.json`, `defaults.json`, `test/node-*.test.cjs`, `test/brain-*.test.cjs` |
| **`node-runtime`** | `node/worker.cjs`, `node/onebot-client.cjs`, `node/session-buffer.cjs`, `node/media-bridge.cjs`, `node/approval-queue.cjs`, `node/speech.cjs` (keep Linux speech helper), `test/node-runtime.test.cjs` + remove obsolete `node/core.cjs`, `node/group-memory.cjs`, `node/memory-store.cjs`, `node/orchestration-store.cjs`, `node/persona-store.cjs`, `node/sticker-policy.cjs`, `node/sticker-store.cjs` & old node tests (`test/core.test.cjs`, `test/group-memory.test.cjs`, `test/memory-store.test.cjs`, `test/orchestration-store.test.cjs`, `test/persona-store.test.cjs`, `test/sticker-store.test.cjs`, `test/worker.test.cjs`) | `main.js`, `ghost.json`, `defaults.json`, `approval-rules.json`, `ui-src/**`, `ui/**`, `test/brain-*.test.cjs` |
| **`brain-agent`** | `main.js`, `ghost.json`, `defaults.json`, `test/brain-v3.test.cjs` + remove obsolete `approval-rules.json`, `test/brain.test.cjs`, `test/contract-v2.test.cjs`, `test/ui-static.test.cjs` | `node/**`, `ui-src/**`, `ui/**`, `test/node-runtime.test.cjs` |

- Node runtime: Node v24 (`node --test`). Zero external npm dependencies inside `node/` and `main.js` (only built-in Node modules, `WebSocket` is native in Node 24!).
- Legacy backup exists at `../source-v2-backup/` for reference (e.g., how LLBot/Windows OneBot token, systemd Linux carrier, and image chunking worked).

---

## 2. Hard Design Rules (Zero Keyword / Pure Agent)

1. **FORBIDDEN everywhere in `node/` and `main.js`**:
   - NO `approval-rules.json` or regexes guessing whether natural language is a work request, approval, cancel, or media command.
   - NO hardcoded keyword replies (e.g., `simpleGreetingRelay`, `emptyUpdate`, `progressRequested`).
   - NO hardcoded emotion wordlists (e.g., `/哈基米|哈哈|.../`).
   - NO keyword-regex sticker scoring (`sticker-policy.cjs` 11-regex table).
   - NO blind `Math.random()` percentage chime-in dice.
   - NO brittle multi-stage text protocol tags (`[[QQ_DISPATCH_TASK]]`, `[[QQ_TASK_BRIEF]]`, `[[QQ_MEMBER_ACTION_REQUEST]]`).
2. **ALLOWED deterministic checks (protocol & security facts ONLY)**:
   - Numeric QQ/group ID validation, allowlist checks (`ownerUins`, `groupPolicies[groupId].mode`), `@self` OneBot segment check, `replyToSelf` OneBot message-id check, deduplication, rate-limit/cooldown timestamps, safe path & byte-size validation, outbound bubble splitting by punctuation/length (pure formatting, zero intent guessing).
3. **ALL semantic decisions MUST go through the Agent or structured `oneshot_text` LLM JSON**:
   - **Smart Group Chime-In Judge**: when a group has `mode === 'smart'`, debounce incoming non-directed messages and after cooldown call `cindy.send({ type: 'cindy-request', kind: 'oneshot_text', ... })` requesting strict JSON:
     `{"action":"reply"|"ignore","reason":"short Chinese explanation","replyToMessageId":"optional"}`.
     Fallback on parse failure or unavailable model: `ignore` (never spam) and log trace.
   - **Owner DM Approval Intent**: if owner sends a private message while `pendingApprovals.length > 0`, ask `oneshot_text` to classify against the pending list:
     `{"decision":"approve"|"reject"|"reject_all"|"unrelated","approvalId":"optional","reason":"..."}`.
     If `unrelated`, forward normally to the Agent! Owner can also click Approve/Reject directly in WebUI (zero LLM needed).
   - **Tool-First Actions**: Agent natively calls `qq_send_message`, `qq_get_context`, `qq_search_stickers`, `qq_request_owner_approval`, `qq_spawn_project_task`, `qq_status` instead of outputting magic tags.
   - **VLM Sticker Tagging**: newly collected group stickers are tagged via `oneshot_text` with image input -> `{ caption, moods, usageHint }` stored in `stickers/index.json`; `qq_search_stickers` returns matching candidates (simple text/substring lookup on stored semantic captions + recent list) so the Agent itself picks whether to send a sticker.

---

## 3. Config v3 Schema (`defaults.json`) & v2 Migration

```json
{
  "schemaVersion": 3,
  "carrier": "llbot",
  "wsUrl": "ws://127.0.0.1:3001",
  "ownerUins": [],
  "allowOwnerPrivate": true,
  "allowMemberAt": true,
  "routingMode": "companion",
  "targetCompanionId": "",
  "defaultModelRoute": null,
  "taskModelRoute": null,
  "executionDeviceId": "local",
  "executionWorkdir": "",
  "botName": "小汐",
  "ownerCall": "主人",
  "systemPrompt": "你是驻扎在 QQ 里的机灵搭子「小汐」，性格松弛自然，说话像熟人发 QQ，简洁有重点。日常闲聊轻松接梗，遇到正事或排查问题时利落靠谱。你可以按需使用工具查上下文、搜表情包或向主人提交操作申请。",
  "humanSpeech": true,
  "maxBubbles": 3,
  "forwardLongReport": true,
  "pokeAndMedia": true,
  "contextLimit": 30,
  "smartChimeCooldownSec": 180,
  "smartChimeBatchWindowMs": 4000,
  "smartChimePrompt": "判断当前群聊是否需要你自然接话。只在话题与你有关、有人问公开问题、或明显适合轻松接梗时回复；无意义刷屏、别人在私下互聊、或刚回复过就忽略。",
  "autoCollectStickers": true,
  "maxCollectedStickers": 200,
  "stickerDir": "",
  "groupPolicies": {}
}
```

### `groupPolicies` entry shape (`Record<groupId, GroupPolicy>`)
```ts
interface GroupPolicy {
  mode: 'ignore' | 'observe' | 'mention' | 'smart';
  label?: string;
  routingMode?: '' | 'companion' | 'per_group_task'; // '' = inherit global
  targetCompanionId?: string;
  projectId?: string;
  projectLabel?: string;
  projectDir?: string;
  modelRoute?: ModelRoute | null;
  systemPromptOverride?: string;
  smartChimeCooldownSec?: number | null;
  smartChimePromptOverride?: string;
}
```

### Automatic v2 → v3 Migration (in `main.js` `normalizeConfig`)
When reading old `/kv` or importing `config-windows.json` (where `schemaVersion !== 3`):
- Copy `carrier`, `wsUrl` (strip trailing `/` if harmless or preserve valid `ws://`/`wss://` URL), `ownerUins`, `allowOwnerPrivate`, `allowMemberAt`, `routingMode`, `targetCompanionId`, `executionDeviceId`, `executionWorkdir`, `botName`, `ownerCall`, `humanSpeech`, `maxBubbles`, `forwardLongReport`, `pokeAndMedia`, `contextLimit`, `autoCollectStickers`, `maxCollectedStickers`, `stickerDir`.
- `systemPrompt`: migrate from `personaPrompt` if `systemPrompt` is absent.
- `defaultModelRoute`: migrate from `chatModelRoute` if `defaultModelRoute` is absent.
- `taskModelRoute`: keep `taskModelRoute`.
- `groupPolicies`: if absent, synthesize from v2 arrays:
  - Each `gid` in `silentObserveGroups` → `{ mode: 'observe' }`.
  - Each `gid` in `allowedGroups` → `{ mode: (chimeInByGroup?.[gid] > 0 || chimeInProbability > 0) ? 'smart' : 'mention' }`.

---

## 4. Persistent Data Layout (`<DATA_DIR>`)

Resolves as `process.env.QQ_BRIDGE_DATA_DIR || path.join(os.homedir(), 'qq-bot', 'data-v3')`.
OneBot token still reads from `path.join(os.homedir(), 'qq-bot', 'onebot-token')` (UTF-8, strip BOM & whitespace) for full Windows LLBot compatibility!
Legacy sticker folder fallback: `path.join(os.homedir(), 'qq-bot', 'stickers')` and `path.join(os.homedir(), 'qq-bot', 'data', 'stickers')` (read-only import/scan if `data-v3/stickers` is empty).

```text
<DATA_DIR>/
├── sessions.json         # Per-room message ring buffers + room metadata (atomic write)
├── traces.jsonl          # Append-only decision & execution traces (rotated max 1000 lines)
├── approvals.json        # Pending & resolved approval cards (max 100 entries)
├── stickers/
│   ├── index.json        # Sticker metadata: id, file, caption, moods, usageHint, locked, status, sourceGroupId, createdAt
│   └── <id>.<ext>        # Cached sticker binaries
└── runtime-meta.json     # Room -> Cindy taskId/sessionId mapping
```

---

## 5. Worker JSON-RPC Stdio Contract (`main.js` ↔ `node/worker.cjs`)

Transport: line-delimited JSON-RPC 2.0 over stdin/stdout (max single line 470 KiB; images chunked at 350 KiB base64).
Worker notifications (`{ jsonrpc: "2.0", method, params }`):
- `notify('inbox')`: new inbound message queued for `main.js`
- `notify('state')`: runtime/group/message/approval/trace/sticker state changed

### Required RPC Methods on `node/worker.cjs`

| Method | Params | Result |
| :--- | :--- | :--- |
| `config` | `v3Config` | `{ ok: true }` (updates worker config, reconnects WS if `carrier`/`wsUrl` changed) |
| `runtime` | `{ op: 'start'\|'stop'\|'restart'\|'install'\|'refresh_qr'\|'reconnect', carrier?, wsUrl? }` | `{ ok: true, message: string, runtime, qr }` (Windows: `reconnect` drops & reconnects WS cleanly; Linux: supports `systemctl --user` for LLBot/Lagrange) |
| `state` | `{}` | `{ runtime, qr, groups, sessions, pendingApprovalsCount, stickerStats }` |
| `inbox` | `{ limit?: number }` | `InboundEvent[]` (drains up to 16 queued events; each event has `{ key, eventId, roomKey, roomType:'group'\|'private', groupId?, groupName?, selfId, senderId, senderName, isOwner, messageId, replyToId?, replyToSelf?, quote?, forwardText?, text, images[], hasAttachment, at, poke, directed, timestamp, simulated? }`) |
| `sessions/list` | `{}` | `{ sessions: RoomSummary[] }` (sorted by `lastMessageAt` desc, includes owner DMs & all known/configured groups with `roomKey, roomType, id, name, policyMode, bufferedCount, lastMessageAt, lastPreview, unreadCount, mappedTaskId`) |
| `sessions/messages` | `{ roomKey, limit?: number }` | `{ roomKey, messages: StoredMessage[], traces: TraceRecord[] }` |
| `sessions/clear` | `{ roomKey }` | `{ cleared: true }` |
| `sessions/record_out` | `{ roomKey, text, messageId?, media?, simulated? }` | `{ message: StoredMessage }` |
| `trace/append` | `TraceRecord` | `{ trace: TraceRecord }` |
| `trace/list` | `{ roomKey?, kind?, limit?: number }` | `{ traces: TraceRecord[] }` |
| `send` | `{ roomKey?, groupId?, userId?, text?, replyToMessageId?, imageFile?, stickerId?, file?, voiceFile?, humanSpeech?, maxBubbles?, forwardLongReport? }` | `{ ok: true, messageIds: string[], partsSent: number }` |
| `image/fetch` | `{ url, maxBytes, chunked?: boolean }` | `{ base64, name, transferId? }` |
| `image/chunk` | `{ transferId }` | `{ base64, transferId? }` |
| `approvals/list` | `{ status?: 'pending'\|'all' }` | `{ items: ApprovalItem[] }` |
| `approvals/create` | `{ roomKey, groupId?, groupName?, requesterId, requesterName, summary, reason?, originalText, payload? }` | `{ item: ApprovalItem }` |
| `approvals/resolve` | `{ id, decision: 'approved'\|'rejected', resolvedBy: 'ui'\|'dm', note? }` | `{ item: ApprovalItem }` |
| `approvals/reject_all` | `{ resolvedBy: 'ui'\|'dm' }` | `{ count: number }` |
| `stickers/list` | `{ query?, status?, limit?, offset?, includePreview?: boolean }` | `{ items: StickerItem[], total, stats }` |
| `stickers/next_untagged` | `{}` | `{ item: StickerItem \| null, imageBase64?: string }` |
| `stickers/update` | `{ id, caption?, moods?, usageHint?, locked?, status? }` | `{ item: StickerItem }` |
| `stickers/upload` | `{ name, base64, ext, caption?, moods?, usageHint? }` | `{ item: StickerItem }` |
| `stickers/delete` | `{ id }` | `{ deleted: true }` |
| `stickers/retag` | `{ id? }` | `{ queued: number }` |
| `sandbox/inject` | `{ roomKey, groupId?, senderId, senderName, isOwner, text, at?, replyToSelf? }` | `{ event: InboundEvent }` (injects a simulated message into session buffer & inbox so `main.js` runs the EXACT real Agent pipeline without sending to real QQ!) |
| `runtime_meta/get` | `{}` | `{ rooms: Record<string, RoomMeta> }` |
| `runtime_meta/save` | `{ rooms: Record<string, RoomMeta> }` | `{ ok: true }` |

### Shared Data Shapes

```ts
interface RuntimeStatus {
  carrier: 'llbot' | 'lagrange' | 'external';
  wsUrl: string;
  managed: boolean;          // true on Linux, false on Windows
  running: boolean;
  connected: boolean;
  loggedIn: boolean;
  selfId: string | null;
  nickname: string | null;
  receivedCount: number;
  sentCount: number;
  lastError: string;
  statusMessage: string;
  platform: string;
}

interface StoredMessage {
  id: string;
  roomKey: string;
  direction: 'in' | 'out' | 'system';
  senderId: string;
  senderName: string;
  isOwner?: boolean;
  text: string;
  images?: string[];
  sticker?: { id: string; caption?: string; previewUrl?: string };
  quote?: { senderName?: string; text?: string };
  replyToId?: string;
  simulated?: boolean;
  timestamp: number;
}

interface TraceRecord {
  id: string;
  timestamp: number;
  roomKey: string;
  kind: 'inbound' | 'judge' | 'route' | 'tool' | 'approval' | 'outbound' | 'error';
  stage: string;             // e.g. 'smart_chime_judge', 'companion_send', 'task_send', 'tool_call', 'dm_approval_intent'
  decision?: 'reply' | 'ignore' | 'approve' | 'reject' | 'dispatch' | 'error' | 'ok';
  summary: string;
  reason?: string;
  latencyMs?: number;
  model?: string;
  simulated?: boolean;
  meta?: Record<string, unknown>;
}

interface ApprovalItem {
  id: string;                // short 6-char uppercase code e.g. "A7K2M9"
  roomKey: string;
  groupId?: string;
  groupName?: string;
  requesterId: string;
  requesterName: string;
  summary: string;
  reason?: string;
  originalText: string;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  createdAt: number;
  expiresAt: number;
  resolvedAt?: number;
  resolvedBy?: 'ui' | 'dm';
  executionTaskId?: string;
}

interface StickerItem {
  id: string;
  file: string;
  caption: string;
  moods: string[];
  usageHint: string;
  locked: boolean;
  status: 'pending' | 'tagged' | 'manual';
  sourceGroupId?: string;
  bytes: number;
  createdAt: number;
  previewUrl?: string;       // data URL when includePreview=true
}
```

---

## 6. UI ↔ Brain BroadcastChannel Contract (`BroadcastChannel('cindy-qq-bridge')`)

Same transport as v2:
- Request: `{ dir: 'ui->brain', reqId, action, payload }` (preceded by `fetch('/wake')`)
- Response: `{ dir: 'brain->ui', reqId, ok: true, data }` or `{ dir: 'brain->ui', reqId, ok: false, error }`
- Push: `{ dir: 'brain->ui', type: 'state-update', revision: number, state: AppSnapshot }`

### `AppSnapshot` shape (returned by `get_state` and `state-update`)
```ts
interface AppSnapshot {
  revision: number;
  config: V3Config;
  runtime: RuntimeStatus;
  qr: { status?: string; dataUrl?: string; message?: string; updatedAt?: number };
  groups: Array<{
    groupId: string;
    name: string;
    policyMode: 'ignore' | 'observe' | 'mention' | 'smart';
    bufferedCount: number;
    lastMessageAt: number | null;
    mappedTaskId?: string | null;
  }>;
  sessions: RoomSummary[];
  pendingApprovals: ApprovalItem[];
  targets: {
    companions: Array<{ id: string; name: string; online?: boolean; status?: string; deviceName?: string; local?: boolean }>;
    projects: Array<{ id: string; label: string; directory?: string }>;
    devices: Array<{ id: string; name: string; isLocal?: boolean; online?: boolean }>;
  };
  stickerStats: { total: number; tagged: number; pending: number; locked: number; totalBytes: number; maxCount: number };
}
```

### Required UI RPC Actions on `main.js`

| Action | Payload | Return |
| :--- | :--- | :--- |
| `get_state` | `{}` | `AppSnapshot` |
| `save_config` | `Partial<V3Config>` (merges & normalizes cleanly, persists to `/kv`, pushes to worker) | `{ state: AppSnapshot }` |
| `import_config` | `{ raw: object }` (accepts v2 `config-windows.json` or v3 config, migrates & saves) | `{ state: AppSnapshot, migratedFromV2: boolean }` |
| `runtime_action` | `{ op: 'start'\|'stop'\|'restart'\|'install'\|'refresh_qr'\|'reconnect', carrier?, wsUrl? }` | `{ message: string, state: AppSnapshot }` |
| `sessions.messages` | `{ roomKey, limit?: number }` | `{ roomKey, messages: StoredMessage[], traces: TraceRecord[] }` |
| `sessions.clear` | `{ roomKey }` | `{ cleared: true, state: AppSnapshot }` |
| `sessions.open_target` | `{ taskId?, companionId? }` | `{ ok: true }` |
| `sandbox.send` | `{ roomKey, groupId?, senderRole: 'owner'\|'member', senderName?, text, at?: boolean, replyToSelf?: boolean }` | `{ queued: true, eventId: string }` |
| `approvals.list` | `{ status?: 'pending'\|'all' }` | `{ items: ApprovalItem[] }` |
| `approvals.resolve` | `{ id, decision: 'approved'\|'rejected', note? }` | `{ item: ApprovalItem, state: AppSnapshot }` |
| `approvals.reject_all` | `{}` | `{ count: number, state: AppSnapshot }` |
| `stickers.list` | `{ query?, status?, limit?, offset?, includePreview?: boolean }` | `{ items: StickerItem[], total, stats }` |
| `stickers.update` | `{ id, caption?, moods?, usageHint?, locked? }` | `{ item: StickerItem }` |
| `stickers.upload` | `{ name, base64, ext, caption?, moods?, usageHint? }` | `{ item: StickerItem }` |
| `stickers.delete` | `{ id }` | `{ deleted: true }` |
| `stickers.retag` | `{ id? }` | `{ queued: number }` |
| `traces.list` | `{ roomKey?, kind?, limit?: number }` | `{ traces: TraceRecord[] }` |
| `pick_model` | `{ initial? }` | `{ ok: boolean, route?, cleared? }` |
| `send_test_message` | `{ groupId?, userId?, text }` | `{ ok: true }` |

---

## 7. `ghost.json` v3.0.0 Manifest Requirements

- `"schemaVersion": 3`, `"minCindyVersion": "0.1.165"`, `"id": "cindy-qq-bridge"`, `"version": "3.0.0"`, `"name": "小汐 · QQ Agent 桥接"`
- `"mainView": { "title": "QQ 小汐桥", "icon": "message-circle", "html": "ui/main-view.html" }`
- `"settingsHtml": "ui/settings.html"`
- `"node": { "entry": "node/worker.cjs", "protocol": "json-rpc-stdio", "lifecycle": "resident" }`
- `"agent": { "tasks": true, "targets": true, "observe": true, "companions": true, "hiddenTasks": true, "hostTools": ["history", "control", "handoff"] }`
- `"cindy": { "oneshotModel": "deepseek/deepseek-v4.1-flash", "text": ["oneshot"], "models": ["media_request"] }`
- Clean 6 tools: `qq_status`, `qq_get_context`, `qq_send_message`, `qq_search_stickers`, `qq_request_owner_approval`, `qq_spawn_project_task`.
