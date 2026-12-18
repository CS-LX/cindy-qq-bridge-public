const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const {spawn} = require('node:child_process');
const http = require('node:http');
const {createHash} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {once} = require('node:events');
const test = require('node:test');
const {createConfigStore} = require('../lib/config-store.cjs');
const {LifeStore} = require('../node/life-store.cjs');
const {MediaBridge} = require('../node/media-bridge.cjs');
process.env.QQ_BRIDGE_NO_AUTOSTART = '1';
const {createWorker} = require('../node/worker.cjs');
const {bridgeDirectory} = require('../node/instance-runtime.cjs');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQpUAAAAASUVORK5CYII=', 'base64');
const groupA = '10001';
const groupB = '10002';
const halfLife = 30 * 24 * 60 * 60_000;

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-partner-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('configuration merges allowed fields, rejects stale or malformed edits, and preserves remote models', t => {
  const dataDir = temp(t);
  const defaults = {botName: 'QQ 伙伴', ownerUins: [], life: {enabled: true, diaryEnabled: true},
    groupPolicies: {}, voiceDefaults: {enabledByDefault: false, dailyLimit: 3}};
  const validateRoute = route => route === 'plugin-default' || !!route.model;
  const store = createConfigStore({dataDir, defaults, validateRoute});
  const loaded = store.load();
  const first = store.patch(loaded.configVersion, {groupPolicies: {
    [groupA]: {mode: 'smart', memoryScope: 'group_and_public', voice: {enabled: true, dailyLimit: 4}, modelRoute: {model: 'local'}},
    [groupB]: {mode: 'mention'}
  }, ownerUins: ['90001'], life: {diaryEnabled: false}, voiceDefaults: {enabledByDefault: true}, configVersion: 999});
  const next = store.patch(first.configVersion, {groupPolicies: {[groupA]: {voice: {dailyLimit: 2}, unrecognized: true}}});
  assert.equal(next.configVersion, loaded.configVersion + 2);
  assert.deepEqual(next.config.groupPolicies[groupA].voice, {enabled: true, dailyLimit: 2});
  assert.equal(next.config.groupPolicies[groupA].memoryScope, 'group_and_public');
  assert.equal(next.config.groupPolicies[groupB].mode, 'mention');
  assert.equal(next.config.groupPolicies[groupA].unrecognized, undefined);
  assert.deepEqual(next.config.life, {enabled: true, diaryEnabled: false, pulseMinutes:120});
  assert.deepEqual(next.config.voiceDefaults, {enabledByDefault: true, dailyLimit: 3});
  assert.deepEqual(next.config.ownerUins, ['90001']);
  assert.throws(() => store.patch(first.configVersion, {botName: 'stale'}),
    {code: 'CONFIG_VERSION_CONFLICT', currentVersion: next.configVersion});
  for (const patch of [
    {groupPolicies: {[groupA]: {modelRoute: {agentDeviceId: 'remote'}}}},
    {nativeModelRoute: {model:'gemini', agentDeviceId: ''}},
    {groupPolicies: {[groupB]: {requestedModel: {agentDeviceId: null}}}}
  ]) {
    assert.throws(() => store.patch(next.configVersion, patch), /模型路由无效/u);
  }
  assert.throws(() => store.patch(next.configVersion, {groupPolicies: {[groupB]: {modelRoute: {providerId: 'x'}}}}),
    /模型路由无效/u);
  const snapshot = store.snapshot();
  next.config.groupPolicies[groupA].voice.dailyLimit = 99;
  assert.equal(store.snapshot().config.groupPolicies[groupA].voice.dailyLimit, 2);
  assert.deepEqual(createConfigStore({dataDir, defaults, validateRoute}).load(), snapshot);
});

