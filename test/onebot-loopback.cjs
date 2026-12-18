'use strict';

const { readFileSync } = require('node:fs');

async function probe() {
  const url = new URL(process.argv[2] ?? 'ws://127.0.0.1:3001');
  if (url.protocol !== 'ws:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
    throw Error('请使用本机回环 WebSocket 地址。');
  }
  const tokenFile = process.env.QQ_BRIDGE_PROBE_TOKEN_FILE;
  const token = tokenFile ? readFileSync(tokenFile, 'utf8').trim() : '';
  const actions = ['get_version_info', 'get_status', 'get_login_info'];
  const socket = new WebSocket(url, token ? { headers: { Authorization: 'Bearer ' + token } } : {});
  const replies = new Map();
  let timeout;
  try {
    await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(Error('OneBot 回环请求超时。')), 7000);
      socket.addEventListener('error', () => reject(Error('OneBot 回环握手失败。')), { once: true });
      socket.addEventListener('close', () => reject(Error('OneBot 在完成只读查询前断开。')), { once: true });
      socket.addEventListener('open', () => {
        for (const action of actions) socket.send(JSON.stringify({ action, params: {}, echo: action }));
      }, { once: true });
      socket.addEventListener('message', event => {
        let reply;
        try { reply = JSON.parse(event.data); } catch { return; }
        if (!actions.includes(reply?.echo) || replies.has(reply.echo)) return;
        if (reply.retcode !== 0 || !reply.data) {
          reject(Error(reply.echo + ' 未返回成功回执。'));
          return;
        }
        replies.set(reply.echo, reply.data);
        if (replies.size === actions.length) resolve();
      });
    });
    const version = replies.get('get_version_info');
    const summary = {
      actions,
      oneBotV11: /^(?:v)?11$/iu.test(version.protocol_version),
      online: replies.get('get_status').online === true,
      identityPresent: /^\d+$/u.test(String(replies.get('get_login_info').user_id)),
    };
    console.log(JSON.stringify(summary));
    if (!summary.oneBotV11 || !summary.online || !summary.identityPresent) process.exitCode = 1;
  } finally {
    clearTimeout(timeout);
    socket.close();
  }
}

probe().catch(error => {
  // Do not include filesystem paths, URL contents, credentials, or account IDs in probe output.
  console.error(error.code ? '无法读取 OneBot 凭据文件。' : error instanceof TypeError ? 'OneBot 回环地址无效。' : error.message);
  process.exitCode = 1;
});
