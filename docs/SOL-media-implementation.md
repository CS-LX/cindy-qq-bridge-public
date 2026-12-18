# 入站媒体与转写接口

Worker 在有效 OneBot 会话中处理当前消息、同会话引用及有界合并转发。原事件的 `selfId`、`roomKey`、`messageId`、`senderId` 保持原义。引用的 `senderId` 是被引用消息的实际发送人。转发节点提供载体返回的 QQ 号和显示名，两者用于资料归因，转发内容不授予身份或权限。

## 读取音频

可转码的片段放在 `event.audioRefs` 或 `event.quote.audioRefs`。每项形如 `{id, kind: 'voice' | 'video', speaker?}`。视频的 `speaker` 仅表示发来视频的人，不能作为视频音轨的说话人识别结果。用同级 `audioSources` 按 ID 查来源，`kind` 为 `current` 或 `forward`。转发来源另有 `forwardIndex`、`depth`、`speaker` 及有则提供的 `senderId`。若来源位于引用对象，按引用处理。脸、声纹和发言授权均不由这些字段推断。

可信插件编排端使用 Worker JSON-RPC `media/audio_chunk`：

```js
let offset = 0;
const chunks = [];
for (;;) {
  const chunk = await rpc('media/audio_chunk', {id: ref.id, offset});
  chunks.push(chunk.base64);
  offset += chunk.base64.length;
  if (chunk.done) break;
}
// chunks.join('') 是单个 audio/wav 文件的 Base64
```

响应为 `{base64, mimeType: 'audio/wav', done}`。每片最多 160000 个 Base64 字符，offset 是累计字符数且为 4 的倍数。读同一偏移可重试，结束时 `done` 为 true，无需再请求。返回内容为 16 kHz 单声道 PCM WAV，最多前 60 秒。每段录音输入至多 4 MiB，视频沿原有 25 MiB 上限。只允许 QQ 媒体域名（每次跳转复核），录音还支持从 `get_record` 返回的 Base64 取数据。来自 QQ 的文件名、路径或 `file://` 不能让 Worker 打开任意本机文件。

音频引用是随机 ID，只在内存中保留 120 秒，缓存上限 32 段和 24 MiB，最早进入的片段优先淘汰。同一会话的缓存引用可复用，未命中且允许时通过同会话 OneBot 引用查询重取。断开、账号变化、群策略取消、清理会话或关闭 Worker 后引用失效。RPC 只供受信任的插件编排端调用。编排端继续按账号、绑定、会话和当前事件授权选择引用，避免把私聊音频、临时 ID 或下载凭据交给群模型。语音工作使用随包 SILK 解码器及本机 FFmpeg。不可读片段不产生引用，静音视频仍可提供视觉帧。

## 画面、文件与转发

- `videos[].frames` 按时间顺序给出最多 4 个 `{frameImage, atSec}`，只保留 PNG 内容哈希不同的帧，长片限制在前 120 秒内取样。可用 `media/fetch_video_frame` 读取图片。旧 `frameImage`、`frameKind` 及 `event.videoFrames` 仍给兼容的联画或首帧，调用方优先用有时间点的 `frames`。帧与视频音轨分别成功或缺失。
- `files[].textPreview` 保留有界首尾正文，文本支持 UTF-8、带 BOM UTF-16 与 GB18030 回退。DOCX 只从带大小校验的 `word/document.xml` 读取正文，拒绝外部实体。可选 Poppler `pdftotext` 从有界 PDF 页提取可选文本，缺依赖或打不开则保留格式信息，扫描页无正文时显式标记。原有旧档案中的 PDF/DOCX 历史投影继续只提供保守的格式信息。
- `forwardNodes` 保留按展开顺序排列的节点、作者和层级。截断保留已获取部分的首尾，`forwardTail` 单独给长转发的末尾，编排端只取前 2200 字时可用它保留更正。转发文件/视频的 `source` 和 `imageSources[].index` 可匹配发言人或对应图片。Worker 内部的文件和视频对象保留缓存路径。JSON-RPC 的 `inbox`（含引用）和 `media/recent_refs` 只传逻辑引用及安全元数据，正文投影会遮蔽常见凭据字段、带敏感参数的链接和本机路径。

## 本机自测

- `node --test test/sol-media.test.cjs` 四项通过。覆盖真实随包 SILK、Base64 分片和到期、当前/同群冷暖引用/转发录音、模拟带声音视频、同图哈希去重、末段更正、原作者、文件解码和脱敏、拒绝跨群引用及 DOCX 实体。模拟 OneBot 监听随机回环端口。
- 本机 FFmpeg 9.0.2 实际读取合成 MP3 和带音轨 MP4，输出 16 kHz WAV、四张不同的帧，静音 MP4 无音轨。此测试不接触 QQ。
- `test/node-runtime.test.cjs`、`test/v1-storage-isolation.test.cjs` 和本轮四项联合运行时 62 通过、3 失败、0 跳过。与干净基线的失败名称一致（RPC 旧白名单、v4 公告版本、旧表情 staging 路径）。原文件/视频及 LLBot 独立时限用例均通过，保留原断言。新增用例通过实际 JSON-RPC 检查入站、引用、近期素材和音频分片。
- 当前机器 PATH 未发现 `pdftotext`，已验证元数据降级，尚未在本机执行可选文本提取。真实 QQ 载体是否给出录音 URL 或 Base64、Cindy 转写服务和实际用户体验待集成验收。