test('first configuration load retains recoverable copies of original configuration and key data', t => {
  const dataDir = temp(t);
  const oldConfig = JSON.stringify({configVersion: 7, botName: '原设定',
    groupPolicies: {[groupA]: {mode: 'smart', modelRoute: {model: 'custom', agentDeviceId: 'remote'}}}});
  for (const [file, data] of Object.entries({'config.json': oldConfig, 'sessions.json': '{"saved":true}',
    'memory/MEMORY.md': '原始记忆', 'stickers/index.json': '{"items":[]}', 'stickers/local.png': png})) {
    fs.mkdirSync(path.dirname(path.join(dataDir, file)), {recursive: true});
    fs.writeFileSync(path.join(dataDir, file), data);
  }
  const store = createConfigStore({dataDir});
  const loaded = store.load();
  assert.equal(loaded.configVersion, 8);
  assert.equal(loaded.config.botName, '原设定');
  assert.deepEqual(loaded.config.groupPolicies[groupA], {mode:'smart',modelRoute:{model:'custom',agentDeviceId:'remote'}});
  assert.equal(fs.readFileSync(path.join(loaded.backupPath, 'config.json'), 'utf8'), oldConfig);
  assert.equal(fs.readFileSync(path.join(loaded.backupPath, 'sessions.json'), 'utf8'), '{"saved":true}');
  assert.equal(fs.readFileSync(path.join(loaded.backupPath, 'memory/MEMORY.md'), 'utf8'), '原始记忆');
  assert.deepEqual(fs.readFileSync(path.join(loaded.backupPath, 'stickers/local.png')), png);
  assert.equal(createConfigStore({dataDir}).load().backupPath, undefined);
  assert.equal(fs.readdirSync(path.join(dataDir, 'backups')).length, 1);
});

test('the shared sticker library is searchable and sendable across groups and confines local file reads', async t => {
  const dataDir = temp(t);
  const stickerDir = path.join(dataDir, 'stickers');
  fs.mkdirSync(stickerDir);
  const legacy = {id: '1234567890abcdef', file: '1234567890abcdef.png', caption: '早期表情', moods: [],
    bytes: png.length, createdAt: 1, visibility: 'legacy_unscoped'};
  const traversal = {...legacy, id: 'abcdef1234567890', file: '../outside.png', caption: '坏路径'};
  const outside = path.join(dataDir, 'outside.png');
  fs.writeFileSync(outside, png);
  fs.writeFileSync(path.join(stickerDir, legacy.file), png);
  fs.writeFileSync(path.join(stickerDir, 'index.json'), JSON.stringify({items: [legacy, traversal]}));
  const open = () => new MediaBridge(dataDir, dataDir, () => {}, async () => png,{ffmpeg:async()=>({stdout:null})});
  let media = open();
  media.configure({maxCollectedStickers: 40});
  await media.collect('https://example.invalid/collection', groupA, () => true);
  media = open();
  const {items} = await media.listStickers({groupId: groupB, includePreview: true});
  const sticker = items.find(item => item.sourceGroupId === groupA);
  assert.equal(sticker.visibility, 'public');
  assert.match(sticker.previewUrl, /^data:image\/png;/u);
  media.update({id: sticker.id, caption: '好耶', moods: ['庆祝']});
  for (const groupId of [groupA, groupB]) {
    assert.equal((await media.searchStickers({groupId, query: '庆祝'})).items[0].id, sticker.id);
    assert.equal((await media.getImage({id: legacy.id, groupId})).imageBase64, png.toString('base64'));
    assert.equal(media.resolveStickerForSend({id: sticker.id, groupId}).id, sticker.id);
    assert.equal((await media.outbound({stickerId: sticker.id})).sticker.id, sticker.id);
  }
  await assert.rejects(media.getImage({id: traversal.id}), /缓存路径无效/u);
  await assert.rejects(media.outbound({stickerId: traversal.id}), /缓存路径无效/u);
  await assert.rejects(media.saveSticker({file: outside}), /专属表情目录/u);
  await assert.rejects(media.getImage({id: outside}), /找不到/u);
  const moved = path.join(dataDir, 'outside-stickers');
  fs.renameSync(stickerDir, moved);
  fs.symlinkSync(moved, stickerDir, 'junction');
  await assert.rejects(media.getImage({id: legacy.id}), /专属数据目录/u);
});

