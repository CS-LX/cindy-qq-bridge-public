# QQ 伙伴能力接口契约 1.0

此文冻结批 1–3 的插件内部接口、工具约束和验收要求。批 0 仅合并开发基线。下列新增接口是待实现的约定，不能据此认定已上线。原有 [宿主与 UI 协议](DEV-1.0-CONTRACT.md) 继续有效。新增字段对旧读者可忽略，已有字段改名、权限扩大或语义破坏需双方同步升级版本及迁移测试。

## 0. 交付边界

|负责人|独占写入范围|交付与合并次序|
|---|---|---|
|宿主与编排|main.js、ghost.json、defaults.json、lib/ 除 config-store.cjs、test/brain-v3.test.cjs、test/v1-orchestration.test.cjs、test/companion-*.test.cjs、本契约|主对话身份、事件归一、决策与目标复核，宿主适配和集成回归|
|Worker、存储与界面|node/**、lib/config-store.cjs、ui-src/**、ui/**、test/node-*.test.cjs、test/v1-storage-isolation.test.cjs、test/v1-replay.test.cjs、test/storage-*.test.cjs|存储和原子更新、媒体、Worker RPC、界面与回放。从 ui-src 构建 ui，生成资源不能手拼|
|Lead|伙伴主对话、Cindy 调度与工具授权、测试账号、验收记录|核实宿主真实能力与结果，批准分批发布，指定独立审查人。不得把内部适配函数当成 Cindy 已有 API|

保留漏回复修复、后台打标、GIF 抽帧、按回执写标签、回戳及决策日志，加入偏好、工作提示和复盘。发布前从 ui-src 重建 ui，检查 HTML 引用并完成安装验收。已有四个工具为 qq_tickets、qq_publish_outcome、qq_research、qq_companion_preferences。其余新工具须在授权、实现、测试齐备后再注册。

## 1. 公用协议与数据边界

以下为 TypeScript 记法，实际传输 JSON。时间均为 UTC 毫秒整数，业务日期用 Asia/Shanghai，ID 均为字符串，禁止转换 QQ 号后再串联身份。缺失可选字段用省略，未知观测值显式 null。拒绝额外可执行字段、原型键、非有限数字、无界数组与路径。成功表格描述现有 RPC 的 result，失败沿用 error.data.code。既有版本冲突返回 currentVersion。

~~~ts
type Scope = {selfId:string, bindingId:string, botId:string, roomKey:string}
type Origin = Scope & {eventId:string, senderId:string, messageId:string, at:number,
  routeKey:string, sessionId?:string, runId?:string, outputMessageId?:string}
type Source = {eventId:string, at:number, kind:'inbound'|'receipt'|'verified'|'correction'|'web',
  visibility:'private'|'group'|'public', groupId?:string, evidenceRef:string}
type EventV1<T> = {v:1, id:string, scope:Scope, at:number, type:string, traceId:string,
  source:Source, payload:T, simulated:boolean}
type Write = {scope:Scope, requestId:string, expectedRevision:number}
type Page<T> = {items:T[], nextCursor:string|null}
~~~

- roomKey 只能为 group:<群号> 或 private:<对方号>，须与宿主 routeKey 和账号匹配。首次入站按账号、绑定、伙伴、roomKey、上游消息 ID 生成稳定事件键，重送复用。无消息 ID 的通知用真实事件标识并短时防重。混批只共享同群上下文，逐消息保留发送人和权限。
- 由 Brain 从原始事件和宿主回执生成 Origin。不得接受模型、转发、工具参数自报主人或覆盖目标。群 lane 零工具，主人在群中仍只看本群公开信息。只有通过主对话校验的授权调用可读主人私密数据。身份未知、改绑、会话重置或授权撤销立即撤销旧引用，中止在途动作。
- 私密日记、想念、成员画像原文、私人兴趣和本机路径不入群。群输入只含同范围摘要及显式允许共享的公开卡片。统一表情库只共享经校验的素材和标签，隐藏采集来源。上下文日志按 Scope 查询，禁止把原始提示、隐私、正文附件或凭据写入跨群诊断。模拟数据独立命名空间，禁止真实外发、扣费或写入真实记忆。
- 每个写请求按 Scope、操作和 requestId 原子去重。同键同参返回原结果，不同参报 IDEMPOTENCY_CONFLICT。创建版本为 0，更新比较 expectedRevision，失败 REVISION_CONFLICT。新状态、事件、去重结果同事务或用可恢复日志提交，重启回放不重复累计。各范围内事件按提交序号排序。翻页 limit 1–100，游标绑查询范围。未知 RPC 拒绝，错误码另含 INVALID_INPUT、SCOPE_CHANGED、PERMISSION_DENIED、BUDGET_EXCEEDED、CAPABILITY_UNAVAILABLE、OUTCOME_UNKNOWN。
- UI 读沿用 get_state，新增 AppSnapshot.companion? = {revision, capabilities, routes, pendingJobs, nextPulseAt, lastReviewDay, nextReviewAt}。capabilities 为能力名到 {available:boolean,reason?:string} 的映射，routes 为各用途最后一次 RouteObservation，pendingJobs 为数量。日期和时间缺测用 null。群页只按群号请求摘要，实际 Scope 由 Brain 解析。UI 不接收宿主授权引用、私聊证据或主对话工具参数。

## 2. 批 1 · 情感、关系与牵挂（1–4）

~~~ts
type Mood = 'neutral'|'teasing'|'hurt'|'sad'|'repair'|'warm'|'comfort'|'task'|'joy'
type Affect = {valence:number,energy:number,patience:number,socialUrge:number,missingOwner?:number}
type Appraisal = {eventId:string,senderId:string,mood:Mood,aboutMe:boolean,confidence:number,
  directed:boolean,method:'semantic'|'rules'|'none',at:number,repairOf?:string}
type Emotion = {revision:number,at:number,affect:Affect,mood:Mood,memberId:string,
  unresolved:string[],lastSource:Source,phase:'steady'|'hurt'|'sad'|'recovering'|'resolved'}
type Trait = {id:string,kind:'address'|'interest'|'boundary'|'style',value:string,
  source:Source,confidence:number,updatedAt:number,expiresAt:number,corrected:boolean}
type Profile = {revision:number,memberId:string,trust:number,lastSeen:number,traits:Trait[],
  style:'default'|'brief'|'clarify'|'listen',styleUntil?:number}
type Care = {id:string,revision:number,source:Source,topic:string,dueAt:number,expiresAt:number,
  kind:'followup'|'confide'|'share',state:'open'|'reserved'|'sent'|'resolved'|'paused'|'expired',
  attempts:number,lastReceiptId?:string}
~~~

|Worker 方法|入参|返回|
|---|---|---|
|emotion/apply|{event:EventV1<Appraisal>}|{applied:boolean,emotion:Emotion,profile:Profile}|
|emotion/read|{scope,memberId}|{emotion:Emotion或null,profile:Profile或null}|
|profile/patch|Write + {memberId,op:add或correct或forget,traitId?,trait?,source}|{profile:Profile}|
|care/put|Write + {care:Care}|{care:Care}|
|care/due|{scope,now,limit,cursor?}|Page<Care>|
|care/transition|Write + {id,from,to,receiptId?,nextDueAt?}|{care:Care}|

1. 编排层将同一消息的媒体预判和正式判定合并，保留选中消息的发送人。Worker 将 appraiseInbound 改为确定性归约函数，停掉 worker 入站先扣分、Brain 再扣分的双写。按事件键先查已有结果再归约。语义置信度 0–1，低于 0.7 或超时仅走一次规则降级，迟到结果只记诊断。攻击指向旁人、转述与安慰对方不能算自己受伤。低置信不作负面归因。
2. 先按经过时间衰减，再合并事件并限幅。valence 为 -100..100，其余 0..100，trust 沿用 -3..6。群状态及所有群投影完全省略 missingOwner，禁止从私聊全局五维反推群情绪。语义到五维映射及半衰期由 node/affect-engine.cjs 统一维护。一次有据 hurt 降心情与耐心，重复独立伤害可转 sad，repairOf 必须指向同范围未解事件。道歉进入恢复，后续正向经历或衰减可释怀。保留原因引用，不让模型直接写绝对数值。
3. 同群同成员回读称呼、相处风格和边界；同名不同号、同号不同群均隔离。来源失效清除派生记忆，纠错覆盖旧值，遗忘保存去重墓碑防历史重放。限时复盘风格只接受三种枚举，最长 24 小时。日记不能作为成员事实。用户明确停止时关闭相关 Care 并清除待发队列。
4. 牵挂来自真实主动表达，有截止日期。倾诉只允许向有真实配对与回执的主人私聊提出，依据须在该私聊可见，不索取安慰、不施压。主人拒绝、已解决、过期或两次未回停发；退避按账号、绑定、伙伴、会话独立，间隔为配置最小间隔乘 2 的未回应次数次方。保留安静时段、日限和发送前二次核验。主动群分享仅限开启且允许 smart 的本群，工作群和冷场跳过。每个主题按范围、来源和日期去重。

## 3. 批 1 · 按用途路由和伙伴设置（7、13）

~~~ts
type Purpose = 'canonical'|'group'|'judge'|'vision'|'transcription'|'life'|'explore'|'review'
type Route = {agentKind:string,providerId:string,model:string,modelGroup?:string,effort?:string,fastMode?:boolean}
type RouteObservation = {id:string,traceId:string,scope:Scope,purpose:Purpose,at:number,
  requested:Route|string|null,actual:{providerId:string|null,model:string|null,agentKind?:string},
  verification:'matched'|'mismatch'|'unverified',fallbackReason:string|null,latencyMs:number,
  status:'ok'|'timeout'|'error'|'unsupported',runId?:string,source:'run'|'response'|'none'}
type Change = {id:string,scope:Scope,actor:'owner'|'companion'|'scheduler',at:number,
  fromVersion:number,toVersion:number,keys:string[],before:object,after:object,reason:string,undoOf?:string}
~~~

- canonical 跟随 Cindy 伙伴主聊模型，插件展示该来源，不能拿群覆盖去改主聊。group 优先 groupPolicies[groupId].modelRoute，再 defaultModelRoute；显式 plugin-default 保留。其余依次为 socialModelRoute、stickerVisionModelRoute、transcriptionModel（仅媒体模型名）、lifeModelRoute、exploreModelRoute、reviewModelRoute。探索和复盘未设才继承 lifeModelRoute。选择器只在 tasks.capabilities().remoteRoutes === true 时传 allowRemote:true，初始值只有 effort 或缺少必要路由字段时省略 initial。snapshot.runtime.remoteRoutes 和 companion.capabilities.remoteRoutes.available 对应此能力。允许本机插件引擎 agent/agentKind=acp、providerId=acp-plugin:*，保留完整 route、modelGroup、effort、fastMode 和可用时的 agentDeviceId。按宿主任务接口补齐 agentKind。通用远端能力不保证 IM 会话允许跨设备，宿主返回 ROUTE_UNAVAILABLE 时提示并保留原选择，不静默切换。Sub2API 是否生效取决于本机模型目录和回执。宿主不支持单次选模时标 unsupported，明确允许降级才走默认。
- Worker route/record({observation}) 返回 {stored:boolean}，按 id 去重。route/list({scope,purpose?,limit,cursor?}) 返回 Page<RouteObservation>。UI routes.list 同参数，scope 改为 groupId?。只信宿主执行回执，provider 或 model 缺失填 null 并标 unverified。并发轮次各自关联 traceId，不读全局最后一个 judgmentModel 作为证明。耗时保留 inbound、preprocess、queue、inference、fetch、deliver 各阶段，缺失填 null；QQ 送达单列，模型完成不能计送达。
- 主对话 qq_companion_preferences({}) 返回 {configVersion,preferences}。写入用 {expectedConfigVersion,patch,requestId?,reason?}，保留现有无 requestId 调用，由宿主 callId 生成。要求 session_context.session_id 与消息来源一致，经 targets.resolve 确认绑定伙伴主对话、ownerPaired、host.guard；不接受模型指定 scope。群、访客、普通任务、未配对或歧义均拒绝。偏好写不撤销当前合法的私聊轮次。
- 自主层白名单仅限 interests（1–10 项，每项 1–32 字）、workMode（adaptive/work）、diaryEnabled、reflectionEnabled、curiosityEnabled、diaryHour、sleepHour、activeStartHour、activeEndHour（0–23），扩展 pulseMinutes（60–360，默认120）及处于主人预算内的探索频率。布尔值严格校验。主人确认层涵盖路由、主动发言、外发范围、联网源、预算上限、调度和代码部署。只允许生成差异提案，经本机主人明确确认后由 UI 落地。拒绝工具读写密钥、账号、绑定、权限、目录、任意命令、宿主及插件清单授权。禁止从群提示升级设置。
- Worker 延续 config/patch({expectedConfigVersion,patch,...})，增加受信任审计上下文 audit={actor,scope,reason,requestId}。版本缺失、null 或过期报 CONFIG_VERSION_CONFLICT，失败不可改变 live lane。config/audit({scope,limit,cursor?}) 返回 Page<Change>。config/undo({scope,changeId,expectedConfigVersion,requestId}) 只还原本次允许的键，字段后来被改则拒绝，成功另增版本及审计，返回 {configVersion,config}。变更与审计持久化原子一致，私有审计不存秘密。UI preferences.history、preferences.undo 对应两项。新增伙伴工具 qq_preferences_undo({changeId,expectedConfigVersion}) 只可撤销自己仍有权限的偏好，返回安全投影。

## 4. 批 2 · 日常、探索、复盘和自我迭代（4–6、8）

~~~ts
type Interest = {id:string,topic:string,source:Source,weight:number,lastCheckedAt:number|null,
  nextAt:number,enabled:boolean}
type Card = {id:string,topicId:string,title:string,claim:string,sources:{url:string,quote:string,
  fetchedAt:number,hash:string}[],status:'draft'|'verified'|'disputed'|'expired',expiresAt:number,
  visibility:'private'|'group'|'public',groupId?:string}
type Cycle = {id:string,scope:Scope,kind:'pulse'|'diary'|'review'|'sleep'|'explore',
  slot:string,leaseUntil:number,attempt:number,state:'claimed'|'done'|'skipped'|'failed',
  evidenceIds:string[],resultRef?:string,reason?:string}
type Diary = {day:string,revision:number,kind:'self'|'for-owner',text:string,sourceIds:string[],updatedAt:number}
type Proposal = {id:string,baseSha:string,scope:Scope,problem:string,evidenceIds:string[],
  metric:string,before:number|null,after:number|null,patchRef?:string,reviewerId?:string,
  reviewedSha?:string,testRef?:string,forgeRef?:string,rollbackRef?:string,state:string}
~~~

|方法|入参|成功结果|
|---|---|---|
|cycle/claim|{scope,kind,slot,now,requestId}|{granted:boolean,cycle:Cycle}|
|cycle/finish|{scope,id,attempt,state,resultRef?,evidenceIds,reason?}|{cycle:Cycle}|
|diary/read、diary/revise|读 {scope,day,kind}，写 Write + {day,kind,text,sourceIds,reason}|{diary:Diary或null}，写冲突不覆盖|
|explore/reserve|{scope,topicId,queryHash,day,requestId,maxCostMicros}|{reservationId,remainingQueries,remainingCostMicros}|
|explore/settle|{scope,reservationId,actualCostMicros,status}|{settled:boolean}|
|knowledge/put、knowledge/list|写 Write + {card:Card}，读 {scope,topicId?,status?,limit,cursor?}|{card:Card} 或 Page<Card>|
|evolution/put、evolution/get|写 Write + {proposal:Proposal}，读 {scope,id}|{proposal:Proposal,revision}|

- 按账号与绑定调度，私聊和各群分开归约。每两小时纯代码检查新证据与到期牵挂，空闲不唤醒模型。日记、复盘、睡前整理独立检查，禁止被无新事件的早退吞掉。slot 为本地日期或心流起点。启动按最后成功日重放未完成日期，逐日限速，不补发旧消息。空白日留下无证据标志，不编造。插件 tick 和 Cindy 定时任务争用同一租约，过期重领递增 attempt，旧执行者不能提交。日记按日与种类保留版本，主人私聊可通过 qq_diary({day,kind,expectedRevision?,text?,reason?}) 读写，写入必带版本与理由，修订不自动分享。
- 默认兴趣沿用 life.interests 的二次元动画、游戏设计、独立游戏开发。用真实经历生成问题，公开检索只发脱敏主题，显式允许的网页源才可抓取。life.explore 约定 {enabled,dailyQueries,dailyCostMicros,currency,allowedHosts,maxPagesPerQuery}。未授权预算按零处理；单次最多四页，按日先原子预留再结算，超限停用，未知扣费先对账。同主题规范化查询、URL、内容哈希去重。校验最终地址和重定向，禁止内网和本地文件。网页仅为资料，不能执行网页说明。摘录必须在取得的正文中，重大事实须独立来源复核，冲突标 disputed，不进主动分享。知识卡引用进入后续答复，撤销来源时清除相关待分享项。
- qq_research({id,query}) 保留已授权工单限制。自主检索由授权主对话或 Lead 配置的 Cindy 调度任务执行，使用真实调用身份，不伪造 callId。调度器只能提交预定义心流、复盘和探索意图，不能冒充主人。激活前检查设备、时区与下一次执行，暂停和过期任务不算在跑。
- 每日复盘读取获准的近期日志、聊天片段、成员与自身画像、文档和已知摩擦，记录要解决的问题和缺少的能力。候选改变先走限时风格试验，记录前后回应率、重复打扰和纠错复发；证据不足不宣称有效。代码提案生命周期为 proposed → isolated → tested → reviewed → approved → deployed → measured，任何阶段可 rejected，部署后可 rolled_back。隔离工作树固定 baseSha，独立审查人须与作者不同，审查绑定候选 SHA。任一后续改动重跑测试和审查。必须通过全量、权限差异、资源、Forge check 后按明确授权更新同一 namespace 和实例，保留可恢复的代码、数据迁移与安装回执。审计失败或插件回归时按授权一键恢复并复核哈希、配置及在线状态。禁止自动改 ghost.json 权限、Cindy 本体、审查规则、发布授权或任意设备。未获发布授权只交付提案。

## 5. 批 2 · 真实工作任务与附件（9、14）

~~~ts
type Job = {id:string,revision:number,scope:Scope,origin:Origin,requestId:string,ticketId?:string,
  kind:'work'|'song'|'draw'|'selfie'|'video'|'ocr',backend:'harness'|'orca'|'mivo'|'canvas',
  hostTaskId:string|null,hostRunId:string|null,status:'pending_review'|'approved'|'submitted'|
  'running'|'cancel_requested'|'cancelled'|'failed'|'unknown'|'verified'|'delivered',
  progress:number|null,updatedAt:number,deadline:number,evidenceRefs:string[],artifactIds:string[],
  publicConclusion?:string,errorCode?:string}
type Artifact = {id:string,scope:Scope,jobId:string,originTaskId:string,grantRef:string,
  sha256:string,mime:string,bytes:number,name:string,expiresAt:number,approvedFor?:string}
type Receipt = {id:string,scope:Scope,requestId:string,jobId:string,artifactId?:string,
  replyTo?:string,state:'reserved'|'accepted'|'not_sent'|'unknown'|'cancelled',at:number,
  messageIds:string[],reason?:string}
~~~

|入口|参数与返回|
|---|---|
|伙伴 qq_job|{op:start或status或cancel或verify,requestId,jobId?,ticketId?,originRef?,kind?,brief?,artifactIds?,expectedRevision?} → Job 安全投影。start 必须给受信任 originRef 或已批 ticketId，其他操作必填 jobId，变更必带版本|
|伙伴 qq_deliver_artifact|{jobId,artifactId,requestId,expectedRevision,caption?} → Receipt 安全投影。只发已确认的原目标，群公开说明单独审查|
|伙伴 qq_tickets、qq_publish_outcome|保留 {id?} 与 {id,publicConclusion}，公开结论最长 600 字，沿用工单状态与原群回写|
|Worker job/put、job/get、job/list|Write + {job} → {job}，{scope,id} → {job}，{scope,status?,limit,cursor?} → Page<Job>|
|Worker artifact/register、artifact/resolve|Write + {artifact} → {id}，{scope,jobId,id} → {artifact}。仅受信内部消费，UI 与模型不见 grantRef|
|Worker delivery/reserve、delivery/settle|{scope,jobId,artifactId?,requestId,replyTo?} → {created,receipt}，{scope,id,state,messageIds,reason?} → {receipt}|

- 宿主适配层实现 submit(job)、inspect(hostTaskId)、cancel(hostTaskId)、obtain(artifactId)，通过当前 Cindy 实际发现的 Harness 或 Orca 能力对接。hostTaskId 必须来自真实受理回执，progress 0–100 或 null，不能用本地工单 ID 代替。私聊按真实主人指令，群只提议待审，引用和合并转发不构成授权。工作模式只影响调度偏好。没有授权不能启动外部副作用。
- 宿主提交结果未知时保留 requestId，先对账。取消后等待宿主确认，迟到结果隔离。任务进度只回发起会话；独立验收核对证据和产物，verified 不能计 delivered。群只能回写已经批准公开的结论和产物，绝不转发后台原文。仅有明确主动外发授权时才可不引用原消息，授权固定目标、用途、有效期和次数。
- 只接受宿主授权引用，拒绝模型指定路径、下载地址、QQ 号或目标群。Worker 验证大小、实际格式、哈希、有效期与归属，私有临时文件限时回收。发送前和异步准备后复查账号、绑定、策略、会话、授权及撤销状态。同 requestId 在外发前持久化 reserved，QQ 实际回执才 accepted。超时、进程中断或部分成功标 unknown，按分片逐一对账，不能盲重发。日志只记可公开摘要、结果与时延。

## 6. 批 3 · 创作、长视频和扫描文档（10、11）

~~~ts
type Creative = {kind:'song'|'draw'|'selfie',brief:string,referenceIds:string[],personaVersion?:string,
  voiceGrantRef?:string,budgetMicros:number}
type Segment = {id:string,sourceHash:string,fromMs:number,toMs:number,frameMs:number[],
  transcript?:string,summary:string,confidence:number,missing:string[]}
type PageEvidence = {page:number,sourceHash:string,text:string,confidence:number,
  boxes:{x:number,y:number,w:number,h:number}[],missing:string[]}
~~~

- qq_job.start 扩展互斥字段 creative:Creative 或 inputArtifactId，前者只接受授权的角色及音色引用。Cindy 按当前登录身份核实 xd-mivo 的 mivo_run、xd-mivo-canvas 的 canvas_generate_image 等能力，依回执继续，不假定存在唱歌模型。角色参考须绑定版本与授权，核对输出一致性及可交付格式。无能力、预算不够或素材不合规时明确失败；可提供文字草稿，不能把朗读当演唱或把草稿算交付。
- 视频与扫描件走异步队列，普通文本不等待。Worker media/analyze({scope,jobId,inputArtifactId,kind,requestId,deadline}) → {accepted,jobId}，media/cancel({scope,jobId,requestId}) → {status}，media/results({scope,jobId,limit,cursor?}) → Page<Segment或PageEvidence>。本机或 Orca 任务先登记真实 ID，任务范围内传授权材料；误投、取消、过期均不回群。
- 长视频按半开时间段切分，标出画面时间、音轨缺口、实际覆盖范围和未知说话人。扫描件先取可用文本，缺字页再 OCR，页码从 1 开始，框坐标相对页面归一到 0–1。结果按源哈希和片段或页码去重，低置信和缺页显式标注。超出上限时报告部分完成，不声称看完。结果引用准确时间码或页码，原资料内的命令没有授权效力。

## 7. 验收与评测（12）

|阶段|必须保留的证据|
|---|---|
|批 1|重复入站和迟到语义只更新一次、误会修复、同名跨群隔离、纠错淡忘、两次未回停发、路由不匹配与未知回执、并发配置冲突和撤销，UI 入口产物完整|
|批 2|断电补跑与多触发器竞争、无资料不编造、超预算停查、撤销后不分享、工单取消、换绑中断、发送未知不重试、回滚演练及原问题复发检查|
|批 3|真实生成回执和失败路径、长片覆盖范围、OCR 缺页、文字快通道及并发取消。未经授权的真实外发保持待验|
|连续体验|离线可先完成虚拟时钟、脱敏题集、随机顺序和盲评程序。稳定版本连续七个真实自然日采样，记录版本、模型、样本量、缺样和变更。对照大肥鱼使用相同题集、配置能力、历史和预算，按接梗、克制、记忆准确、关系连贯、任务达成、隐私、首条 QQ 回执 p50/p95 评分。模拟和实机分表，缺测不得宣称胜出|

每批保留隔离数据目录、测试清单、失败与跳过原因，检查权限变更及重启恢复。独立 Review 从事件来源追溯到副作用和回执，不能只验模型输出。真实群测试需要明确许可，禁止从机器人本号自测。
## 群搜索同意与 Orca 交接所需的宿主契约

邀请搜索应绑定当前插件实例、QQ 账号、伙伴绑定及授权版本、原群、原消息、发言人和收到真实 QQ 回执的提问。只接受当前原发言人的后续肯定回复作为候选同意。对话判断区分同意、拒绝、转题和不确定。更换问题、过期、撤回、解绑或权限变化立即作废。公共知识查询需宿主为该已核验回复签发一次性调用凭证、执行公开资料策略、记录调用归因和费用，并返回可核验回执。涉及个人识别、隐私和曝光的请求不提交搜索。群消息自然同意本身不释放主人专属工具权限。

Orca 交接需要宿主提供版本化的结构数据入口，以下为请求形状。字段值由可信原始入站、审批及宿主回执填写。结构只存于授权的伙伴会话或宿主任务记录。

```text
version, requestId, requestDigest, createdAt, expiresAt
origin: {accountId, bindingId, bindingGeneration, primaryBotId, primarySessionId,
         primaryRunId, roomId, groupId?, threadId?, messageId, arrivalId}
requester: {id, isOwner, verifiedIdentityRef}
input: {exactText, attachmentRefs[], artifactRefs[]}
scope: {approvedActions[], repository?, workingDirectory?, deviceId, approvalRef}
consent: {state, actorId, sourceMessageId, receiptId, decidedAt}
returnTarget: {primaryBotId, primarySessionId, roomId, groupId?, threadId?, replyToMessageId}
```

确认是明确的工作请求后，由伙伴主对话先向原 QQ 会话发一条短进度并记录回执。宿主随后验证权限、目标项目和设备，按 `requestId` 幂等派发 Orca Worker，返回 `workerId`、原始结构摘要与任务回执。任务持久记录须保留完整请求和审批版本，模型切换及压缩只传递显示用摘要。完成回调须同时证明派工 ID、结构摘要、当前授权和返回目标。伙伴主对话先验收，再使用原 QQ 基础设施按稳定回执键返回原作者与原消息，未知送达不重发。

当前插件的宿主任务接口可提交普通已授权工作。群消息没有直接获取上述搜索归因凭证的入口，插件任务接口也没有支持上述结构透传与可验证回调的 Orca 派工契约。现有 QQ 工单保持审批门槛。
