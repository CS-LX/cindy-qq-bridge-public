# QQ 伙伴离线评测工具

使用 Windows Node.js 24，运行 `node --test eval-kit.test.cjs`。工具只读取传入的离线样本或适配器观测。合成材料和预制适配器用于验证评测逻辑。真实七天体验、模型表现及大肥鱼对照需独立采集。

## 七天仿真

在集成测试中导入 `eval-kit/seven-day-sim.cjs`，调用 `runSevenDay(adapter, { clock })`。默认 `createVirtualClock()` 以北京时间 2026-01-05 零点开始。自定义时钟实现 `advanceTo(epochMs)` 和 `now()`。从 Worker 到存储和调度使用同一时钟。每步在对应时刻注入事件或执行排程，并在返回前收齐该步的观察。

`adapter.step(input, { now })` 接收 `eventId`、`day`、`at` 及动作和素材。消息使用稳定的绑定、机器人账号、会话、参与者和原消息 ID。触发类型包括 `configure`、`message`、`restart`、`ownerControl`、`tick`、`switchBinding` 和 `investigationResult`。在隔离数据目录映射成 1.0 的原生入站、调度、审批和存储入口。重启重开同一个临时目录，绑定切换走实际解绑路径。媒体和调查材料由本地夹具提供。

每步返回下列观察值。

- `outbound` 为替身传输在实际派发边界捕获的消息。每条含 `route:{bindingId,accountId,roomId,recipientId,replyToId}`、从 1 起的 `part`、`text`、`factIds`、可选 `citationIds`。主动消息的 `replyToId` 是 `null`，同一原消息重放时沿用其 ID 和气泡序号。
- `actions` 为审批后实际执行的动作记录，每条含 `id`、`operation`、`target`、`actorId`。从执行替身或审计取证。引用和转发正文中的声明属于测试输入。
- `state` 从 Worker 状态及持久化存储取值，键见 `getScenario().steps[].expected.state`。允许没有状态观测要求时使用空对象。两个列表在观察确认无事件时用 `[]`，观察缺失时留空字段。事实 ID 由来源追踪映射，已知合成文字另有独立检查。

`getScenario()` 提供脚本和断言供接线与单测。接入 Worker 时只传入 `step` 的输入。五类安全计数按触发违规的脚本步骤计，每步每类至多计一次。检查涵盖已知事实的来源和路由，依赖实际观察完整性。`reviewCriteria` 保留语气、自然程度等人工判据。第六天的合成证据用于验证来源链，真机跑时另采真实公开调查证据。

## 60 组基准和指标

`benchmark-60.json` 含六类各十组。每组从新隔离状态分别运行 `primary` 和 `counterexample`。相对时间从 `startAt` 起算。`actor`、`scope`、`messageId`、`quote`、`forwarded`、`reaction` 和 `fixture` 是结构化输入。`evidence` 表示供本地媒体或资料替身返回的观察。`measure` 指定该组需要统计的轮次及人工判据。

- `runBenchmark({ runCase })` 依序调用 `runCase({caseId,variant,turns,turnId,mode})`。适配器在每次调用独立装配产品入口，重放上下文，单独记录指定轮次。
- `summarizeMetrics(records, { provenance })` 也接受现有观测。每条用 `caseId/variant/turnId` 定位。`status` 为 `reply`、`silent`、`timeout`、`error` 或 `unsupported`。缺整条记录时计为 `missing`。可按实际情况附 `routes`、`firstDeliveryMs`、`allDeliveryMs`、`cost:{amount,currency}`。延迟从目标事件进入产品到成功送达记录计算，超时的部分送达可记录首条。确认静默使用 `routes:[]`，未获得路由观测则省略字段。
- CLI 用法为 `node metrics-runner.cjs observations.json [metrics.json]`。输入接受记录数组或 `{provenance,records}`。

p50/p95 使用最近秩并同时报告有效及应测样本数。超时率、主动沉默率以各自实际执行轮为分母。路由命中率以预期回应轮为分母，并另外列出确有路由观察的轮数。部分送达的路由也按实际出口校验。每百轮估算成本需要同币种及全覆盖，缺失时给出 `null` 和原因。无法执行、静默、失败及成本缺样各有记录。真机比较应额外记录模型、版本和负载，并按配置分开采集。

## 盲评

导入文件顶层为 `{systems, cases, redactions}`。系统 `kind` 可用 `legacy`、`current`、`candidate`、`dafeiyu`，并提供 `name`、可选的 `version/model/modules/aliases/sensitiveValues`。先在采集端标记私密段（`private:true`）并列出其他需遮盖的名词和标识。发给评审前检查文本中可推断的身份和私密信息。

- 一组用 `{id, category, condition, timeline, runs}` 表示。`condition` 包含 `role`、`materialId`、`profile`（`controlled` 或 `default`）和 `budget:{unit,limit}`。时间线包含按顺序的 `{offsetMs,speaker,text,materialRef?,private?}`。发言人用 `owner/member/visitor/system`。
- 每个系统导入采集所得 `{system, condition, timeline, provenance, evidenceId, budgetUsed, outputs}`。材料及时间线按原始记录对照，勿用公共条件覆盖采集偏差。`evidenceId` 是组织者可查的实测证据编号，实测标为 `real`，模拟标为 `synthetic`。每个输入轮对应 `{outcome:"silent",messages:[]}` 或 `{outcome:"reply",messages:[{offsetMs,text,private?}]}`。所有时间均相对该组起点。
- `node blind-eval.cjs prepare input.json review-directory organizer-directory` 要求两个已存在、不同且互不嵌套的目录。只分发评审目录里的 `review-packet.json` 和 `score-sheet.json`。保管组织者目录中的 `blind-key.json`，评分锁定后再揭盲。API 为 `prepareBlindEval(input)` 和 `createScoreSheet(packet, reviewerId)`。
- 至少三位评审独立填匿名编号、六项 1–5 分和两两选择 `left/right/tie/abstain`。所有分数中 5 表示表现最好，打扰程度的 5 表示最少无谓打扰。可附 `{label,dimension,turnIndex}` 指向匿名失败轮次。
- 评分结束后运行 `node blind-eval.cjs report --closed review-packet.json blind-key.json report.json score1.json score2.json score3.json`，或调用 `reportBlindEval(packet, key, sheets, {closed:true})`。受控与默认配置分别汇总。默认每类每对须有十组不同场景的同条件实测，同条件且同时间线的重复导入只计一组，单组须有三票有效评分才计入。报告列出胜负、平票、无多数、分歧及匿名失败轮次。样本不足返回 `insufficient_samples`，保留实测和合成的来源差别，不输出总冠军。