test('memory isolation, correction, decay and forgetting hold for search, context and restart', t => {
  const dataDir = temp(t);
  let now = 1000;
  let life = new LifeStore(dataDir, {now: () => now});
  const first = life.upsertMemory({kind: 'memory', sourceGroupId: groupA, sourceType: 'group_chat',
    visibility: 'group', content: '专业架势的猫', weight: 0.8}).item;
  life.upsertMemory({sourceType: 'owner_dm', content: '只给主人的便签'});
  life.writeDoc({path: 'memory/MEMORY.md', content: '没有出处的往事'});
  life.writeDoc({path: 'memory/MEMORY.md', content: '后来更新的往事'});
  life.touchMember({groupId: groupA, userId: '90002', displayName: '风铃'});
  life.updateMember({groupId: groupA, userId: '90002', patch: {note: '独特旧印象'}}, []);
  assert.equal(life.queryTimeline({filter: 'memory', groupId: groupB}).total, 0);
  assert.match(life.readMemoryContext({groupId: groupA}).summary, /专业架势的猫/u);
  assert.doesNotMatch(life.readMemoryContext({groupId: groupA}).summary, /便签|往事/u);
  now += halfLife;
  assert.equal(life.queryTimeline({query: '专业架势'}).items[0].weight, 0.4);
  life.correctMemory({id: first.id, kind: 'memory', content: '霸占纸箱的猫', visibility: 'private'});
  assert.equal(life.queryTimeline({query: '纸箱'}).items[0].sourceGroupId, groupA);
  assert.doesNotMatch(life.readMemoryContext({groupId: groupA}).summary, /纸箱|专业架势/u);
  assert.equal(life.forgetMemory({id: first.id, kind: 'memory'}).deleted, true);
  assert.equal(life.forgetMemory({id: 'member:' + groupA + ':90002', kind: 'impression'}).deleted, true);
  assert.equal(life.forgetMemory({id: 'doc:memory/MEMORY.md', kind: 'memory'}).deleted, true);
  life = new LifeStore(dataDir, {now: () => now});
  for (const query of ['纸箱', '旧印象', '往事']) assert.equal(life.queryTimeline({query}).total, 0);
  assert.doesNotMatch(life.readMemoryContext({groupId: groupA}).summary, /纸箱|专业架势|旧印象|往事/u);
  assert.deepEqual(life.readSnapshots({path: 'memory/MEMORY.md'}).snapshots, []);
  assert.deepEqual(life.readSnapshots({path: 'groups/' + groupA + '-members.json'}).snapshots, []);
  assert.equal(life.groupMembers(groupA).forgotten['90002'], now);
});

test('worker APIs keep private diary content out of group outcomes and guest media paths unavailable', async t => {
  const dir = temp(t);
  const worker = createWorker({home: dir, dataDir: dir, write() {}});
  t.after(() => worker.close());
  const methods = worker.methods;
  methods.config({autoConnect: false, allowGuestPrivate: true, ownerUins: ['90001'],
    groupPolicies: {[groupA]: {mode: 'mention'}, [groupB]: {mode: 'mention'}}});
  const scope={selfId:'42',bindingId:'binding',botId:'bot',roomKey:'private:42'};
  methods['life/write_diary']({scope,date: '2026-12-16', kind: 'self', content: '只有自己才能看到的日记'});
  assert.equal(methods['memory.timeline']({scope,filter: 'diary'}).total, 1);
  assert.equal(methods['memory.timeline']({filter: 'all', groupId: groupA}).total, 0);
  const record = (summary, meta) => methods['life.record_public_outcome']({groupId: groupA, summary, meta});
  for (const meta of [{sourceType: 'diary'}, {visibility: 'private'}, {sourceGroupId: groupB}]) {
    assert.throws(() => record('只有自己才能看到的日记', meta), /本群可公开/u);
  }
  record('已复核视频预览', {ticketId: 'ticket-1', sourceType: 'ticket'});
  record('重试时传入不同正文', {ticketId: 'ticket-1'});
  assert.deepEqual(methods['life/read_public_events']({groupId: groupA}).events.map(x => x.text), ['已复核视频预览']);
  assert.equal(methods['life/read_public_events']({groupId: groupB}).events.length, 0);
  assert.doesNotMatch(JSON.stringify(methods['memory.timeline']({groupId: groupA})), /日记|重试/u);
  await assert.rejects(methods.send({userId: '90002', voiceFile: '/private.wav', simulated: true}), /仅支持文本/u);
  await assert.rejects(methods.send({userId: '90002', segments: [{type: 'image', file: '/private.png'}], simulated: true}), /仅支持文本/u);
  const {item} = await methods['stickers/upload']({base64: png.toString('base64'), ext: 'png', sourceGroupId: groupA});
  assert.equal((await methods.send({groupId: groupB, simulated: true, segments: [{type: 'sticker', stickerId: item.id}]})).partsSent, 1);
  assert.equal((await methods.send({groupId: groupA, simulated: true, stickerId: item.id})).partsSent, 1);
});

