# Cindy QQ Bridge · QQ 伙伴通道

QQ Bridge 是 Cindy 桌面插件。它通过 OneBot v11 将 QQ 群聊和主人私聊接入 Cindy 伙伴，并在主视图管理群回复规则、会话资料、表情、工单和送达回执。当前开发版为 `1.0.16-dev`，随包界面为简体中文。

### 1.0.16-dev 变更

- 群搜索和画图提议登记真实送达回执，支持原人、原群和同话题的自然确认。工单和工具状态分别跟踪。
- 群聊与主人私聊的媒体、称呼、历史回看和生活记录使用有界语义判断。[二十项入口、示例和边界](docs/semantic-intent.md)

### 1.0.15-dev 变更

- 大账本分块传给本机工作进程，核对完整性和版本后一次写入，保留历史、防重记录和送达回执。
- 判定轨迹分别显示账本保存、预留防重、正式提交和生成，可查看脱敏错误。[本地排障](docs/LOCAL-DIAGNOSTICS.md)

### 1.0.14-dev 变更

- 已配对的伙伴主会话在担任 Orca Lead 时仍可查已授权群历史，配对和群范围继续逐次核验。
- 群回复从本次运行的受理时间查找确切输出，短暂空读或超时时可有限补读原回复。 [版本公告数据](releases.json)

### 1.0.13-dev 变更

- 新增插件内版本公告、相邻版本变更对照、未读提醒和历史回看。首次打开新版时显示，之后可从工具栏或快捷设置重开。 [版本公告数据](releases.json)

### 1.0.12-dev 变更

- 图片工单可随公开结论交接最多四张 PNG 或 JPEG。工作台按顺序预览、放大和验收。通过后引用原 QQ 请求，逐项记录回执；结果未知不重发。[图片交接和验收](docs/TICKET-IMAGES.md)

### 1.0.11-dev 变更

- 能力页分开显示已支持、需配置、不可用及当前范围的真实回执，主人私聊发送和双向回传分别取证。
- 沿用已选决策模型对当前原消息合并判断，建议经代码检查后再用于接话、表达、称呼、表情、记忆、经历、牵挂及工具意图。判定轨迹可按用途查看。
- 配对主人可通过 `qq_group_history` 查询获准群的本机原话、前后文和反馈。群聊详情提供对应消息卡。仅返回有可靠来源的有限缓存。[群历史与决策说明](docs/GROUP-HISTORY-AND-DECISIONS.md)

### 1.0.10-dev 变更

- 判定轨迹按轮显示接收、排队、判断、生成、正文取回、补读和 QQ 回执，提供故障筛选与最近发生的定位。
- 路由诊断分开显示会话聊天与插话判断的请求及实际回执。缺字段标为未验证，宿主自选判断模型时保留该限制。
- 已完成运行缺正文时，只在原请求仍有效的短时间内补读同一输出。未知送达、重启中断的补读和已过期轮次不会自动重放。[排障说明](docs/LOCAL-DIAGNOSTICS.md)

### 1.0.9-dev 变更

- 生活页按群和实际发送者整理有来源的熟人印象，显示近期互动与已确认双向交流。忘记后旧材料不会重新生成印象。生活经历保留原范围，已验收工单单列。
- 能力页可只读检查 OneBot。唯一已核实的主人私聊可手动确认发送一次验证消息。QQ 接受发送与业务双向回执分别显示，未知结果不重发。
- 主人本人在群内明确提出的绘图或公开搜索可按原文交接。群成员默认审核，可由主人在设置里按群、QQ 号、能力和期限授权或收回。批准交接仍需遵守宿主权限与验收。绘图产物和执行回执取决于宿主提供的创作接口。
- 牵挂遵守主人私聊意愿、免打扰和退避。称呼可省略，群内昵称按本人请求保存或撤销，昵称不授予权限。

## 功能范围

