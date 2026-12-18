const disk = require('node:fs');
const fs = require('node:fs/promises');
const {AsyncLocalStorage} = require('node:async_hooks');
const {channel} = require('node:diagnostics_channel');
const path = require('node:path');
const {execFile, spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {promisify} = require('node:util');
const {atomicWrite, clip, invalid, qqId} = require('./session-buffer.cjs');

const run = promisify(execFile);
const urls = {llbot: 'ws://127.0.0.1:3001', lagrange: 'ws://127.0.0.1:3002', external: 'ws://127.0.0.1:3001'};
const units = {llbot: 'qq-llbot.service', lagrange: 'qq-lagrange.service'};
const OPEN = 1;
const TOKEN_FILE = 'onebot-token';
const LOGIN_REQUIRED = 'OneBot 已连接，请在 LLBot 中登录 QQ';
const TOKEN_REJECTED = 'OneBot Token 校验失败（未授权），请在设置中核对 Token';
const LATE_ACK_WINDOW_MS = 90_000;
const transportError = (code, message) => Object.assign(new Error(message), {rpcData: {code}});
const authCode = value => [401, 403, 1401, 1403].includes(Number(value));
const authText = /unauthori[sz]ed|forbidden|auth(?:entication|orization)\s*(?:failed|required|denied)|(?:access[-_ ]?)?token.{0,24}(?:invalid|wrong|missing|required|mismatch|fail|denied|expired|错误|失效|拒绝|未通过|缺失)|(?:invalid|wrong|missing|bad|incorrect)\s+(?:access[-_ ]?)?token|未授权|无权限|鉴权.{0,12}(?:失败|拒绝)|令牌.{0,12}(?:错误|失效|拒绝)/iu;
const handshakeAttempt = new AsyncLocalStorage();
// Node's WebSocket error event drops the non-101 status. Read the handshake status in its request context.
channel('undici:request:headers').subscribe(({response}) => {
  const attempt = handshakeAttempt.getStore();
  if (attempt) attempt.status = response.statusCode;
});

function replyStatus(raw) {
  if ((raw.retcode === 0 && (raw.status === undefined || raw.status === 'ok')) ||
    (raw.retcode === undefined && raw.status === 'ok')) return 'ok';
  if (raw.retcode === 1 && raw.status === 'async') return 'pending';
  if ((Number.isSafeInteger(raw.retcode) && raw.retcode >= 100 && (raw.status === undefined || raw.status === 'failed')) ||
    (raw.retcode === undefined && raw.status === 'failed')) return 'rejected';
  return 'invalid';
}
const hasMessageId = id => Number.isSafeInteger(id) || typeof id === 'string' && /^-?\d{1,20}$/u.test(id);

function tokenFileContents(file) {
  const info = disk.lstatSync(file, {throwIfNoEntry: false});
  if (!info) return;
  if (!info.isFile() || info.size > 64 * 1024) throw invalid('OneBot Token 文件无效。');
  return disk.readFileSync(file, 'utf8');
}

function readToken(dataDir, legacyRoot) {
  const dedicated = tokenFileContents(path.join(dataDir, TOKEN_FILE));
  if (dedicated !== undefined) return {token: dedicated.trim(), source: 'dedicated'};
  if (disk.existsSync(path.join(dataDir, '.onebot-token-cleared'))) return {token: '', source: 'none'};
  const legacy = tokenFileContents(path.join(legacyRoot, TOKEN_FILE));
  return {token: legacy?.trim() ?? '', source: legacy === undefined ? 'none' : 'legacy'};
}

function copyLegacyToken(dataDir, legacyRoot) {
  const file = path.join(dataDir, TOKEN_FILE);
  if (disk.existsSync(file) || disk.existsSync(path.join(dataDir, '.onebot-token-cleared'))) return;
  const contents = tokenFileContents(path.join(legacyRoot, TOKEN_FILE));
  if (!contents?.trim()) return;
  try { atomicWrite(file, contents, {exclusive: true}); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
}

function parseUrl(value, base) {
  try { return new URL(value, base); } catch { return null; }
}

function connectionConfig(carrier, wsUrl) {
  if (!Object.hasOwn(urls, carrier)) throw invalid('OneBot 载体无效。');
  if (wsUrl !== undefined && typeof wsUrl !== 'string') throw invalid('OneBot 地址无效。');
  const url = parseUrl(wsUrl?.trim() || urls[carrier]);
  if (!url || !['ws:', 'wss:'].includes(url.protocol) || url.username || url.password || url.hash || url.href.length > 2048) {
    throw invalid('请输入有效的 OneBot WebSocket 地址。');
  }
  const wsPath = url.pathname === '/' ? '' : url.pathname;
  return {carrier, wsUrl: `${url.origin}${wsPath}${url.search}`};
}

function systemdEnvironment() {
  const runtimeDir = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid()}`;
  return {...process.env, XDG_RUNTIME_DIR: runtimeDir,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS || `unix:path=${runtimeDir}/bus`};
}

function findWindowsLlbotExe(dataDir, legacyRoot) {
  if (process.platform !== 'win32') return null;
  const candidates = [
    process.env.QQ_BRIDGE_LLBOT_EXE,
    path.join(dataDir, 'llbot-win', 'LuckyLillia.exe'),
    path.join(legacyRoot, 'llbot-win', 'LuckyLillia.exe'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const info = disk.lstatSync(candidate);
      if (info.isFile()) return candidate;
    } catch { /* ignore missing candidate */ }
  }
  return null;
}

function windowsTasklistPath() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const full = path.join(sysRoot, 'System32', 'tasklist.exe');
  try {
    if (disk.lstatSync(full).isFile()) return full;
  } catch { /* fallback to PATH */ }
  return 'tasklist';
}

class OneBotClient {
  constructor(root, {dataDir = root, onState, onMessage, onGroups}) {
    this.root = root;
    this.dataDir = dataDir;
    try { copyLegacyToken(dataDir, root); }
    catch { /* The connection and token status still report an unreadable file on demand. */ }
    this.onState = onState;
    this.onMessage = onMessage;
    this.onGroups = onGroups;
    this.runtime = {...connectionConfig('llbot'), managed: process.platform === 'linux', platform: process.platform,
      llbotDetected: !!findWindowsLlbotExe(dataDir, root) || process.platform === 'linux',
      running: false, connected: false, loggedIn: false, selfId: null, nickname: null, receivedCount: 0, sentCount: 0,
      lastError: '', statusMessage: '等待 OneBot 配置。', dataDir, tokenConfigured: false};
    this.pending = new Map();
    this.lateAcks = new Map();
    this.generation = 0;
    this.enabled = false;
    this.backoff = 1000;
    this.qrError = '';
    this.launchingLlbot = null;
    this.lastLlbotLaunchAt = 0;
    this.timer = setInterval(() => this.tick(), 4000);
    this.timer.unref();
  }

  update(patch) {
    if (Object.entries(patch).every(([key, value]) => this.runtime[key] === value)) return;
    Object.assign(this.runtime, patch);
    this.onState();
  }

  tokenStatus() {
    const {token, source} = readToken(this.dataDir, this.root);
    return {configured: !!token, source: token ? source : 'none', length: token.length, dataDir: this.dataDir};
  }

  setToken(token) {
    if (typeof token !== 'string') throw invalid('OneBot Token 必须为文本。');
    token = token.trim();
    if (token.length > 4096 || /[^\x20-\x7e]/u.test(token)) throw invalid('OneBot Token 包含无效字符。');
    const file = path.join(this.dataDir, TOKEN_FILE);
    const cleared = path.join(this.dataDir, '.onebot-token-cleared');
    if (token) {
      atomicWrite(file, token + '\n');
      disk.rmSync(cleared, {force: true});
    } else {
      atomicWrite(cleared, '');
      disk.rmSync(file, {force: true});
    }
    const result = this.tokenStatus();
    this.update({tokenConfigured: result.configured});
    let reconnecting = false;
    if (this.enabled) {
      reconnecting = true;
      this.drop();
      this.backoff = 1000;
      this.update({statusMessage: '正在连接 OneBot。', lastError: ''});
      void this.connect();
    }
    return {...result, reconnecting};
  }

  endpointUnavailable() {
    const {origin, pathname} = new URL(this.runtime.wsUrl);
    const location = origin + (pathname === '/' ? '' : pathname);
    return '未检测到本地 OneBot 服务（' + location + '），请先启动 LLBot';
  }

  failConnection(message) {
    this.drop();
    this.update({lastError: message, statusMessage: message});
    this.scheduleReconnect();
  }

  isCurrent(socket) { return socket === this.socket && !!socket; }
  isOpen(socket) { return this.isCurrent(socket) && socket.readyState === OPEN; }

  setEndpoint(endpoint) {
    const {carrier, wsUrl} = endpoint;
    if (this.runtime.carrier === carrier && this.runtime.wsUrl === wsUrl) return false;
    this.drop();
    this.qrError = '';
    this.update({carrier, wsUrl, managed: process.platform === 'linux' && carrier !== 'external',
      running: false, lastError: '', statusMessage: '等待 OneBot 连接。'});
    this.onGroups([], true);
    return true;
  }

  configure(endpoint) {
    const changed = this.setEndpoint(endpoint);
    if (changed || !this.configured) {
      this.configured = true;
      this.enabled = true;
      this.backoff = 1000;
      void this.connect();
    }
  }

  drop() {
    this.generation++;
    const previous = this.socket;
    this.socket = undefined;
    clearTimeout(this.retry);
    this.retry = undefined;
    clearTimeout(this.handshake);
    try { previous?.close(); } catch { /* The socket may already be closing. */ }
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(transportError('ONEBOT_DISCONNECTED','OneBot 连接已断开，发送结果可能未知。'));
    }
    this.pending.clear();
    this.lateAcks.clear();
    this.update({connected: false, loggedIn: false, selfId: null, nickname: null,
      ...(!this.runtime.managed ? {running: false} : {})});
  }

  scheduleReconnect() {
    if (!this.enabled || this.retry) return;
    this.retry = setTimeout(() => { this.retry = undefined; void this.connect(); }, this.backoff);
    this.retry.unref();
    this.backoff = Math.min(30_000, 2 * this.backoff);
  }

  async connect() {
    if (!this.enabled || this.socket || this.opening === this.generation) return;
    const generation = this.generation;
    this.opening = generation;
    try {
      const {token} = readToken(this.dataDir, this.root);
      this.update({tokenConfigured: !!token});
      const attempt = {};
      const socket = handshakeAttempt.run(attempt, () =>
        new WebSocket(this.runtime.wsUrl, {headers: token ? {Authorization: 'Bearer ' + token} : {}}));
      this.socket = socket;
      this.handshake = setTimeout(() => {
        if (!this.isCurrent(socket) || socket.readyState === OPEN) return;
        this.failConnection(this.endpointUnavailable());
      }, 8000);
      this.handshake.unref();
      socket.addEventListener('open', () => {
        if (!this.isCurrent(socket)) return;
        clearTimeout(this.handshake);
        this.lastFrameAt = Date.now();
        this.lastStatusAt = this.lastGroupsAt = 0;
        this.update({running: true, connected: true, lastError: '', statusMessage: LOGIN_REQUIRED});
        void this.refreshStatus(socket);
      });
      socket.addEventListener('error', () => {
        if (!this.isCurrent(socket)) return;
        const message = authCode(attempt.status) ? TOKEN_REJECTED : this.endpointUnavailable();
        this.update({lastError: message, statusMessage: message});
      });
      socket.addEventListener('close', ({reason}) => {
        if (!this.isCurrent(socket)) return;
        this.failConnection(authCode(attempt.status) || authText.test(reason) ? TOKEN_REJECTED :
          this.runtime.lastError || (this.runtime.connected ? 'OneBot 连接已断开，等待重连。' : this.endpointUnavailable()));
      });
      socket.addEventListener('message', ({data}) => {
        if (this.isCurrent(socket)) void this.receive(socket, data, token);
      });
    } catch {
      if (generation === this.generation) {
        const message = '无法读取 OneBot Token 或打开连接，请检查设置。';
        this.update({lastError: message, statusMessage: message});
        this.scheduleReconnect();
      }
    } finally {
      if (this.opening === generation) this.opening = undefined;
    }
  }

  async receive(socket, payload, token) {
    try {
      const raw = JSON.parse(typeof payload === 'string' ? payload : await payload.text());
      if (!this.isCurrent(socket) || !raw || typeof raw !== 'object') return;
      this.lastFrameAt = Date.now();
      const wording = clip(raw.wording || raw.message, 400);
      const request = !raw.post_type && this.pending.get(raw.echo);
      const authorizationRejected = (request || !raw.post_type) &&
        (authCode(raw.retcode) || authCode(raw.status) || authText.test(wording));
      if (!request && !raw.post_type && raw.echo !== undefined) {
        const late = this.lateAcks.get(raw.echo);
        if (late) {
          const status = replyStatus(raw);
          if (Date.now() > late.expires) this.lateAcks.delete(raw.echo);
          else if (status !== 'pending') {
            this.lateAcks.delete(raw.echo);
            late.onLateAck(status === 'ok' ? hasMessageId(raw.data?.message_id) ? 'accepted' : 'without_message_id' : status);
          }
        }
        return;
      }
      if (!request && authorizationRejected) {
        this.failConnection(TOKEN_REJECTED);
        return;
      }
      if (request) {
        const status = request.onLateAck ? replyStatus(raw) : null;
        if (status === 'pending' && !authorizationRejected) return;
        clearTimeout(request.timer);
        this.pending.delete(raw.echo);
        if (status === 'ok' && hasMessageId(raw.data?.message_id) ||
          status === null && (raw.retcode === 0 || raw.retcode === undefined && raw.status === 'ok')) request.resolve(raw.data);
        else {
          if (authorizationRejected) {
            request.reject(invalid(TOKEN_REJECTED));
            this.failConnection(TOKEN_REJECTED);
          } else if (status === 'invalid' || status === 'ok') {
            request.reject(transportError('ONEBOT_PROTOCOL_ERROR','OneBot 返回无法识别的发送回执，发送结果可能未知。'));
          } else {
            const detail = token ? wording.replaceAll(token, '[Token]') : wording;
            const error = invalid(detail || 'OneBot 拒绝请求。');
            if (request.onLateAck) error.rpcData = {code:'ONEBOT_REJECTED'};
            request.reject(error);
          }
        }
        return;
      }
      if (raw.post_type === 'meta_event' && raw.meta_event_type === 'heartbeat' && raw.status?.online === false) {
        this.update({loggedIn: false, selfId: null, nickname: null, statusMessage: LOGIN_REQUIRED});
      }
      if (raw.post_type === 'message' || raw.post_type === 'message_sent' || raw.post_type === 'notice' || raw.post_type === 'request') {
        await this.onMessage(raw, socket);
      }
    } catch (error) {
      if (this.isCurrent(socket) && error.name !== 'SyntaxError') {
        process.stderr.write(`OneBot 事件处理失败（${error.code || error.name}）。\n`);
      }
    }
  }

  api(action, params = {}, timeoutMs = 10_000, socket = this.socket, onLateAck) {
    if (!this.isOpen(socket)) throw invalid('OneBot WebSocket 尚未连接。');
    const echo = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        if (onLateAck) {
          const now = Date.now();
          for (const [key, row] of this.lateAcks) if (row.expires < now) this.lateAcks.delete(key);
          if (this.lateAcks.size >= 128) this.lateAcks.delete(this.lateAcks.keys().next().value);
          this.lateAcks.set(echo, {expires: now + LATE_ACK_WINDOW_MS, onLateAck});
        }
        reject(transportError('ONEBOT_ACK_TIMEOUT','OneBot 响应超时，发送结果可能未知。'));
      }, timeoutMs);
      this.pending.set(echo, {resolve, reject, timer, onLateAck});
      try { socket.send(JSON.stringify({action, params, echo})); }
      catch (error) {
        clearTimeout(timer);
        this.pending.delete(echo);
        reject(error);
      }
    });
  }

  async refreshStatus(socket) {
    if (!this.isCurrent(socket) || socket.readyState !== OPEN || Date.now() - this.lastStatusAt < 10_000) return;
    this.lastStatusAt = Date.now();
    try {
      const status = await this.api('get_status', {}, 3000, socket).catch(() => null);
      if (!this.isCurrent(socket)) return;
      if (status) this.backoff = 1000;
      if (status?.online === false) {
        this.update({loggedIn: false, selfId: null, nickname: null, statusMessage: LOGIN_REQUIRED});
        return;
      }
      const me = await this.api('get_login_info', {}, 3000, socket);
      if (!this.isCurrent(socket)) return;
      const selfId = qqId(me?.user_id) || null;
      this.update({selfId, nickname: clip(me?.nickname, 100) || null, loggedIn: !!selfId,
        statusMessage: selfId ? 'QQ 已登录。' : LOGIN_REQUIRED});
      if (!selfId || Date.now() - this.lastGroupsAt < 60_000) return;
      this.lastGroupsAt = Date.now();
      const rows = await this.api('get_group_list', {}, 3000, socket);
      if (this.isCurrent(socket) && Array.isArray(rows)) this.onGroups(rows);
    } catch { /* A carrier can reject these calls before QQ login. */ }
  }

  tick() {
    if (!this.enabled) return;
    const socket = this.socket;
    if (socket?.readyState === OPEN && Date.now() - this.lastFrameAt > 90_000) {
      this.drop();
      this.scheduleReconnect();
      return;
    }
    if (!this.retry) void this.connect();
    void this.refreshStatus(socket);
    if (this.runtime.managed) void this.refreshService();
  }

  service(op, carrier) {
    return run('/usr/bin/systemctl', ['--user', op, units[carrier]], {timeout: 30_000, env: systemdEnvironment()});
  }

  async refreshService() {
    if (!this.runtime.managed || this.checkingService) return;
    this.checkingService = true;
    const {carrier} = this.runtime;
    const generation = this.generation;
    try {
      const running = await this.service('is-active', carrier).then(() => true, () => false);
      if (generation === this.generation && !this.runtime.connected) this.update({running});
    } finally { this.checkingService = false; }
  }

  async qr() {
    if (this.runtime.loggedIn) return {status: 'logged_in', dataUrl: null, message: 'QQ 已登录。', updatedAt: null};
    if (this.runtime.managed) {
      try {
        const meta = JSON.parse(await fs.readFile(path.join(this.root, 'qr-meta.json'), 'utf8'));
        if (meta.carrier === this.runtime.carrier && meta.expiresAt > Date.now()) {
          const file = path.join(this.root, 'qr-latest.png');
          const info = await fs.stat(file);
          if (info.isFile() && info.size <= 100 * 1024) {
            return {status: 'ready', dataUrl: 'data:image/png;base64,' + await fs.readFile(file, 'base64'),
              message: '请用手机 QQ 扫码。', updatedAt: info.mtimeMs};
          }
        }
      } catch { /* The managed carrier may not have issued a code. */ }
    }
    return {status: this.qrError ? 'error' : 'unavailable', dataUrl: null,
      message: this.qrError || '请在 OneBot 载体中登录 QQ。', updatedAt: null};
  }

  async isWindowsLlbotRunning() {
    if (process.platform !== 'win32') return false;
    try {
      const {stdout} = await run(windowsTasklistPath(), ['/FI', 'IMAGENAME eq LuckyLillia.exe', '/NH'], {timeout: 5000, windowsHide: true});
      return /LuckyLillia\.exe/i.test(stdout || '');
    } catch {
      return false;
    }
  }

  async launchWindowsLlbot() {
    if (this.launchingLlbot) return this.launchingLlbot;
    const task = (async () => {
      const exe = findWindowsLlbotExe(this.dataDir, this.root);
      this.update({llbotDetected: !!exe});
      if (!exe) throw invalid('未在本机 ~/qq-bot/llbot-win 找到 LuckyLillia.exe，请手动启动 LLBot 后点击连接。');
      if (Date.now() - this.lastLlbotLaunchAt < 5000 || await this.isWindowsLlbotRunning()) {
        return '本机 LLBot 已在运行，正在连接 OneBot…';
      }
      await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (err) => {
          if (settled) return;
          settled = true;
          if (err) reject(err);
          else resolve();
        };
        let child;
        try {
          child = spawn(exe, [], {
            cwd: path.dirname(exe),
            detached: true,
            stdio: 'ignore',
            windowsHide: false,
          });
        } catch (err) {
          finish(invalid(`启动本机 LLBot 失败（${err?.code || err?.message || '未知错误'}），请手动打开 LLBot。`));
          return;
        }
        child.once('error', (err) => {
          finish(invalid(`启动本机 LLBot 失败（${err?.code || err?.message || '未知错误'}），请手动打开 LLBot。`));
        });
        child.once('spawn', () => {
          try { child.unref(); } catch { /* ignore unref failure */ }
          this.lastLlbotLaunchAt = Date.now();
          finish();
        });
      });
      return '已启动本机 LLBot，正在等待端口就绪并自动连接…';
    })();
    this.launchingLlbot = task;
    try {
      return await task;
    } finally {
      if (this.launchingLlbot === task) this.launchingLlbot = null;
    }
  }

  async manage({op, carrier = this.runtime.carrier, wsUrl}) {
    if (!['start', 'stop', 'restart', 'install', 'refresh_qr', 'reconnect', 'launch_llbot'].includes(op)) throw invalid('未知载体操作。');
    const endpoint = connectionConfig(carrier, wsUrl ?? (carrier === this.runtime.carrier ? this.runtime.wsUrl : undefined));
    this.setEndpoint(endpoint);
    const managed = this.runtime.managed;
    this.configured = true;
    if (op === 'launch_llbot') {
      let message = '正在连接 OneBot…';
      if (process.platform === 'win32') {
        message = await this.launchWindowsLlbot();
      } else if (managed) {
        await this.service('start', 'llbot');
        message = '已启动 LLBot 服务，正在连接 OneBot…';
      }
      this.enabled = true;
      this.drop();
      this.backoff = 1000;
      this.update({lastError: '', statusMessage: message, running: true});
      void this.connect();
      return message;
    }
    if (op === 'refresh_qr') {
      if (this.runtime.loggedIn) return 'QQ 已登录。';
      if (!managed) return '请在 OneBot 载体中打开登录二维码。';
      try {
        const {stdout} = await run(path.join(this.root, 'refresh-qr.sh'), [carrier], {timeout: 32_000, env: systemdEnvironment()});
        this.qrError = '';
        return stdout.trim() || '已请求刷新 QQ 登录二维码。';
      } catch {
        this.qrError = '载体刷新二维码失败，请检查本机登录服务。';
        throw invalid(this.qrError);
      } finally { this.onState(); }
    }
    if (op === 'install' && managed) {
      const unit = await this.service('cat', carrier).catch(() => null);
      if (!unit) throw invalid(`未找到 ${units[carrier]}，请安装载体后重试。`);
      await this.service('enable', carrier);
      await this.refreshService();
      return `${units[carrier]} 已启用。`;
    }
    if (managed && ['start', 'stop', 'restart'].includes(op)) await this.service(op, carrier);
    if (!managed && process.platform === 'win32' && op === 'start' && carrier === 'llbot' && !this.runtime.connected && findWindowsLlbotExe(this.dataDir, this.root)) {
      const launchMsg = await this.launchWindowsLlbot().catch(() => null);
      if (launchMsg) {
        this.enabled = true;
        this.drop();
        this.backoff = 1000;
        this.update({lastError: '', statusMessage: launchMsg, running: true});
        void this.connect();
        return launchMsg;
      }
    }
    this.enabled = op !== 'stop';
    this.drop();
    this.backoff = 1000;
    const message = this.enabled ? '正在连接 OneBot。' : '已停止连接 OneBot。';
    this.update({lastError: '', statusMessage: message,
      ...(managed && ['start', 'stop', 'restart'].includes(op) ? {running: this.enabled} : {})});
    if (this.enabled) void this.connect();
    return message;
  }

  close() {
    clearInterval(this.timer);
    this.enabled = false;
    this.drop();
  }
}

module.exports = {OneBotClient, connectionConfig};
