const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {Worker} = require('node:worker_threads');
const {createConfigStore, readConfigFile} = require('../lib/config-store.cjs');
const {atomicWrite, invalid, record} = require('./session-buffer.cjs');
const {fault} = require('./scoped-state.cjs');
const {LedgerStore,createLedgerTransfers} = require('./ledger-store.cjs');

const digest = value => createHash('sha256').update(value).digest('hex');
const conflict = '另一实例正在使用该数据目录。请指定独立目录或停用另一实例。';
const isDevelopment = entry => /[\\/]Cindy-dev[^\\/]*[\\/]/i.test(entry);
const sameDirectory = (a, b) => !path.relative(a, b);
function withinDirectory(root, target) {
  const relative = path.relative(root, target);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}
const bridgeDirectory = (home, entry) => path.join(home, 'qq-bot', isDevelopment(entry) ? 'cindy-qq-bridge-dev' : 'cindy-qq-bridge');
const historicalDirectory = home => path.join(home, 'qq-bot', 'data-v3');
const previousConfigDirectory = (home, entry) => path.join(home, 'qq-bot', 'instances', digest(path.dirname(entry)).slice(0, 20));

function prospectiveRealPath(directory) {
  const missing = [];
  while (!fs.existsSync(directory)) {
    missing.unshift(path.basename(directory));
    const parent = path.dirname(directory);
    if (parent === directory) return directory;
    directory = parent;
  }
  return path.join(fs.realpathSync.native(directory), ...missing);
}

function directoryFor(configured, entry, home) {
  if (configured && (typeof configured !== 'string' || !path.isAbsolute(configured))) {
    throw invalid('数据目录必须是绝对路径。');
  }
  const directory = configured || bridgeDirectory(home, entry);
  const historical = historicalDirectory(home);
  const actual = prospectiveRealPath(directory);
  if (withinDirectory(historical, directory) || withinDirectory(prospectiveRealPath(historical), actual)) {
    throw invalid('历史数据目录用于保留原始资料，请选择专属数据目录。');
  }
  const production = path.join(home, 'qq-bot', 'cindy-qq-bridge');
  if (isDevelopment(entry) && withinDirectory(prospectiveRealPath(production), actual)) {
    throw invalid('该目录用于正式版 QQ 伙伴通道。请为开发环境选择独立数据目录。');
  }
  fs.mkdirSync(actual, {recursive: true, mode: 0o700});
  return fs.realpathSync.native(actual);
}

function readLocation(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return;
  if (!stat.isFile() || stat.size > 8192) throw invalid('数据目录记录无效。');
  const value = fs.readFileSync(file, 'utf8').trim();
  if (value && !path.isAbsolute(value)) throw invalid('数据目录记录无效。');
  return value;
}

async function acquireDirectory(dir) {
  const key = digest(process.platform === 'win32' ? dir.toLowerCase() : dir);
  // The OS releases the listener after normal exit or a crash.
  const endpoint = process.platform === 'win32' ? '\\\\.\\pipe\\cindy-qq-data-' + key :
    process.platform === 'linux' ? '\0cindy-qq-data-' + key :
    {host: '127.0.0.1', port: 20000 + parseInt(key.slice(0, 8), 16) % 40000, exclusive: true};
  const lease = net.createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lease.once('error', reject);
    lease.listen(endpoint, resolve);
  });
  return lease;
}

const release = lease => lease && new Promise(resolve => lease.close(resolve));