function startWorker(t, home, dataDir = '') {
  const child = spawn(process.execPath, [path.join(__dirname, '../node/worker.cjs')], {
    stdio: ['pipe', 'pipe', 'pipe'], env: {...process.env, USERPROFILE: home, HOME: home, QQ_BRIDGE_NO_AUTOSTART: '', QQ_BRIDGE_DATA_DIR: dataDir}
  });
  const exit = once(child, 'exit');
  t.after(() => child.kill());
  let next = 0;
  const requests = new Map();
  readline.createInterface({input: child.stdout}).on('line', line => {
    const message = JSON.parse(line);
    requests.get(message.id)?.(message);
    requests.delete(message.id);
  });
  return {
    call(method, params) {
      const id = ++next;
      return new Promise(resolve => {
        requests.set(id, resolve);
        child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
      });
    },
    async close() {
      child.stdin.end();
      assert.deepEqual(await exit, [0, null]);
    }
  };
}

test('the instance keeps settings, token and storage together, with a read-only copy of historical data', {timeout: 10_000}, async t => {
  const home = temp(t);
  const root = path.join(home, 'qq-bot');
  const dataDir = path.join(root, 'cindy-qq-bridge');
  const old = path.join(root, 'data-v3');
  const legacyToken = path.join(root, 'onebot-token');
  fs.mkdirSync(old, {recursive: true});
  fs.writeFileSync(path.join(old, 'sessions.json'), '{"rooms":{}}');
  fs.writeFileSync(legacyToken, 'fake-migration-token\n');
  const first = startWorker(t, home);
  const second = startWorker(t, home);
  const previousDir = path.join(root, 'instances', createHash('sha256').update(path.resolve(__dirname, '../node')).digest('hex').slice(0, 20));
  fs.mkdirSync(previousDir, {recursive: true});
  const original = JSON.stringify({format: 1, configVersion: 7, config: {botName: '已有名称', dataDir: old}});
  fs.writeFileSync(path.join(previousDir, 'config.json'), original);
  const loaded = (await first.call('config/load')).result;
  assert.equal(loaded.configVersion, 8);
  assert.equal(loaded.config.dataDir, '');
  assert.equal(fs.readFileSync(path.join(loaded.backupPath, 'instance-config.json'), 'utf8'), original);
  assert.equal(fs.readFileSync(path.join(previousDir, 'config.json'), 'utf8'), original);
  assert.equal(bridgeDirectory(home, path.join(home, 'Cindy-dev-preview', 'node', 'worker.cjs')),
    path.join(root, 'cindy-qq-bridge-dev'));
  assert.equal(loaded.config.botName, '已有名称');
  assert.match(loaded.backupPath, /backups/u);
  const write = (await first.call('config/patch', {expectedConfigVersion: loaded.configVersion, patch: {botName: '保存名称'}})).result;
  assert.equal(write.config.botName, '保存名称');
  const stale = await first.call('config/patch', {expectedConfigVersion: loaded.configVersion, patch: {botName: '旧草稿'}});
  assert.equal(stale.error.data.code, 'CONFIG_VERSION_CONFLICT');
  const scope = {selfId:'42',bindingId:'instance',botId:'bot',roomKey:'private:18'};
  const makePatch = minutes => first.call('config/patch',{
    expectedConfigVersion:write.configVersion,patch:{life:{pulseMinutes:minutes}},
    audit:{scope,actor:'owner',reason:'调整间隔',requestId:'pulse-'+minutes},
  });
  const concurrent = await Promise.all([makePatch(160),makePatch(180)]);
  const changed = concurrent.find(reply => reply.result).result;
  assert.equal(concurrent.find(reply => reply.error).error.data.code,'CONFIG_VERSION_CONFLICT');
  const {items} = (await first.call('config/audit',{scope,limit:1})).result;
  assert.equal(items[0].after['life.pulseMinutes'],changed.config.life.pulseMinutes);
  assert.equal((await first.call('config/undo',{scope,changeId:items[0].id,requestId:'undo-pulse',
    expectedConfigVersion:changed.configVersion})).result.config.life.pulseMinutes,120);
  assert.equal((await first.call('config', {autoConnect: false})).result.ok, true);
  const state = (await first.call('state')).result.runtime;
  assert.equal(state.connected, false);
  assert.equal(state.tokenConfigured, true);
  assert.equal(state.dataDir, fs.realpathSync.native(dataDir));
  assert.deepEqual((await first.call('onebot/token_status')).result, {
    configured: true, source: 'dedicated', length: 'fake-migration-token'.length, dataDir: state.dataDir
  });
  for (const relative of ['config.json', 'onebot-token', 'stickers/index.json', 'memory/MEMORY.md', 'backups']) {
    assert.equal(fs.existsSync(path.join(dataDir, relative)), true, relative);
  }
  assert.equal(fs.readFileSync(path.join(loaded.backupPath, 'sessions.json'), 'utf8'), '{"rooms":{}}');
  assert.deepEqual(fs.readdirSync(old), ['sessions.json']);
  assert.equal(fs.readFileSync(legacyToken, 'utf8'), 'fake-migration-token\n');
  assert.equal((await second.call('config', {autoConnect: false})).result.storageBlocked, true);
  await first.close();
  assert.equal((await second.call('config/load')).result.config.botName, '保存名称');
  assert.equal((await second.call('config/audit',{scope,limit:1})).result.items[0].undoOf,items[0].id);
  assert.equal((await second.call('config', {autoConnect: false})).result.ok, true);
  await second.close();
});

