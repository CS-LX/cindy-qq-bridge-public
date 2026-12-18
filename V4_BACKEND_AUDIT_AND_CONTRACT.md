# QQ Bot Bridge 4.0.0 后端审计与前端契约

基线为 Windows worktree 的 `对应历史版本`。协议保留 Cindy 插件 schemaVersion 3、现有插件 ID、数据目录和旧槽位映射。配置迁移号为 `4.0`，展示版本取包内 ghost.json 的 version。本文的 RPC 使用 UI 名字，带斜杠的 Worker 内部方法不供前端直连。

## 一、审计发现

| 调用链 | 基线事实 | v4 处理 |
| --- | --- | --- |
| 入站 → agentContext → soulContext | 同一轮并发读取 SOUL、长期记忆、群工作板、近期日志、成员印象、全局动态、任务台账，另查最多 120 个表情挑 8 条。历史有 4500 字符预算，仍会重复包含当前消息。 | 入站只取轻量状态、身份语气及最多 4 条近期历史，历史 JSON 共 700 字符。跳过当前消息。图片、引用、文档摘要和实际送达视频帧另计。档案、画像、台账和表情按需查。 |
| 工具目录和诊断 | qq_self_inspect 默认遍历各群成员并拼接工作板、归档、缺口和台账。限制单个数组的行数无法限制整个工具响应。 | 概览默认只给状态和目录；档案、群、缺口及台账分别分页。Agent 结果序列化后另验 UTF-8 字节数。工具参数保留，删除重复的长描述。 |
| 巡游、心跳 → 主动发送 | 无经历亦能写 thought；旧心跳把模型续写的进展写回生活线，后续分享又把它当依据。只读检查显示旧数据可含仅有想法的发现。 | 新网页笔记核对真实正文摘录，回执笔记核对已绑定任务的实际输出。旧 thought 保留供查看，不参与主动分享。心跳不再续写阅读进度。分享在发送前持久记录来源和正文指纹。 |
| 日记 → 背景模型 | 旧输入包含最近发现、跨日 trace 阶段以及人物设定，缺少谁在哪个房间说了什么。 | 入站和出站记录日期、房间、称呼、短原话、方向和消息 ID；日记按本地日期读取互动、知识卡和已复核摩擦，并附依据。当天没有证据时跳过。 |
| affect → 成员 | 非指向群消息也会命中 rude/harsh，并降低耐心和 affinity。 | directed=false 直接终止事件评价。指向判定来自私聊、明确 @、引用自己或合规戳一戳。词典仍用于直接互动，存在反讽及转述误判的可能。 |
| 群分享 → OneBot | 全局 shareable 标志只能说明可以公开，无法说明这个群听得懂。旧冷场阈值允许 48 小时前的最后发言。 | 仅给生成器本群近期切片，要求返回本群入站 ID 与逐字话题引用。最后来信须在 30 分钟内，有近期成员发言，上一条不能是自己。发送前复查策略、当前最后消息、免打扰和来源指纹。 |
| 配置 → 活跃任务 | 保存只写 KV 和 Worker，原地模型切换需单独操作。配置变化会使旧请求失效。 | 比较保存前后每个群的有效模型及 effort，只更新受影响槽；revision 冲突最多重新 get 两次。返回每个槽位的结果。 |
| 摩擦与能力账本 | 审计发现旧版已记录能力缺口。愿望或抱怨本身不能说明已经遇到可复现的问题。 | 抱怨先进入缓冲；只允许同会话的后续真实消息补后文。人工对照前后文后升格，缺口 ID 稳定，重试可识别。 |
| 存储、运行和媒体 | session-buffer、approval-queue 保有来源和审批归属；OneBot 有连接代际检查。media-bridge 已能校验本机文件及图片缓存，speech-encoder 已有 SILK 转码。file-preview 保留 ZIP 限额与 PDF/DOCX 元数据边界；link-preview 已逐跳验证并固定 DNS 地址。 | 继续使用这些入口；网图复用逐跳固定地址传输，校验 MIME 与魔数。新增 MP4 走 OneBot video 段，普通音频仍可当文件。后台读取消息时移除无条件状态广播。 |