function instanceRuntime(entry, write) {
  const home = os.homedir();
  const defaultDir = bridgeDirectory(home, entry);
  const locationFile = path.join(defaultDir, '.data-directory');
  let thread, lease, configStore, dataDir = '', problem = '';
  let closing, gate = Promise.resolve();
  const pending = new Set();
  const ledgerTransfers=createLedgerTransfers();
  const emit = value => write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n');
  const reply = (id, result, error) => {
    if (id === undefined) return;
    emit({id, ...(error ? {error: {code: error.rpcCode || -32000, message: error.message,
      ...(error.rpcData ? {data: error.rpcData} : {})}} : {result})});
  };

  async function stop() {
    const old = thread;
    thread = undefined;
    if (old) await old.terminate();
    for (const id of pending) reply(id, null, Error('QQ 工作进程已停止，请重试。'));
    pending.clear();
  }

  function select() {
    if (thread) return;
    const worker = new Worker(entry, {workerData: {qqBridgeRuntime: true, dataDir}});
    thread = worker;
    problem = '';
    worker.on('message', line => {
      if (thread !== worker) return;
      pending.delete(JSON.parse(line).id);
      write(line);
    });
    worker.on('error', error => { problem = 'QQ 工作进程启动失败：' + error.message; });
    worker.on('exit', () => {
      if (thread !== worker) return;
      thread = undefined;
      problem ||= 'QQ 工作进程已停止，请重新连接。';
      for (const id of pending) reply(id, null, Error(problem));
      pending.clear();
      emit({method: 'state', params: {}});
    });
  }

  async function loadConfig(params) {
    if (configStore) return configStore.snapshot();
    const previousConfigDir = previousConfigDirectory(home, entry);
    const explicit = params.dataDir || params.configDir;
    const stored = readLocation(locationFile);
    const previous = stored === undefined && !explicit ? readConfigFile(previousConfigDir) : null;
    const previousConfig = previous?.config ?? previous;
    const legacyChoice = previousConfig?.dataDir || params.legacyConfig?.dataDir;
    const historical = historicalDirectory(home);
    const savedChoice = stored ?? (explicit || legacyChoice);
    const sameAsHistorical = typeof savedChoice === 'string' && path.isAbsolute(savedChoice) && sameDirectory(savedChoice, historical);
    const preferred = (sameAsHistorical ? '' : savedChoice) || process.env.QQ_BRIDGE_DATA_DIR;
    const next = directoryFor(preferred, entry, home);
    const source = !isDevelopment(entry) && fs.existsSync(historical) ? fs.realpathSync.native(historical) : undefined;
    const active = await acquireDirectory(next);
    let sourceLease;
    try {
      const saved = readConfigFile(next);
      if (!saved?.format && source && !sameDirectory(next, source)) sourceLease = await acquireDirectory(source);
      const store = createConfigStore({dataDir: next, defaults: require('../defaults.json')});
      const loaded = store.load({legacyConfig: params.legacyConfig, legacyDataDir: source, previousConfigDir,
        ignoredLegacyDataDir: historical});
      if (stored === undefined && !explicit && legacyChoice && !sameDirectory(next, defaultDir)) {
        atomicWrite(locationFile, next + '\n');
      }
      configStore = store;
      lease = active;
      dataDir = next;
      return loaded;
    } catch (error) {
      await release(active);
      throw error;
    } finally {
      await release(sourceLease);
    }
  }

  async function patchConfig(params) {
    const expected = Object.hasOwn(params, 'expectedConfigVersion') ? params.expectedConfigVersion : params.expectedVersion;
    const {audit} = params;
    const current = configStore.snapshot();
    const patch = Object.hasOwn(params,'importConfig') ? configStore.importSettings(params.importConfig) : params.patch;
    if (expected === current.configVersion && audit && audit.actor !== 'owner' &&
        record(patch) && Object.hasOwn(patch,'dataDir')) throw fault('PERMISSION_DENIED');
    if (expected !== current.configVersion || !record(patch) || !Object.hasOwn(patch, 'dataDir') ||
        typeof patch.dataDir !== 'string' || patch.dataDir && !path.isAbsolute(patch.dataDir)) {
      return configStore.patch(expected, patch, {audit});
    }
    const next = directoryFor(patch.dataDir || process.env.QQ_BRIDGE_DATA_DIR, entry, home);
    const activate = () => {
      atomicWrite(locationFile, (patch.dataDir ? next : '') + '\n');
    };
    if (sameDirectory(next, dataDir)) return configStore.patch(expected, patch, {activate, audit});
    const targetLease = await acquireDirectory(next);
    const oldLease = lease;
    let result;
    try { result = configStore.patch(expected, patch, {destination: next, activate, audit}); }
    catch (error) { await release(targetLease); throw error; }
    try { await stop(); }
    finally {
      ledgerTransfers.clear();
      lease = targetLease;
      dataDir = next;
      await release(oldLease);
    }
    return result;
  }

  async function accept(line) {
    let req;
    try { req = JSON.parse(line); } catch {
      return reply(null, null, Object.assign(Error('JSON-RPC 请求无法解析。'), {rpcCode: -32700}));
    }
    const validId = req?.id === null || typeof req?.id === 'number' ||
      typeof req?.id === 'string' && Buffer.byteLength(JSON.stringify(req.id)) <= 1024;
    if (!record(req) || req.jsonrpc !== '2.0' || typeof req.method !== 'string' ||
        Object.hasOwn(req, 'id') && !validId) {
      return reply(validId ? req.id : null, null, Object.assign(Error('无效的 JSON-RPC 请求。'), {rpcCode: -32600}));
    }
    const {id, method} = req;
    try {
      if (req.params != null && !record(req.params)) {
        throw Object.assign(Error('JSON-RPC 参数应为对象。'), {rpcCode: -32602});
      }
      const params = req.params || {};
      if (method === 'instance/info') return reply(id, {development: isDevelopment(entry)});
      if (method === 'config/load') return reply(id, await loadConfig(params));
      if (method === 'ledger/load' || method === 'ledger/save' || ledgerTransfers.has(method)) {
        if (!configStore) throw Error('请先读取 QQ 配置。');
        const ledger = new LedgerStore(dataDir);
        const result=method==='ledger/load'?ledger.load(params):method==='ledger/save'?ledger.save(params):ledgerTransfers.run(method,params,ledger);
        return reply(id,result);
      }
      if (method.startsWith('config/') && ['config/patch','config/snapshot','config/audit','config/undo'].includes(method)) {
        if (!configStore) throw Error('请先读取 QQ 配置。');
        if (method === 'config/patch') return reply(id, await patchConfig(params));
        if (method === 'config/audit') return reply(id, configStore.audit(params));
        if (method === 'config/undo') return reply(id, configStore.undo(params));
        return reply(id, configStore.snapshot());
      }
      if (method === 'config') {
        if (!configStore) await loadConfig({dataDir: params.dataDir});
        select();
        if (isDevelopment(entry) && params.autoConnect !== true) {
          line = JSON.stringify({...req, params: {...params, autoConnect: false}});
        }
      }
      if (thread) {
        if (id !== undefined) pending.add(id);
        thread.postMessage(line);
        return;
      }
      const statusMessage = problem || '等待 QQ 配置。';
      if (method === 'state') return reply(id,{runtime:{platform:process.platform, connected:false, loggedIn:false, running:false,
        storageBlocked:!!problem, statusMessage, lastError:problem, dataDir, tokenConfigured:false}, sessions:[], groups:[], qr:{}});
      if (method === 'inbox') return reply(id, []);
      if (method === 'approvals/list') return reply(id, {items:[]});
      return reply(id, null, Error(statusMessage));
    } catch (error) {
      const failure = error.code === 'EADDRINUSE' ? Error(conflict) : error;
      if (method === 'config') {
        await stop();
        problem = failure.message;
        return reply(id, {ok:false, storageBlocked:true, message:problem});
      }
      return reply(id, null, failure);
    }
  }

  return {
    rpc(line) { if (!closing) gate = gate.then(() => accept(line)); },
    oversized() { emit({id:null, error:{code:-32001, message:'Worker 请求超过 470 KiB。'}}); },
    close() {
      if (!closing) closing = gate.then(async () => {
        try { await stop(); }
        finally { ledgerTransfers.clear();await release(lease); }
      });
      return closing;
    }
  };
}

module.exports = {bridgeDirectory, instanceRuntime};
