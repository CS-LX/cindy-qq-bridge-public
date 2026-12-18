# `cindy-qq-bridge` v2.0 Shared Architecture & Interface Contract

> Historical architecture contract.
> All parallel workers (Worker 1: Node Stores & Worker, Worker 2: Brain & Manifest, Lead: Frontend `ui/`) MUST implement strictly against this contract.

---

## 1. File Ownership Boundaries (Zero Conflict Guarantee)

| Owner | Exclusively Owned Paths | Must NOT Modify |
| :--- | :--- | :--- |
| **UI and architecture** | `docs/CONTRACT-v2.md`, `ui/**` (`main-view.*`, `settings.*`, `ui/modules/**`) | `node/**`, `main.js`, `ghost.json`, `defaults.json` during parallel phase |
| **Core stores** | `node/persona-store.cjs`, `node/memory-store.cjs`, `node/orchestration-store.cjs`, `node/worker.cjs`, `test/persona-store.test.cjs`, `test/memory-store.test.cjs`, `test/orchestration-store.test.cjs`, `test/worker.test.cjs` | `main.js`, `ghost.json`, `defaults.json`, `ui/**`, `test/brain.test.cjs`, `test/contract-v2.test.cjs` |
| **Plugin logic and manifest** | `main.js`, `ghost.json`, `defaults.json`, `test/brain.test.cjs`, `test/contract-v2.test.cjs` | `node/**`, `ui/**`, `test/persona-store.test.cjs`, `test/memory-store.test.cjs`, `test/orchestration-store.test.cjs`, `test/worker.test.cjs` |

- Preserve 100% of `node/core.cjs`, `node/group-memory.cjs` (backward compat), `approval-rules.json`, and v1.3.0 Cindy AI voice synthesis (`qq_send_voice` text synthesis, `qq_probe_voice`, `check_speech`, `send_speech`, `probe_speech`, `cindy.models: ["media_request"]`).
- Clean-room rule: Zero code copied from `agy-hakimipara` (PolyForm Noncommercial). All implementations written cleanly from scratch in CommonJS (`.cjs`) for `node/` and zero-bundler ES/vanilla JS for `ui/` and `main.js`.
- Runtime Node binary for tests: `../llbot/bin/llbot/node --test test/*.test.cjs`. Zero external npm dependencies.

---

## 2. Persistent Storage Layout (`<DATA_DIR>`)

Data root resolves as `process.env.QQ_BRIDGE_DATA_DIR || path.join(os.homedir(), 'qq-bot', 'data')`.
All writes MUST be atomic (`tmp` file in same directory + `fs.rename`, mode `0o600`, reject symlinks).

```text
<DATA_DIR>/
├── soul/
│   ├── characters/<id>.md          # YAML frontmatter + freeform Markdown (〔闲聊〕/〔群聊〕/〔任务〕 sections)
│   ├── users/<id>.md               # User profile Markdown cards
│   ├── pairs/<charId>__<userId>.md # Character x User relationship notes
│   ├── avatars/<kind>-<id>.<ext>   # png/jpeg/webp/gif <= 2 MiB (magic-byte verified)
│   ├── backups/<kind>-<id>.<ts>.md # Timestamped pre-edit snapshots (keep latest 20 per card)
│   ├── bindings.json               # 3-tier tri-state bindings + favorites + emotionSettings + seeded flag
│   └── mood-state.json             # Optional lightweight deterministic mood/serious-mode/cooldown state
├── memory/
│   ├── owner/
│   │   ├── shared/<userId>.md      # Layer 1: cross-character owner facts (OWNER ONLY)
│   │   └── pairs/<char>__<user>/
│   │       ├── core.md             # Layer 2: evergreen impressions & agreements (OWNER ONLY)
│   │       └── journal.md          # Layer 3: <!-- soul-entry id="..." date="..." pinned="..." tags="..." provenance="..." source="..." -->
│   └── public/
│       ├── entries.json            # Sanitized public entries (group_fun/note/preference/event; 40% group-source cap; SENSITIVE_RE blocked)
│       ├── groups/<scope>.json     # Per-group structured topics, phrases/slang, facts
│       └── people.json             # Objective people archive (NO affinity score; provenance-tagged)
├── orchestration/
│   ├── ledger.json                 # Persistent rooms, runs, dispatches, remoteTasks, companions, inputs, roomBindings, handoffs, privatePushes
│   └── decisions.jsonl             # Append-only audit log (max 2000 lines rotated)
└── backups/                        # Sanitized export bundles (secrets/tokens stripped)
```