同一离线私聊夹具在两个版本分别运行。五份文档共 13400 个中文字符、20 条历史、相同的当前消息，无附件。tasks.send 的 context 从 **47238 B 降到 1752 B，减少 96.3%**。这是该夹具的上下文大小；大型附件预览有单独的预算。清单 tools 压紧序列化约从 14.8 KB 降至 11.2 KB。宿主自行生成 ghost_info 并决定显示边界，插件无法设置其截断阈值。

## 二、实现与数据流

### 2026-12-10 生产巡检回归

- `gap-companion-scope-blocked-after-escalation`。主对话的定时心跳、自检、生活线、自动化、记忆维护和群策略工具复用现有入口。后台以宿主提供的 session_id 核对主人私聊映射及当前授权，已结束的伙伴转交记录只用于绑定原群回执。当前仍有群友、模拟或 Lead 来源时继续执行来源隔离。已绑定的主人伙伴在 scheduler 或 ACP 任务类型下也能恢复维护。独立群任务、群友槽、沙箱槽、专用 Lead 和 plugin_task 均不能使用主对话身份回退。
- `gap-sticker-vlm-batch-format-failure`。自动打标每轮最多两张，可接受 JSON 数组、单对象、代码块及 items/results/stickers/labels/data 包装。逐张核对 ID，只有单图单条结果才允许省略 ID。完全相同的标签合并；多图里缺项、冲突或无法解析的图片排队单张重试，批次格式错误不扣单图机会。单图连续失败两次后跳过，可通过 stickers.retag 重新排队。超时及宿主轮次失败仍按 1、5、15、60 分钟退避。
- 在 `traces.list` 中查看 stage=sticker_vlm。格式问题的 meta 包含 stickerId、batchSize、returnedCount、matchedCount、unknownIdCount、missingFields 和 issue（invalid_json / missing_id / missing_fields / conflicting_labels）。decision=retry 表示已安排单图重试，error 或 skip 表示单图失败或达到跳过上限。诊断仅保存结构与计数，模型原文留在打标任务中。

```mermaid
flowchart LR
  QQ[OneBot 入站] --> Gate[Worker 协议和来源闸门]
  Gate --> History[会话与媒体缓存]
  Gate --> Evidence[当日互动与摩擦缓冲]
  History --> Brain[Brain 精简上下文]
  Brain --> Slot[主人 / 群友 / 沙箱槽]
  Slot --> Auth[宿主身份与目标复核]
  Auth --> Media[OneBot 发送或审批队列]
  Owner[主人或工作台] --> Curiosity[好奇问题]
  Curiosity --> Harness[Orca 主任务与 Worker]
  Harness --> Card[带来源的知识卡]
  Evidence --> Diary[按日回顾]
  Card --> Diary
  Jobs[本地调度] --> Diary
  Jobs --> Feed[网页巡游与有依据的分享]
  Feed --> Card
```

- main.js 负责消息路由、Agent 授权、Cindy 任务及 UI 入口。node/worker.cjs 负责 OneBot、媒体和数据 RPC。node/evidence-store.cjs 负责好奇清单、知识、摩擦、分享收据和定时任务。新结构复用 LifeStore 的普通文件检查、路径白名单和原子替换。
- 数据位于原 data-v3 内。life/curiosity.json 保存问题；knowledge/index.json 保存卡片元数据，knowledge/<SHA-256>.md 保存正文；life/evidence/YYYY-MM-DD.json 保存当天最近 48 条短切片；memory/friction-buffer.jsonl 保留最近 16 项；automation.json 保存各任务下次可运行时间；life/share-receipts.json 保留最近 300 项目的地与来源、正文指纹。
- SOUL.md 是可成长层。soul/RULES.md 是随包只读资源，通用写入和快照回滚都不可覆盖。旧 SOUL、USER 及已有群档案按原路径读取；更改成长层、主人画像、长期记忆、表达规范前，最多保留三版历史。版本公开说明由包清单生成；主人显式发布 global 摘要也会同步 GLOBAL.md。私聊证据和日记留在私有存储。
- 调度依赖常驻 Brain 和 Worker。任务领取时先持久化 nextAt，以防重入；宿主离线期间不补发一串积压任务。分享同样先保留发送收据。进程在保留收据后、OneBot 确认前退出，可能漏掉一条分享，重启后优先避免重复投递。
- 主人私聊或 Cindy 主对话可启动有来源的调查。日常阅读、视频、剪辑和实验请求 gpt-6-luna，重研发可选 gpt-6.2-sol、gpt-6.2-astra。仅在宿主提供任务权限与 startTeam 能力时创建独立调查；团队 Lead 按请求建立 Worker。taskId/runId 表示调查已投递；读到完成轮次及其输出后方可记录回执证据。工作群前台继续走 qq_escalate_to_lead，群友执行请求走 qq_request_owner_approval。