test('an absolute dataDir setting persists its directory across restarts and supports an environment override', {timeout: 10_000}, async t => {
  const home = temp(t);
  const dataDir = path.join(home, 'chosen');
  const first = startWorker(t, home);
  const loaded = (await first.call('config/load')).result;
  await first.call('config', {autoConnect: false});
  const patched = (await first.call('config/patch', {expectedConfigVersion: loaded.configVersion, patch: {dataDir}})).result;
  assert.equal(patched.config.dataDir, dataDir);
  assert.equal((await first.call('config', {autoConnect: false, dataDir})).result.ok, true);
  assert.equal((await first.call('state')).result.runtime.dataDir, fs.realpathSync.native(dataDir));
  assert.equal(fs.existsSync(path.join(dataDir, 'config.json')), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'memory/MEMORY.md')), true);
  await first.close();
  const second = startWorker(t, home);
  const staleHostDir = path.join(home, 'old-host-selection');
  const reopened = (await second.call('config/load', {dataDir: staleHostDir})).result;
  assert.deepEqual(reopened, {config: patched.config, configVersion: patched.configVersion});
  assert.equal(fs.existsSync(staleHostDir), false);
  await second.close();

  const envHome = temp(t);
  const envDir = path.join(envHome, 'override');
  const third = startWorker(t, envHome, envDir);
  assert.equal((await third.call('config/load')).result.configVersion, 1);
  await third.call('config', {autoConnect: false});
  assert.equal((await third.call('state')).result.runtime.dataDir, fs.realpathSync.native(envDir));
  assert.equal(fs.existsSync(path.join(envDir, 'config.json')), true);
  assert.equal(fs.existsSync(path.join(envHome, 'qq-bot', 'cindy-qq-bridge', 'config.json')), false);
  await third.close();
});

async function waitFor(check) {
  const deadline = Date.now() + 3500;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(15);
  }
  assert.fail('OneBot 状态未按预期更新');
}

