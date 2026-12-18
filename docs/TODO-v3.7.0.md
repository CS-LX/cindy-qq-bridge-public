# QQ Bot Bridge v3.7.0 ·「有心」情感引擎、连续生活线与自主能动性任务清单

> 原则：每完成一项立刻打勾 `[x]`，全部验证通过并上线探活后才算收口。
> 插件通用名称：**`QQ Bot Bridge`**（底层 `id` 保持 `cindy-qq-bridge` 平滑升级零破坏）。

---

## 一、通用改名与人设解耦
- [x] `ghost.json`：`name` 改为 `"QQ Bot Bridge"`，`mainView.title` 改为 `"QQ Bot Bridge"`，`version` 升至 `"3.7.0"`，严禁扩大宿主高危权限
- [x] 前端文案去硬编码：`ui-src/main-view.html`、`ui-src/settings.html`、`ui-src/src/settings.tsx`、`ui-src/src/App.tsx`、`ui-src/src/views/SessionsView.tsx`、`ui-src/src/views/SystemView.tsx` 统一改为 `QQ Bot Bridge` 与动态 `botName`（保留用户已有 `config.botName` 不覆写）

## 二、5 维内稳态情感动力学引擎（`node/affect-engine.cjs`）
- [x] 新建独立模块 `node/affect-engine.cjs`（未来可无痛抽成跨端情绪插件）：
  - [x] 5 维向量：`valence`（-100~+100）、`energy`（0~100）、`patience`（0~100）、`missingOwner`（0~100）、`socialUrge`（0~100）+ 柔和基准值 + `innerMonologue` + `pendingVent`
  - [x] 指数时间衰减函数 `applyAffectDecay`（半衰期回归基准；非免打扰时段随主人沉默时长温和增长 `missingOwner`，主人互动后重置）
  - [x] 入站零 LLM 轻认知评价 `appraiseInbound`（善意/夸奖/搞笑增好感与愉悦；冒犯/阴阳怪气掉耐心与愉悦；主人互动缓解想念与坏情绪）
  - [x] 情绪行为映射 `describeAffectForPrompt`：低耐心允许冷处理/顶回去/真拒绝（`NO_REPLY`）；高想念驱动主动关心与撒娇；高分享欲驱动发废话/表情包；`pendingVent` 仅注入主人私聊吐槽讨厌鬼（严守单向隐私）
- [x] `life/state.json` 持久化 `affect` 字段，向后兼容旧版无 `affect` 的状态文件

## 三、连续生活线（`life/arcs.json` · 活自己的日子）
- [x] `node/life-store.cjs` 新增 `life/arcs.json` 白名单与 CRUD（`readArcs` / `upsertArc` / `deleteArc`，上限 12 条，纳入 `exportBundle`）
- [x] 支持分类：`book`（看书）/ `game`（打游戏如 GTA6/独游）/ `outing`（出去玩见闻）/ `hobby` / `group_plan` / `thought`，带 `progress`、`feeling`、`shareableInGroup`
- [x] `soulContext` 精简注入最多 3 条活跃生活线（≤ 450 字；群聊仅注入 `shareableInGroup: true` 的公开生活线）
- [x] `ghost.json` & `main.js` 新增主人/Cindy 专属工具 `qq_update_life_arc`（群友禁调）及 `qq_update_memory` 情感增量支持

## 四、群友动态关系、印象值与近期事件（升级 `groups/<id>-members.json`）
- [x] `GroupMemberProfile` 新增动态字段：`affinity`（-100~+100 印象分）、`attitude`（实时一句话态度 ≤ 60 字）、`recentEpisodes`（近 3–5 天具体小事最多 5 条）
- [x] 群聊入站交互实时微调 `affinity`，异步提炼时结合近期发言增量更新 `attitude` 与 `recentEpisodes`（严防 Prompt 注入与单方自称；支持“你还记得我昨天/前天怎么怎么吗”）
- [x] 被某群友持续冒犯导致 `patience <= 30` 或 `affinity <= -25` 时，记录脱敏 `pendingVent` 供私聊向主人吐槽

## 五、主动行为引擎与每 2 小时心流脉搏（Cindy Scheduler）
- [x] 升级 `maybeSendProactiveDm`：支持 4 类自然触发（向主人吐槽群里讨厌鬼 / 想念主人并关心对方今日心情与趣事 / 分享正在追的书或游戏生活线 / 发现与日记跟进），严守免打扰时段、每日额度与未回退避
- [x] 新增闲聊群主动冒泡开关（`life.proactiveGroupEnabled`，仅限 `smart` 非工作群、冷却 ≥ 4 小时、每日至多 1 次、受 `socialUrge` & `energy` 驱动，工作群永不主动水群）
- [x] `main.js` 实现 `life.trigger_heartbeat` 脉搏引擎（情感衰减 + 简短内在独白 + 生活线推进 + 主动行为决策 + 渴望驱动能力缺口登记）及 `qq_self_inspect` 补齐 `affect` / `activeArcsCount`，并暴露 `qq_trigger_heartbeat` 工具
- [x] 在 Cindy Scheduler 创建「每 2 小时心流脉搏与渴望自省」定时任务（`d005c293`），挂载 **0 Token `preRunHook`**（平静期/免打扰期直接 `exit 2` 零消耗跳过；有情绪拐点、想念过线、委屈吐槽或异常时放行）

## 六、前端 UI 全面可视化（`ui-src/`）
- [x] `ui-src/src/types.ts` 补齐 `AffectVector`、`LifeArc` 与 `GroupMemberProfile` 的 `affinity` / `attitude` / `recentEpisodes` 类型
- [x] `ui-src/src/views/LifeView.tsx` 升级：
  - [x] 5 维情绪动力学仪表盘（心情/精力/耐心/想念值/分享欲进度条 + 内在独白 + 待吐槽提示 + 「立刻跳一次心流脉搏」按钮）
  - [x] 「近期生活线（看书 / 打游戏 / 见闻）」管理卡片（查看、新建、更新进度、切换群内可分享、归档/删除）
  - [x] 闲聊群主动冒泡开关与冷却配置项
- [x] `ui-src/src/views/SoulMemoryView.tsx` 升级：
  - [x] 群友画像卡片展示并可编辑 **动态印象分 `affinity`（彩色徽标）**、**实时态度 `attitude`** 与 **近期小事 `recentEpisodes`**
  - [x] 群友列表按 `locked → affinity/活跃度` 排序

## 七、测试、打包、部署与实盘验活
- [x] 补充完整单元测试（`node/affect-engine.cjs` 衰减与评价、`life/arcs.json` CRUD、群友 `affinity`/`attitude`/`recentEpisodes` 与单向 `pendingVent`、`maybeSendProactiveDm` 四路触发、防串群与防注入）
- [x] 跑通全量 `node --test test/node-runtime.test.cjs test/brain-v3.test.cjs`（114 / 114 通过，0 失败）
- [x] 跑通前端 `npx tsc --noEmit && npm run build`（0 报错）
- [x] 保留 `cindy-qq-bridge-3.6.0.lkg.cindy` 黄金回滚包 → `ghost_forge_pack` → 空闲窗口 `ghost_forge_install` 升级至 `QQ Bot Bridge v3.7.0`
- [x] 实盘验证：`qq_status` 在线、`qq_self_inspect` 返回 `affect` 与 `activeArcsCount: 2`、核对 `packageSha256` 一致（`f76f83da...`）、`git commit` + tag `v3.7.0`、同步通知小汐主会话并勾完本清单所有项