### 独立评审后的三项后端修订

- 活动中的 Lead 伙伴对 QQ 工具的调用必须提交 `originId`。缺少来源时，后台在读取消息、发送媒体、更新群工作板之前拒绝调用。转交结束后，绑定的主人伴侣按现有身份规则恢复维护。
- 自动同步版本和全局公开摘要时，完整保留 `memory/GLOBAL.md` 的原有正文，包括换行和排版。写入前轮存三版快照。与其他普通文档相同，写盘上限为 64 KiB；追加将超过上限时，正文继续保留，新增说明可通过 `life.public_events` 查看。
- 视觉打标按待处理状态分页扫描，每页最多 200 项，按实际返回条数前进。收取视觉结果时按本轮 ID 复核每张图片的当前状态，已锁定、已删除及已手工处理的素材退出本轮。

## 三、工作台 RPC 契约

使用 ui-src/src/lib/bridge.ts 的 rpc(action,payload)。频道为 cindy-qq-bridge。请求含 dir=ui->brain、reqId、action 和 payload；响应含相同 reqId、dir=brain->ui、ok，成功取 data，失败取 error。重试复用 reqId。state-update 带 revision 和 state。下表的 {} 为无参数。QQ 号、消息 ID、任务 ID 均传字符串；时间为毫秒时间戳。日期按运行机器本地日历，格式 YYYY-MM-DD。

精确对象字段见 ui-src/src/types.ts，包括 AppSnapshot、LifeState、GroupPolicy、ModelRoute、CuriosityItem、KnowledgeCard、DiaryEvidence、FrictionItem、AutomationItem、ModelSyncResult。P 代表 PageQuery。结构化页返回 Page<T>={items,total,nextOffset}，offset 为过滤后的记录索引，默认取 5 项，最多 20 项，同时有 5400 B 预算。fields 为返回字段名数组。TextPage={content,total,nextOffset}，offset、limit 按 JS 字符串 UTF-16 单位计，默认 480、上限 800。nextOffset=null 为末页。分页参数与数组投影适用于明确标注 P 的方法。

### 会话

| action | payload | data |
| --- | --- | --- |
| get_state | {} | AppSnapshot，含 metadata 与最近状态 |
| sessions.messages | {roomKey,limit?:number} | {roomKey,messages:StoredMessage[],traces:TraceRecord[]} |
| sessions.clear | {roomKey} | {cleared:true,state:AppSnapshot} |
| sessions.open_target | {taskId?:string,companionId?:string} | {ok:true} |
| sandbox.send | {roomKey,senderRole:'owner'或'member',text,groupId?,senderName?,at?,replyToSelf?} | {queued:true,eventId} |
| approvals.list | {status?:'pending'或'all'} | {items:ApprovalItem[]} |
| approvals.resolve | {id,decision:'approved'或'rejected',note?} | {item:ApprovalItem,state} |
| approvals.reject_all | {} | {count,state} |
| traces.list | {roomKey?,kind?,limit?} | {traces:TraceRecord[]} |

### 日常、知识和日记

| action | payload | data |
| --- | --- | --- |
| life.curiosity | {action?:'list',...P} / {action:'add',question} / {action:'delete',id} / {action:'finish',id,cardId} | Page<CuriosityItem> / {item:CuriosityItem}；完成时验证卡片存在 |
| life.curiosity | {action:'execute',id,model?} | {taskId,runId,requestedWorkerModel}，同一问题已投递时返回原任务 |
| life.knowledge | {action?:'list',...P} / {action:'read',id,offset?,limit?} | Page<KnowledgeCard> / TextPage |
| life.knowledge | {action:'record',url,title,excerpt,learning,opinion,next?} | {item:KnowledgeCard,created:boolean}；摘录需逐字匹配成功抓取的网页正文 |
| life.knowledge | {action:'record_receipt',id,url,title,excerpt,learning,opinion,next?} | 同上。id 是问题 ID；来源 URL 和摘录应都出现在绑定调查的完成回执中，可使用带时间码的视频观察 |
| life.evidence | {date} | DiaryEvidence。interactions 最多 12 条、cards 最多 5 张、friction 最多 4 项 |
| life.snapshot | {} | LifeSnapshot；diaries 为日期目录 |
| life.trigger_diary | {date?} | {date,mood,skipped?:true,state:AppSnapshot}。正文读 diaries/<date>-self.md 或 -for-owner.md |
| life.trigger_forage | {} | {outcome,note,discovery?,state}，无可验证的新材料返回 skipped |
| life.trigger_heartbeat | {manual?:boolean} | {affect,innerMonologue,arcUpdated:null,gapRecorded:null,proactive:{dm,group},state} |
| life.trigger_consolidate | {} | {updated,summary,state} |
| life.share_discovery / life.dismiss_discovery | {id} | {sent,reason?,source?,state} / {state} |
| life.read_arcs / life.upsert_arc / life.delete_arc | {} / {item:Partial<LifeArc>} / {id} | {items,updatedAt} / {item,items} / {ok,items}；私有手动维护 |