async function oneBotEndpoint(t) {
  const server = http.createServer();
  const sockets = new Set();
  const headers = [];
  const endpoint = {headers, status: 401, rejected: false};
  server.on('upgrade', (request, socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    headers.push(request.headers.authorization);
    if (endpoint.status !== 101) {
      socket.end('HTTP/1.1 ' + endpoint.status + ' Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
    socket.once('data', frame => {
      if ((frame[0] & 15) !== 1) return;
      const length = frame[1] & 127;
      const payload = Buffer.from(frame.subarray(6, 6 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= frame[2 + i % 4];
      const request = JSON.parse(payload.toString());
      const message = endpoint.rejected
        ? {echo: request.echo, retcode: 100, message: 'invalid access token'}
        : {echo: request.echo, retcode: 0, data: {online: false}};
      const body = Buffer.from(JSON.stringify(message));
      socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { for (const socket of sockets) socket.destroy(); return new Promise(resolve => server.close(resolve)); });
  return Object.assign(endpoint, {url: 'ws://127.0.0.1:' + server.address().port});
}

test('token RPCs never disclose the secret, reconnect on change and distinguish endpoint, authorization and login', {timeout: 12_000}, async t => {
  const home = temp(t);
  const root = path.join(home, 'qq-bot');
  const dataDir = path.join(root, 'cindy-qq-bridge');
  const legacyFile = path.join(root, 'onebot-token');
  fs.mkdirSync(root);
  fs.writeFileSync(legacyFile, 'fake-legacy-token');
  const endpoint = await oneBotEndpoint(t);
  const lines = [];
  const worker = createWorker({home, dataDir, write: line => lines.push(JSON.parse(line))});
  t.after(() => worker.close());
  const m = worker.methods;
  const display = async () => (await m.state()).runtime;
  const authError = /Token 校验失败/u;
  m.config({carrier: 'external', wsUrl: endpoint.url});
  await waitFor(async () => authError.test((await display()).lastError));
  assert.equal(endpoint.headers[0], 'Bearer fake-legacy-token');
  fs.unlinkSync(path.join(dataDir, 'onebot-token'));
  assert.deepEqual(m['onebot/token_status'](), {
    configured: true, source: 'legacy', length: 'fake-legacy-token'.length, dataDir
  });
  endpoint.status = 403;
  const token = 'fake-dedicated-token';
  await worker.rpc(JSON.stringify({jsonrpc: '2.0', id: 'save', method: 'onebot/set_token', params: {token}}));
  await waitFor(async () => endpoint.headers.at(-1) === 'Bearer ' + token && authError.test((await display()).lastError));
  await worker.rpc(JSON.stringify({jsonrpc: '2.0', id: 'inspect', method: 'onebot/token_status'}));
  assert.deepEqual(lines.find(row => row.id === 'save').result, {
    configured: true, source: 'dedicated', length: token.length, dataDir, reconnecting: true
  });
  assert.deepEqual(lines.find(row => row.id === 'inspect').result, {
    configured: true, source: 'dedicated', length: token.length, dataDir
  });
  assert.ok(!JSON.stringify(lines).includes(token));
  endpoint.status = 101;
  endpoint.rejected = true;
  m['onebot/set_token']({token});
  await waitFor(async () => authError.test((await display()).lastError));
  endpoint.rejected = false;
  const cleared = m['onebot/set_token']({token: ''});
  assert.deepEqual(cleared, {configured: false, source: 'none', length: 0, dataDir, reconnecting: true});
  await waitFor(async () => {
    const state = await display();
    return state.connected && !state.loggedIn && state.statusMessage === 'OneBot 已连接，请在 LLBot 中登录 QQ';
  });
  assert.equal(endpoint.headers.at(-1), undefined);
  assert.equal(fs.existsSync(path.join(dataDir, 'onebot-token')), false);
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), 'fake-legacy-token');
  assert.equal((await display()).tokenConfigured, false);

  const unavailable = http.createServer();
  unavailable.listen(0, '127.0.0.1');
  await once(unavailable, 'listening');
  const address = 'ws://127.0.0.1:' + unavailable.address().port;
  await new Promise(resolve => unavailable.close(resolve));
  m.config({carrier: 'external', wsUrl: address});
  await waitFor(async () => (await display()).lastError === '未检测到本地 OneBot 服务（' + address + '），请先启动 LLBot');
  const reopened = createWorker({home, dataDir, write() {}});
  try { assert.equal(reopened.methods['onebot/token_status']().source, 'none'); }
  finally { reopened.close(); }
});

test('manual stickers remain visible under tagged filter and launchWindowsLlbot handles spawn errors safely', async t => {
  const home = temp(t);
  const dataDir = path.join(home, 'qq-bot', 'cindy-qq-bridge');
  const worker = createWorker({home, dataDir, write() {}});
  t.after(() => worker.close());

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8bUAAAAASUVORK5CYII=', 'base64');
  const {item:uploaded} = await worker.methods['stickers/upload']({
    base64: png.toString('base64'),
    ext: 'png',
    caption: '手动打标猫猫',
    moods: ['开心'],
  });
  assert.equal(uploaded.status, 'manual');
  const taggedList = await worker.methods['stickers/list']({status: 'tagged'});
  assert.ok(taggedList.items.some(row => row.id === uploaded.id));
  assert.equal(taggedList.stats.tagged, 1);

  if (process.platform === 'win32') {
    const fakeExe = path.join(dataDir, 'llbot-win', 'LuckyLillia.exe');
    fs.mkdirSync(path.dirname(fakeExe), {recursive: true});
    fs.writeFileSync(fakeExe, 'not-a-valid-pe-executable');
    const prevEnv = process.env.QQ_BRIDGE_LLBOT_EXE;
    process.env.QQ_BRIDGE_LLBOT_EXE = fakeExe;
    t.after(() => {
      if (prevEnv === undefined) delete process.env.QQ_BRIDGE_LLBOT_EXE;
      else process.env.QQ_BRIDGE_LLBOT_EXE = prevEnv;
    });
    const {OneBotClient} = require('../node/onebot-client.cjs');
    const client = new OneBotClient(path.join(home, 'qq-bot'), {dataDir, onState() {}, onMessage() {}, onGroups() {}});
    t.after(() => client.close());
    client.isWindowsLlbotRunning = async () => false;
    await assert.rejects(() => client.launchWindowsLlbot(), /启动本机 LLBot 失败/);
  }
});
