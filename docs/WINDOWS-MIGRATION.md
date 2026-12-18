# 小汐 QQ 桥接迁到 Windows

1. 解压迁移 ZIP。退出 Windows 上已有的 Cindy QQ 桥接实例。把解压目录里的 `qq-bot` 复制到用户主目录，最终路径为 `%USERPROFILE%\qq-bot`。如果目标已有同名数据，先备份现有目录，再复制需要的文件。配置和数据包含私聊、群号和私人记忆，请通过自己的设备或受信任的文件传输渠道交接。
2. 解压 `LuckyLillia-Desktop-win-x64.zip` 到任意 Windows 目录，运行 `LuckyLillia.exe`。在 LLBot 的插件市场启用 NTQQ 和 OneBot v11，在本机完成 QQ 登录。用同一个机器人 QQ 账号登录可继续匹配已有群聊记忆。OneBot 设为正向 WebSocket，监听 `127.0.0.1:3001`，设置新 Token 并将相同值保存到 `%USERPROFILE%\qq-bot\onebot-token`。该文件使用 UTF-8 无 BOM，文件名无 `.txt` 后缀。
3. 在 Windows 的 Cindy 0.1.165 或更新版本导入 `.cindy`。打开左侧「QQ 小汐桥」，进入「动态、判决审计与备份」，在「从迁移包载入配置草稿」选择 `config-windows.json`。核对主人 QQ 号、群白名单、同机伙伴和三段模型路由，再保存配置。切到「总览与通道」，点「重连 OneBot」，确认 WS 已连接、QQ 已登录。
4. Windows 的「项目与任务编排中心」应能选择本机已配置的伙伴。直连伙伴沿用伙伴自己的模型。三段网关路由存于配置，若 Windows 未启用反重力 ACP 或没有相应 BYOK 连接，请在 Windows 上选择对应可用路由。可先在主人私聊发一张图和一个动画表情，确认伙伴看到两个附件，再到放行群用 @ 验证一次。

迁移 ZIP 中的 `qq-bot/data` 是可直接使用的磁盘数据。`config-source.redacted.json` 记录导出时的生效配置。`qq-bridge-backup-*.json` 是脱敏备份，供查阅人格、双层记忆和编排绑定。`source/` 是该包对应的 Git 提交源码。

## Windows 兼容范围

- `node/` 通过用户主目录和平台路径分隔符定位数据。手动表情目录留空时使用 `%USERPROFILE%\qq-bot\stickers`。
- Windows 由 LLBot 自己负责启动、重启和 QQ 登录。Cindy 中的载体控制用于重连 WS。原 Linux `systemd`、二维码脚本和 Linux 载体目录仅用于原主机。
- QQ 文本、图片、表情包、伙伴直连和两层记忆走 OneBot 或平台通用路径。语音、SILK 转码和文件发件箱仍依赖 Linux 的 LLBot Node、FFmpeg 和 `/proc/self/fd`，Windows 暂未接入这三项。
- 使用迁移配置里的 `LLBot` 载体选项，以保持依赖载体和机器人 QQ 账号的记忆索引。原设备的 QQ 登录态和历史待回传任务不参与迁移。
- 伙伴模式下，主人来信、群友 @ 和已启用群的插嘴进入主伙伴。群友来信附公开背景与权限提示，Cindy 仍沿用主伙伴的工具权限和会话历史。需要实际操作时，由伙伴输出审批请求，插件私聊主人。主人可回复「放行 编号」「拒绝 编号」或「全都拒绝」。

LLBot Windows 桌面版来自官方 v9.0.12 发布，NTQQ 与 OneBot v11 可在启动后的插件市场安装。 [发布页](https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/tag/v9.0.12)