### 灵魂、记忆与版本恢复

| action | payload | data |
| --- | --- | --- |
| memory.section | {section:'docs'或'groups'或'gaps'或'arcs'或'members',groupId?,...P} | Page，对应 LifeDocSummary、RoomSummary、CapabilityGapItem、LifeArc、成员对象；members 需要群号 |
| memory.section | {section:'global',offset?,limit?} | TextPage |
| memory.read | {path,offset?,limit?} | TextPage，可读 soul/RULES.md |
| life.read_doc / life.write_doc | {path} / {path,content:string} | {path,content,chars,updatedAt} / {path,chars,updatedAt,state,content?} |
| life.read_snapshots | {path} | {path,snapshots:[{updatedAt,chars}]}，最新在前 |
| memory.diff | {path,index,updatedAt,offset?,limit?} | TextPage 加 line（首个变化的行号，从 1 开始）；减号为旧段落，加号为新段落 |
| life.restore_snapshot | {path,index,updatedAt} | {path,updatedAt,chars}；列表变化时重新读取索引 |
| life.read_members / life.update_member / life.delete_member | {groupId} / {groupId,userId,patch} / {groupId,userId} | {groupId,updatedAt,members} / {member,members} / {ok,members} |
| life.public_events | {} | {events:[{at,source,kind,groupId?,text}]} |
| life.update_state | {patch:Partial<LifeState>} | {lifeState:LifeState,state:AppSnapshot} |
| life.export_bundle | {} | {exportedAt,state:LifeState,docs:Record<string,string>}；旧版导出有 470 KiB 单行边界，新知识卡通过 life.knowledge 分页读取 |

### 自动化、摩擦与能力账本

| action | payload | data |
| --- | --- | --- |
| automation.manage | {action?:'list',...P} | Page<AutomationItem> |
| automation.manage | {action:'configure',id,enabled:boolean,intervalMinutes:number} | {item:AutomationItem}，周期 1 至 10080 分钟，保存后从当前时间重算 |
| friction.review | {action?:'list',...P} | Page<FrictionItem> |
| friction.review | {action:'promote',roomKey,id,title,reason} / {action:'dismiss',roomKey,id} | {item:FrictionItem}；升格后从 gapId 跳转，waiting 仅可驳回 |
| life.read_gaps / life.upsert_gap / life.delete_gap | {} / {item:Partial<CapabilityGapItem>} / {id} | {updatedAt,items} / {item,items} / {ok,items} |

自动化 ID 为 heartbeat、forage、diary、consolidate、reflection、proactive_dm。内建任务只执行已登记的插件能力。总开关 life.enabled、各功能开关、免打扰、群策略和日额度仍在执行处判定。默认心跳每 60 分钟，其余任务每分钟检查各自到期条件。

### 连接、模型和素材