- 按群选择忽略、仅 @ 回复或按语境回复。主人私聊需要在 Cindy 配对，并在插件中配置主人 QQ 号。
- 表情、长文合并转发、消息反应和工单交付受原会话与发送策略约束。截图、录音和其他媒体处理取决于载体、编解码器和 Cindy 模型权限。
- 群反馈先经主人审批。获准事项可以交给伙伴或宿主任务，公开结论经核验后回到来源会话。工单公开搜索只允许获准原文中的公开关键词，需要宿主授权及上游回执。
- 「已支持的能力」列出当前运行状态、判定依据和本机回归覆盖。QQ 客户端实见、外部模型或服务、跨设备路由，以及任务选用的原生钩子需要各自的真实验收。Orca、自动网页探索、创作、深度媒体工单、外部调度及插件自我部署受宿主接口限制。[验收范围](docs/CAPABILITY-VERIFICATION.md)

## 安装和配置

1. 准备支持原生伙伴 IM 通道的 Cindy 桌面端。最低版本见 [插件清单](ghost.json)。安装 LLBot 并启用 NTQQ 和 OneBot v11，在安装 LLBot 的电脑上登录 QQ。当前实机验收使用 Windows 和 LLBot。
2. 在 LLBot 设置正向 WebSocket，建议监听 `127.0.0.1:3001` 并配置 OneBot Token。启用 Cindy 的插件开发环境后，可用 Forge 从构建完成的源码目录打包。在 Cindy 插件管理中导入可信的 `.cindy` 文件。[LLBot 项目](https://github.com/LuckyLilliaDev/LuckyLilliaBot)
3. 打开 Cindy 侧栏的「QQ 伙伴通道」，在「设置」中配置载体、WebSocket 地址和 Token，并选择本机 Cindy 伙伴。使用私聊前填入主人 QQ 号并完成配对。按需逐群启用回复，初次测试使用有授权的账号与群。
4. 点击「连接」，在主视图确认 OneBot 已连接、QQ 已登录、伙伴绑定有效。选择「已支持的能力」查看当前就绪情况。

Token 和实际数据存于本机。配置导出、日志、群号、私聊、群记忆和媒体缓存只在受信任的设备间交接。运行目录应放在仓库之外。

## 架构

| 目录 | 职责 |
| --- | --- |
| [ghost.json](ghost.json) | Cindy 插件入口、权限和工具声明 |
| [main.js](main.js) 与 [lib/](lib/) | Cindy 绑定与原生 IM 路由、工单授权、会话隔离与 QQ 送达编排 |
| [node/](node/) | 常驻 JSON-RPC worker，管理 OneBot WebSocket、本地存储、消息/媒体处理 |
| [ui-src/](ui-src/) 与 [ui/](ui/) | React/TypeScript 主视图与设置页，以及随插件打包的构建产物 |
| [test/](test/) 与 [eval-kit/](eval-kit/) | OneBot 回环夹具、宿主协议夹具、权限与隔离回归、评估工具 |

## 构建和测试

开发使用 Node.js 24、pnpm，并将 FFmpeg 和 FFprobe 加入 PATH。浏览器回归使用 Chrome，非默认安装位置可通过 `CHROME_PATH` 指定。

```sh
git clone https://github.com/Rinorsi-xd/cindy-qq-bridge-public.git
cd cindy-qq-bridge-public
pnpm --dir ui-src install --frozen-lockfile
pnpm --dir ui-src run build
node --test "test/*.test.cjs" "eval-kit/*.test.cjs"
node ui-src/test/dropdown-browser.cjs
```

常规回归使用临时目录和隔离的宿主/OneBot 夹具。已启动 OneBot 时，还可以用下列脚本检查真实本机连接及登录。启用 Token 的载体使用 `QQ_BRIDGE_PROBE_TOKEN_FILE` 指向本机凭据文件。探针只调用 `get_version_info`、`get_status`、`get_login_info`，输出仅包含检查项和布尔状态。

```sh
node test/onebot-loopback.cjs ws://127.0.0.1:3001
```

## 许可证

项目源码采用 [MIT License](LICENSE)。随包 SILK WASM 保留[上游许可与版权声明](node/vendor/silk-wasm.LICENSE.txt)。Cindy、LLBot 和安装时另行提供的模型或服务遵循各自条款。