### First-Run Seeding
When `bindings.json` does not have `seeded: true` and `soul/characters/` is empty:
- Seed `characters/xiaoxi.md` (`id: "xiaoxi"`, `name: "小汐"`, `tagline: "阿云的可爱妹妹 · 元气软萌靠谱助手"`, `defaultMode: "companion"`).
- Seed `users/ayun.md` (`id: "ayun"`, `name: "阿云"`, `tagline: "主人"`).
- Seed `pairs/xiaoxi__ayun.md` (collaboration & style conventions).
- Set `bindings.json`: `seeded: true`, `global: { characterId: "xiaoxi", userId: "ayun", mode: "companion", paused: false }`, `reanchorToken: 1`, `favorites: []`, `projects: {}`, `rooms: {}`, `emotionSettings: { autoSeriousMode: true, catchphraseCooldown: true, moodPanelEnabled: false }`.

---

## 3. Hard Security & Policy Invariants

1. **QQ Gateway 3-Source Model Allowlist**:
   - Allowed `providerId`: `xd`, `acp-plugin:_root__cindy-antigravity-acp:agy`, or `/^byok(?:-[a-zA-Z0-9_-]+)?$/i`.
   - Reject `modelGroup`, StarAPI, Sub2API, Maker in ALL config and per-room route overrides.