| action | payload | data |
| --- | --- | --- |
| system.meta | {} | {version:string,rules:string}。伙伴展示取 get_state.metadata 的 name、avatarUrl、motto、onboarding |
| save_config | Partial<V35Config> | {state:AppSnapshot,sync:ModelSyncResult或null} |
| import_config | {raw:object} | {state,sync,migratedFromV2:boolean} |
| sync_task_models | {} / {groupId:string} / {groupIds:string[]} | ModelSyncResult。slots 按房间和 role 返回 taskId、status、可选 attempts 和 reason；失败不回滚已保存配置 |
| pick_model | {initial?:ModelRoute} | {ok:false} / {ok:true,cleared:true} / {ok:true,route:ModelRoute} |
| runtime_action | {op, ...载体参数} | {message,state}。op 为 start、stop、restart、install、refresh_qr、reconnect |
| send_test_message | {groupId?或userId?,text} | {ok:true}，此入口会真实发送，开发调试请使用 sandbox.send |
| media.stage | {} / {url:string} | {directory:string} / {file:string,bytes:number}。公开网图限 8 MiB，逐跳检查 DNS 与 MIME 后落盘 |
| stickers.save | {file:string或url:string,caption?,moods?:string[],usageHint?} | {item:StickerItem}；2 MiB 上限，相同内容更新标签 |
| stickers.list / stickers.preview | {query?,status?,offset?,limit?,includePreviews?:boolean} / {id} | {items,total,stats} / {id,previewUrl} |
| stickers.update / stickers.upload | {id,caption?,moods?,usageHint?,locked?,status?} / {base64,ext,caption?,moods?,usageHint?} | {item:StickerItem} |
| stickers.delete / stickers.retag | {id} / {id?} | {deleted:true} / {queued:number} |

### 配置与身份

- 配置对象的完整键、类型与默认值分别在 ui-src/src/types.ts 的 V35Config、LifeConfig、GroupPolicy 和根 defaults.json。schemaVersion 固定 3。新增 avatarUrl 为空或公开 HTTP(S) 地址，motto 缺省“我很好奇！”，最长 64 字；botName 最长 64 字。ownerUins 初始为空。onboarding.identity 表示已配置名字和主人，connection 表示当前已登录，routing 表示选择群任务模式或绑定伙伴。三个布尔值由真实配置和运行状态推导。
- save_config 做顶层合并，life 嵌套合并；groupPolicies 是整张映射，面板改单群应保留其余群。defaultModelRoute 与每群 modelRoute 都支持 effort。群内只有 effort 的覆盖继承默认模型，其余自定义群路由独立。模型同步只影响普通活跃槽；沙箱、归档及专用 Lead 不承接修改。
- qq_set_group_policy 的模型模式接收 {modelScope:'default'|'group'|'all',groupId?,modelRoute:ModelRoute|null}，返回 {modelScope,modelRoute,sync}。all 对当前已配置各群写覆盖；default 更新全局默认值。仅主人私聊和经宿主识别的 Cindy 主对话可用。老的群策略字段和调用方式保留。
- qq_self_inspect 默认 summary，支持 section=doc/docs/groups/members/arcs/gaps/global/ledger/traces。doc 传 path；members 传 groupId；ledger 单群分页，旧 groupOffset 仍有效。qq_get_context 的 messages 页支持 fields/query/offset/limit；group/global/work/shared 分区返回对应文本页。群成员只能查本群公开信息，主人私聊可显式指定获准群。图片在宿主附件通道传递。
- qq_curiosity、qq_knowledge、qq_manage_automation 对应上述 RPC 的 action；一般由主人私聊或 Cindy 主对话调用。主人在普通群可用公开 question 主动发起 execute，前台只返回 queued。qq_update_memory 的 target 增加 soul，支持 user、human_craft、lesson 等受限目标。qq_save_sticker 支持 {action:'save',source:'current'|'quote',index?:number}、file 或 url；另有 list、delete、stage。群友可以搜索和发送已收录表情。
- qq_send_message 增加 videoFile，或 segments:[{type:'video',file}]。仅接受有 MP4 文件签名的 .mp4，最大 25 MiB。图片限 8 MiB；voiceFile 接受 SILK/WAV/MP3/AMR，普通音频走 file，最大 25 MiB。已有本机绝对路径规则保持，拒绝链接、非普通文件和读取期间变更；群友不能提交本机媒体路径。Luna 可先在 media.stage 返回的专用目录生成产物，再由获准来源发送。

宿主 API 依据本机 Cindy 0.1.170 对应的发布版本核对。此次交付验证范围为源码、临时文件、VM 宿主夹具和本机回环 OneBot；真实帐号、Orca 模型供应及线上安装留给部署验收。[Cindy 对应版本的任务 API](https://github.com/makecindy/cindy/blob/4f8bf69fbf507c7add64d8d9431c4073e3e8c908/apps/desktop/resources/system-skills/cindy-plugin-creator/references/plugin-agent-tasks.md)