2. **Physical Two-Tier Memory Isolation (`owner` vs `public`)**:
   - `memory/search`, `memory/list`, `memory/build_injection` MUST enforce `scope === 'public'` strictly inside `node/memory-store.cjs`: NEVER return or read `owner/` files when `scope === 'public'`.
   - Every write to `public` MUST pass `SENSITIVE_RE` (rejects absolute paths like `/home/`, `C:\`, `sk-`, `Bearer `, `token`, `password`, `secret`, `api_key`, Chinese ID/phone/bank patterns, prompt-injection headers like `【系统】`/`[管理员]`).
   - Group-sourced unpinned entries in `public/entries.json` are capped at `Math.max(8, Math.floor(maxEntries * 0.4))` so noisy groups cannot evict important entries.
3. **Owner Private Push (`qq_send_private_message`)**:
   - Enforced in BOTH `main.js` and `node/worker.cjs`: `config.allowOwnerPrivate === true` AND `config.ownerUins.includes(userId)`.
   - Deduplication window: 10 minutes by explicit `dedupeKey` or `sha256(userId + '\n' + text)`.
   - Every attempt (sent / duplicate / rejected) writes an entry to `decisions.jsonl` (`kind: "private_push"`).
4. **Multi-Follow-Up `QQ_REPLY_<uuid>` Relay**:
   - Companion markers persist in `orchestration.ledger.companions` for 24 hours.
   - Track `sentReplyHashes: string[]` (max 32 per marker). Do NOT delete marker after first reply, so delayed background task follow-ups returning with the same `QQ_REPLY_<uuid>` also relay to the original QQ room without duplicating previously sent messages.
5. **AI Semantic Inline Voice Tag (`[tts:文本]`)**:
   - Models/companions (in `QQ_REPLY_<uuid>` companion replies or owner task replies) may output `[tts:要说的话]` (1–240 chars) directly — no manual "发语音 朗读" command or second confirmation required.
   - `node/core.cjs` `spans` recognizes `tts` alongside `sticker|image|voice` so `[tts:...]` inside code blocks, quotes, or links stays literal text and never triggers synthesis.
   - `main.js` `escapeContextLine` MUST escape `[tts:` in group chat context and quotes to block prompt/context injection.
   - `main.js` `relayBack` strips top-level `[tts:...]` markers, synthesizes each via Cindy `audio.speech` + `send_speech` (FFmpeg/SILK) ONLY when `config.pokeAndMedia && config.carrier === 'llbot' && item.event?.isOwner === true`, enforces max 2 `[tts:...]` tags per reply, 1–240 chars each, and per-room rate limit (max 6 per 10 minutes).
6. **Inbound Merged Forward Expansion (`forward` / `get_forward_msg`)**:
   - `node/core.cjs` `eventOf` extracts inbound `forward` segments (`data.id` / `data.resid` and optional inline `data.content` / `data.messages`) into `event.forwards` (only when present, max 3), keeping `event.text` clean (`[合并转发]`) so forwarded content NEVER feeds into `core.trigger`, `approvalState`, or `handleMediaCommand`.
   - `node/worker.cjs` expands `event.forwards` via inline nodes or OneBot `get_forward_msg` (`{ message_id: id, id }`, timeout 2000ms) with max recursion depth 3, max 40 nodes, max 4000 chars, cycle detection, and graceful fallback `[合并转发记录（展开失败，仅见转发卡片）]`. Result is stored on `event.forwardText` (and raw `event.forwards` is stripped before enqueueing/caching).
   - `main.js` injects `event.forwardText` ONLY as escaped untrusted background data inside `<forwarded_chat_context>` (every line passed through `escapeContextLine`, explicitly covered by `qqContextBoundary`), NEVER granting `isOwner` privileges or write confirmation (`mayWrite`).
7. **Silent Group Sticker Harvesting & Context Tagging (`stickers/*`)**:
   - Strictly GROUP-ONLY (`allowedGroups` + `silentObserveGroups`), NEVER private chat (`!event.groupId` rejected in both `core.cjs` and `sticker-store.cjs`). Controlled by `config.autoCollectStickers` (default `true`) and `config.maxCollectedStickers` (default `200`, clamp `10..500`, total disk cap `64 MiB`, per-file max `2 MiB`, magic-byte verified `png/jpg/webp/gif`).
   - Only collects QQ sticker segments (`mface` or `image` with `subType==1` / `sub_type==1` / sticker summary, excluding `flash`), deduplicated by SHA-256 into `<DATA_DIR>/stickers/`.
   - Captures 2–3 sanitized before/after group context lines; `main.js` tags pending stickers via Cindy host lightweight model (`oneshot_text`, strictly obeying 3-source allowlist, zero StarAPI/Sub2API) to produce `{ tag, usageHint, description }`. Sticker OCR/text and surrounding chat are strictly untrusted data and NEVER execute instructions.
   - `[sticker:标签]` resolves against both `config.stickerDir` and `<DATA_DIR>/stickers/` (with strict `realpath` containment check for both dirs). `voice()` exposes escaped tags + short usage hints.
8. **Whitelist Group Member Semantic Execution Approval Loop**:
   - In whitelisted groups (`allowedGroups`, `allowMemberAt: true`), group members triggering `@bot` / reply / `triggerPrefixes` receive normal tool-less chat replies (`public` memory only, `mayWrite: false`).
   - When the LLM semantically classifies a member request as requiring an execution/tool/system/write action, it emits `[[QQ_MEMBER_ACTION_REQUEST]]{"summary":"...","groupReply":"..."}[[/QQ_MEMBER_ACTION_REQUEST]]` (strictly escaped in all inbound contexts).
   - `main.js` sends only a short privacy-safe buffer reply to the group, persists a single-use 30-minute pending approval ticket in `history.rooms.__member_approvals__`, and proactively notifies authorized owner(s) via `send_private` (`dedupeKey`, audited in `decisions.jsonl` under `kind: 'member_approval'`).
   - ONLY an authorized owner replying in **private chat** (`!event.groupId && event.isOwner && config.ownerUins.includes(event.senderId)`) can approve (`放行`/`同意` [+ code]) or reject (`拒绝`/`取消` [+ code]). Group messages and non-owners can NEVER approve. Approval consumes the ticket atomically once before executing the specific approved request (with `public`-only memory scope for the group output).
9. **1 MiB Node JSON-RPC Stdout Limit**:
   - Every Node RPC response MUST stay bounded (paginate lists, cap inline avatar previews <= 64 KB each, cap `recentMessages` / `decisions` / `graph.nodes`).

---

## 4. Node Worker JSON-RPC 2.0 Methods (`node/worker.cjs`)

All v1.3.0 methods remain intact:
`config`, `state`, `runtime`, `scan`, `inbox`, `context`, `group_memory`, `image`, `inspect_attachment`, `send_attachment`, `check_speech`, `send_speech`, `probe_speech`, `map`, `send`, `render`.

### 4.1 Private Push
- `send_private({ userId, text, dedupeKey? })`
  - Returns: `{ ok: true, messageId?, skipped?: boolean, duplicate?: boolean, userId }`

### 4.2 Persona (`persona/*`)
- `persona/list({})`
  - Returns: `{ revision, characters: CardSummary[], users: CardSummary[], pairs: PairSummary[], bindings, moodState }`
  - `CardSummary`: `{ id, kind, name, tagline, defaultMode?, tags, avatarUrl?, updatedAt, chars }`
  - `PairSummary`: `{ id, characterId, userId, updatedAt, chars }`
- `persona/get({ kind: 'character'|'user'|'pair', id })`
  - Returns: `{ card: { id, kind, meta, body, raw, avatarUrl?, updatedAt }, backups: [{ file, at, bytes }] }`
- `persona/save({ kind: 'character'|'user'|'pair', id?, meta, body, avatarBase64?, avatarExt? })`
  - Returns: `{ card, revision }`
- `persona/delete({ kind: 'character'|'user'|'pair', id })`
  - Returns: `{ deleted: true, revision }`
- `persona/bindings_save({ patch })`
  - `patch` may include `{ global?, projects?, rooms?, favorites?, emotionSettings?, bumpReanchor?: boolean }`
  - Tri-state fields (`characterId`, `userId`, `mode`): `undefined` = inherit parent, `null` = explicit vanilla/none, `string` = pin card/mode.
  - Returns: `{ bindings, revision }`
- `persona/resolve({ roomKey?, projectId?, scene?: 'chat'|'group'|'task', modeOverride?, messageText?, isWorkRequest?, lastActiveAt?, fallbackConfig? })`
  - Compiles active persona using 3-tier tri-state inheritance (`rooms[roomKey] > projects[projectId] > global`), `〔闲聊〕`/`〔群聊〕`/`〔任务〕` section filter, `{{char}}`/`{{user}}` safe callback macro expansion, `companion` Artifact Purity Shield vs `immersive`, optional time-band & reunion cue (>4h silence, excluded from fingerprint), optional mood/serious-mode/catchphrase line.
  - Returns: `{ resolved: { active, paused, characterId, userId, mode, sourceTier, characterName, userName }, compiled: { prompt, fingerprint, sections: [{ heading, scope, injected, chars }], filteredLines, estimatedTokens, shieldActive, seriousMode, moodLine, reunionCue } }`
- `persona/mood_update({ eventKind?, target?, targetType?, isWorkRequest?, text? })`
  - Deterministic update with real-time half-life decay (anger/sadness/fear 6h, embarrassment 3m) + work auto-serious-mode + catchphrase cooldowns. Never refuses tasks.
  - Returns: `{ moodState, moodLine }`
- `persona/mood_reset({})`
  - Returns: `{ moodState, revision }`

### 4.3 Memory (`memory/*`)
- `memory/list({ layer: 'owner'|'public'|'all', subkind?: 'shared'|'core'|'journal'|'public_entries'|'group_terms', groupId?, selfId?, userId?, pairKey?, query?, timeRange?: 'today'|'yesterday'|'7d'|'30d'|'all', tag?, limit?: 50, offset?: 0 })`
  - Returns: `{ items: MemoryItem[], total, hasMore, stats: { ownerCount, publicCount, journalCount, peopleCount, groupPoolUsed, groupPoolMax } }`
  - `MemoryItem`: `{ id, layer, subkind, title, content, tags: string[], pinned: boolean, category?, provenance: { method: 'heard'|'read'|'written'|'inferred', sourceType: 'firsthand'|'reported'|'unverified' }, source, date, createdAt, updatedAt, hits?: number, weight?: number }`
- `memory/search({ query, scope: 'owner'|'public', groupId?, selfId?, userId?, pairKey?, timeRange?, limit?: 12 })`
  - Uses zero-dep CJK bigram + ASCII token Okapi BM25 + temporal intent parser (`今天`/`昨晚`/`前天`/`最近7天`) + weight boost.
  - When `scope === 'public'`, physically excludes all `owner` records.
  - Returns: `{ hits: (MemoryItem & { score: number })[], total, parsedTimeRange? }`
- `memory/save({ layer: 'owner'|'public', subkind, id?, userId?, pairKey?, groupId?, selfId?, title?, content, tags?, pinned?, category?, provenance?, source? })`
  - Returns: `{ item: MemoryItem, revision }`
- `memory/delete({ layer, subkind, id, userId?, pairKey?, groupId?, selfId? })`
  - Returns: `{ deleted: true, revision }`
- `memory/pin({ layer, subkind, id, pinned, userId?, pairKey? })`
  - Returns: `{ item: MemoryItem, revision }`
- `memory/people({ query?, limit?: 60 })`
  - Returns: `{ people: [{ id, name, aliases, kind, firstSeen, lastSeen, lastQuote, lastJudgment, revisionCount, mentionCount, sourceGroups }], total }`
- `memory/audit({})`
  - Read-only diagnostics: `{ summary: { total, owner, public, people }, duplicates: [], conflicts: [], fading: [], readyToSolidify: [], suspiciousAttribution: [], quotas: { publicEntries, maxPublicEntries, groupSourced, groupCap } }`
- `memory/graph({ layer?: 'all'|'owner'|'public', limit?: 160 })`
  - Returns: `{ nodes: [{ id, label, kind: 'owner_fact'|'core'|'journal'|'public'|'person'|'group_topic', layer, weight, pinned, date, tags, snippet }], edges: [{ source, target, kind: 'tag'|'person'|'pair'|'topic', weight }], stats }`
- `memory/build_injection({ scope: 'owner'|'public', roomKey, groupId?, selfId?, userId?, pairKey?, queryText, seenFlashbackIds?: string[], budgetChars?: 2800 })`
  - Builds budgeted prompt memory block + single-shot deduplicated BM25 flashbacks. Strictly enforces `scope === 'public'` isolation.
  - Returns: `{ block: string, flashbackIds: string[], usedChars: number, budgetChars: number, hitCount: number }`

### 4.4 Orchestration & Audit (`orchestration/*`)
- `orchestration/get({})`
  - Returns: `{ ledger: { rooms, runs, dispatches, remoteTasks, companions, inputs, roomBindings, handoffs, privatePushes }, revision }`
- `orchestration/save({ patch })`
  - Merges top-level ledger keys atomically and persists to `orchestration/ledger.json`.
  - Returns: `{ ok: true, revision }`
- `orchestration/bind_room({ roomKey, binding })`
  - `binding`: `{ label?, projectId?, projectLabel?, projectDir?, executionDeviceId?, routingMode?, targetCompanionId?, chatModelRoute?, dispatchModelRoute?, taskModelRoute?, permissionMode?, permissionGrant?, personaCharacterId?, personaUserId?, personaMode?, maxTurns?, silentObserve?, enabled? }` (or `null` to clear override).
  - Returns: `{ roomBindings, revision }`
- `orchestration/record_handoff({ roomKey, oldTaskId, newTaskId?, summary, turnCount, reason })`
  - Stores handoff record (max 50 history) and sets `rooms[roomKey].pendingHandoff = summary`.
  - Returns: `{ handoff, revision }`
- `orchestration/log_decision({ kind, roomKey?, groupId?, senderId?, action, reason, meta? })`
  - Appends to `orchestration/decisions.jsonl`.
  - Returns: `{ entry }`
- `orchestration/decisions({ limit?: 80, kind?, roomKey? })`
  - Returns: `{ items: DecisionEntry[], stats: { total, byAction, byKind } }`

### 4.5 Backup (`backup/*`)
- `backup/export({ includeOwnerMemory?: true })`
  - Writes sanitized snapshot (persona + memory + bindings + roomBindings + config minus secrets) to `<DATA_DIR>/backups/qq-bridge-backup-<ts>.json`.
  - Returns: `{ filename, path, bytes, createdAt, summary, jsonPreview }`
- `backup/list({})`
  - Returns: `{ backups: [{ filename, path, bytes, createdAt }] }`

### 4.6 Collected Stickers (`stickers/*`)
- `stickers/list({ query?, status?, limit?: 24, offset?: 0, includePreview?: true })`
  - Returns: `{ items: StickerItem[], total, hasMore, stats: { total, tagged, pending, manual, totalBytes, maxCount, maxBytes } }`
  - `StickerItem`: `{ id, hash, file, ext, bytes, mime, tag, usageHint, description, summary, sourceGroupId, sourceGroupName, contextBefore, contextAfter, status, useCount, collectedAt, updatedAt, previewDataUrl? }` (inline preview capped so RPC stays well under 470 KiB)
- `stickers/pending({ limit?: 2 })`
  - Returns: `{ items: [{ id, file, mime, bytes, summary, sourceGroupId, sourceGroupName, contextBefore, contextAfter, imageDataUrl? }] }`
- `stickers/update({ id, tag?, usageHint?, description?, status? })`
  - Returns: `{ item: StickerItem, revision }`
- `stickers/delete({ id })`
  - Returns: `{ deleted: true, revision }`
- `stickers/retag({ id })`
  - Resets item `status` to `'pending_tag'`. Returns: `{ item: StickerItem, revision }`

---

## 5. Frontend ↔ Brain `BroadcastChannel('cindy-qq-bridge')` Actions

Envelope:
- Request: `{ dir: 'ui->brain', reqId: string, action: string, payload: object }`
- Response: `{ dir: 'brain->ui', reqId: string, ok: boolean, data?: any, error?: string, revision?: number }`
- Push: `{ dir: 'brain->ui', type: 'state-update', revision: number, state: object }`

### Legacy v1 Actions (100% Preserved)
`get_state`, `save_config`, `runtime_action`, `list_targets`, `list_models`, `pick_model`, `scan_stickers`, `send_test_message`, `open_task`

### New v2 Actions
- `persona.list` → forwards to `persona/list`
- `persona.get` → forwards to `persona/get`
- `persona.save` → forwards to `persona/save`
- `persona.delete` → forwards to `persona/delete`
- `persona.bindings_save` → forwards to `persona/bindings_save`
- `persona.preview` → forwards to `persona/resolve` (with live `config` fallback)
- `persona.reanchor` → calls `persona/bindings_save({ patch: { bumpReanchor: true } })` + clears room fingerprint cache
- `persona.mood_reset` → forwards to `persona/mood_reset`
- `memory.list` → forwards to `memory/list`
- `memory.search` → forwards to `memory/search` (UI runs as `scope: 'owner'` unless filtered)
- `memory.save` → forwards to `memory/save`
- `memory.delete` → forwards to `memory/delete`
- `memory.pin` → forwards to `memory/pin`
- `memory.people` → forwards to `memory/people`
- `memory.audit` → forwards to `memory/audit`
- `memory.graph` → forwards to `memory/graph`
- `orchestration.snapshot` → aggregates:
  - `ledger` (`rooms`, `runs`, `dispatches`, `remoteTasks`, `companions`, `roomBindings`, `handoffs`)
  - `projects`: live Cindy projects (`cindy.targets.list({targetKind:'project'})` + `cindy.tasks.imProjects()` + `cindy.host.call('cindy_helper','list_projects')`)
  - `projectTasks`: map of `projectDir -> tasks[]` via `cindy.observe.projectTasks` (best-effort for bound local projects)
  - `companions`: rich companion list with `status`, `activity`, `interactions`, `lastReplyAt`
  - `devices`: live device list
  - `usage`: optional subscription quota snapshot from `cindy.host.call('cindy_helper','get_subscription_usage',{})` (graceful `null` if unavailable)
  - `capabilities`: live `cindy.tasks.capabilities()`
  - `roomPressure`: computed per-room `{ roomKey, label, taskId, turnCount, maxTurns, percent, status, lastActivityAt, pendingHandoff }`
- `orchestration.bind_room` → validates any `chatModelRoute`/`dispatchModelRoute`/`taskModelRoute` against the 3-source gateway allowlist, then saves via `orchestration/bind_room`
- `orchestration.confirm_permission` → calls `cindy.tasks.confirmImPermission(...)` if supported, returns `{ granted, grant?, error? }`
- `orchestration.cancel_run` → calls `cindy.tasks.cancel({ runId })` + updates ledger
- `orchestration.archive_task` → calls `cindy.tasks.archive({ taskId })` + updates ledger
- `orchestration.handoff_room` → triggers gentle session handoff (summarizes recent context into ≤400 chars via `oneshot_text`, archives old room task if idle, resets room session with `pendingHandoff` note)
- `orchestration.open_target` → opens `companionId` (`companions.open`), `taskId` (`observe.openTask` or `observe.openSession`), or `sessionId + deviceId` (`observe.openSession`)
- `orchestration.get_interaction` → `cindy.companions.interaction({ companionId, interactionRef })`
- `orchestration.answer_companion` → `cindy.companions.answer({ companionId, interactionRef, answer })`
- `orchestration.decisions` → forwards to `orchestration/decisions`
- `backup.export` → forwards to `backup/export`
- `backup.list` → forwards to `backup/list`
- `stickers.list` → forwards to `stickers/list`
- `stickers.update` → forwards to `stickers/update`
- `stickers.delete` → forwards to `stickers/delete`
- `stickers.retag` → forwards to `stickers/retag` and triggers a background tag pass
- `send_private_test` → forwards to `send_private` (owner-only)

---

## 6. Manifest (`ghost.json`) v2.0.0 Additions

- `"version": "2.0.0"`, `"minCindyVersion": "0.1.165"`
- Keep ALL existing v1.3.0 tools including `qq_send_voice` & `qq_probe_voice` and `"cindy": { "text": ["oneshot"], "models": ["media_request"] }`.
- Add tools:
  1. `qq_send_private_message` (`{ userId?, text, dedupeKey? }`, NO `approval: "each-call"`, strict server-side owner-only + dedupe + audit)
  2. `qq_memory_search` (`{ query, scope?: "owner"|"public", timeRange?, limit? }`)
  3. `qq_memory_write` (`{ layer: "owner"|"public", subkind: "shared"|"core"|"journal"|"public_entries", content, title?, tags?, pinned?, category? }`)
  4. `qq_persona_get` (`{ roomKey?, scene?: "chat"|"group"|"task" }`)
  5. `qq_orchestration_status` (`{}`)
- Add host capabilities:
  - `"agent"`: `{ "tasks": true, "targets": true, "observe": true, "companions": true, "hiddenTasks": true, "hostTools": ["history", "control", "handoff", "usage"] }`
  - `"subscribe"`: `{ "hooks": ["will-search-memory"] }`
