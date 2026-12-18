const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {once} = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {setTimeout: delay} = require('node:timers/promises');
const {InboundAudio, decodeVoice, wrapWav} = require('../node/inbound-audio.cjs');
const {packagePreview} = require('../node/file-preview.cjs');
const silk = require('../node/vendor/silk-wasm.cjs');
process.env.QQ_BRIDGE_NO_AUTOSTART = '1';
const {createWorker} = require('../node/worker.cjs');
delete process.env.QQ_BRIDGE_NO_AUTOSTART;

function wavSample() {
  const pcm = Buffer.alloc(160_000);
  for (let index = 0; index < pcm.length / 2; index++) {
    pcm.writeInt16LE(Math.round(4000 * Math.sin(index / 20)), index * 2);
  }
  return pcm;
}

test('audio chunk offsets count base64 characters and expire or revoke the reference', () => {
  let now = 1, allowed = true;
  const store = new InboundAudio({now: () => now});
  try {
    const wav = wrapWav(wavSample());
    const room = 'group:1101';
    const ref = store.put(wav, 'voice', '甲', {kind: 'current', senderId: '1401'}, 'key', room, () => allowed);
    const first = store.chunk({id: ref.id, offset: 0});
    assert.deepEqual(first, {base64: wav.toString('base64').slice(0, 160_000), mimeType: 'audio/wav', done: false});
    const second = store.chunk({id: ref.id, offset: first.base64.length});
    assert.equal(second.done, true);
    assert.equal(first.base64 + second.base64, wav.toString('base64'));
    assert.throws(() => store.chunk({id: ref.id, offset: 1}), /偏移/u);
    allowed = false;
    assert.throws(() => store.chunk({id: ref.id, offset: 0}), /引用已失效/u);
    allowed = true;
    const expiring = store.put(wav, 'voice', '', {}, 'key', room, () => allowed);
    now += 120_000;
    assert.throws(() => store.chunk({id: expiring.id, offset: 0}), /引用已失效/u);
    const cleared = store.put(wav, 'voice', '', {}, 'key', room, () => allowed);
    store.clearRoom(room);
    assert.throws(() => store.chunk({id: cleared.id, offset: 0}), /引用已失效/u);
  } finally { store.close(); }
});

test('Tencent SILK decodes through the bundled codec and unknown input is ignored', async () => {
  const encoded = await silk.encode(wavSample(), 16_000);
  const wav = await decodeVoice(Buffer.from(encoded.data), () => assert.fail('SILK should not require FFmpeg'));
  assert.equal(wav.toString('ascii', 0, 12).slice(8), 'WAVE');
  assert.equal(wav.readUInt32LE(24), 16_000);
  assert.ok(wav.length > 44);
  assert.equal(await decodeVoice(Buffer.from('not audio'), () => assert.fail('unknown input should not be decoded')), undefined);
});

function packet(socket, value) {
  const data = Buffer.from(JSON.stringify(value));
  assert.ok(data.length < 65_536);
  const header = data.length < 126 ? Buffer.from([129, data.length]) : Buffer.from([129, 126, data.length >> 8, data.length & 255]);
  socket.write(Buffer.concat([header, data]));
}

async function mockOneBot(t, respond) {
  const server = http.createServer();
  const calls = [];
  let peer;
  server.on('upgrade', (request, socket) => {
    peer = socket;
    const digest = createHash('sha1').update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: ' + digest + '\r\n\r\n');
    let buffered = Buffer.alloc(0);
    socket.on('data', chunk => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 2) {
        if ((buffered[0] & 15) === 8) { socket.end(); return; }
        const extended = (buffered[1] & 127) === 126;
        const start = extended ? 4 : 2;
        if (buffered.length < start + 4) return;
        const size = extended ? buffered.readUInt16BE(2) : buffered[1] & 127;
        if (buffered.length < start + 4 + size) return;
        const bytes = Buffer.from(buffered.subarray(start + 4, start + 4 + size));
        for (let index = 0; index < bytes.length; index++) bytes[index] ^= buffered[start + index % 4];
        buffered = buffered.subarray(start + 4 + size);
        const call = JSON.parse(bytes.toString());
        calls.push(call);
        const defaults = {get_status: {online: true}, get_login_info: {user_id: 1301}, get_group_list: []};
        packet(socket, {retcode: 0, echo: call.echo, data: respond(call) ?? defaults[call.action] ?? {}});
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { peer?.destroy(); return new Promise(resolve => server.close(resolve)); });
  return {url: 'ws://127.0.0.1:' + server.address().port, emit: raw => packet(peer, raw), calls};
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 150; attempt++) {
    const result = await check();
    if (result) return result;
    await delay(15);
  }
  assert.fail('mock OneBot did not produce the expected event');
}

const fakePng = Buffer.from('89504e470d0a1a0a00', 'hex');
const mediaOrigin = 'https://multimedia.nt.qq.com/';
const text = value => ({type: 'text', data: {text: value}});
const record = file => ({type: 'record', data: {file}});

test('same-group text reaches the inbox while a media download is held open', async t => {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'qq-text-first-'));
  const mock=await mockOneBot(t,()=>undefined);
  let release,started=false;
  const gate=new Promise(resolve=>{release=resolve;});
  const worker=createWorker({home,dataDir:path.join(home,'data'),write(){},
    downloadAttachment:async()=>{started=true;await gate;return Buffer.from('mock video');},
    ffmpeg:async()=>{throw Error('no frames');}});
  t.after(()=>{release();worker.close();fs.rmSync(home,{recursive:true,force:true});});
  const m=worker.methods;
  m.config({carrier:'external',wsUrl:mock.url,groupPolicies:{'1101':{mode:'smart'}},autoCollectStickers:false});
  await waitFor(async()=>(await m.state({})).runtime.loggedIn);
  const emit=(id,message)=>mock.emit({post_type:'message',message_type:'group',self_id:1301,
    user_id:1401,group_id:1101,message_id:id,message});
  emit(800,[{type:'video',data:{file:'wait.mp4',url:mediaOrigin+'capture'}}]);
  await waitFor(()=>started);
  emit(801,[text('普通文字')]);
  const fast=await waitFor(()=>m.inbox({})[0]);
  assert.equal(fast.messageId,'801');assert.equal(fast.text,'普通文字');
  release();
  const slow=await waitFor(()=>m.inbox({})[0]);
  assert.equal(slow.messageId,'800');assert.equal(slow.groupId,fast.groupId);
});

test('Worker delivers current, forwarded and same-room quoted audio with bounded frames and source IDs', async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sol-media-'));
  const dataDir = path.join(home, 'data');
  const pcm = wavSample();
  const wav = wrapWav(pcm.subarray(0, 32_000));
  const nodes = Array.from({length: 22}, (_, index) => ({
    sender: {nickname: '转发者' + index, user_id: 1700 + index}, content: [text('消息' + index + '文'.repeat(250))]
  }));
  nodes[21].content = [text('末尾更正周四 password=FIXTURE-SECRET'), record('forward-record')];
  const mock = await mockOneBot(t, ({action, params}) => {
    if (action === 'get_record') return {file: 'base64://' + wav.toString('base64')};
    if (action === 'get_forward_msg') return {messages: nodes};
    if (action === 'get_msg' && params.message_id === 668) {
      return {message_id: 668, group_id: 1101, message_type: 'group', user_id: 1888,
        sender: {nickname: '引用原作者'}, message: [record('uncached-record')]};
    }
    if (action === 'get_msg') {
      return {message_id: params.message_id, group_id: 9999, message_type: 'group', user_id: 1999, message: [record('forbidden')]};
    }
  });
  const downloads = [];
  const rpcReplies = new Map();
  const worker = createWorker({home, dataDir, write: line => {
    const reply = JSON.parse(line);
    if (reply.id !== undefined) rpcReplies.set(reply.id, reply);
  },
    downloadAttachment: async (url, _max, signal) => {
      assert.ok(signal instanceof AbortSignal);
      downloads.push(url);
      if (url.includes('capture')) return Buffer.from('mock video');
      const content = '前段\n' + '测试内容\n'.repeat(1000) + '尾段更正\npassword=FIXTURE-SECRET\nC:\\local\\private.txt';
      return Buffer.concat([Buffer.from([255,254]), Buffer.from(content, 'utf16le')]);
    },
    ffmpeg: async (_command, args, options) => {
      assert.equal(options.shell, false);
      assert.deepEqual(args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2), ['-protocol_whitelist', 'file,pipe']);
      if (args.includes('pcm_s16le')) return {stdout: pcm};
      if (!args.includes('-vf')) throw Object.assign(Error('mock probe'), {stderr: 'Duration: 00:00:08.00'});
      if (args.includes('-ss') && Number(args[1]) >= 4) return {stdout: Buffer.concat([fakePng, Buffer.from([1])])};
      return {stdout: fakePng};
    }});
  t.after(() => {worker.close(); fs.rmSync(home, {recursive: true, force: true});});
  const m = worker.methods;
  m.config({carrier: 'external', wsUrl: mock.url, groupPolicies: {'1101': {mode: 'smart'}}, autoCollectStickers: false});
  await waitFor(async () => (await m.state({})).runtime.loggedIn);
  let reqId = 0;
  async function rpc(method, params) {
    const id = ++reqId;
    await worker.rpc(JSON.stringify({jsonrpc: '2.0', id, method, params}));
    const reply = rpcReplies.get(id);
    rpcReplies.delete(id);
    assert.equal(reply?.error, undefined, method);
    return reply.result;
  }
  const emit = (id, message) => mock.emit({post_type: 'message', message_type: 'group', self_id: 1301,
    user_id: 1401, group_id: 1101, message_id: id, sender: {nickname: '当前发言人'}, message});
  const next = () => waitFor(async () => (await rpc('inbox', {}))[0]);
  emit(670, [record('present-record'), {type: 'video', data: {file: 'test.mp4', url: mediaOrigin + 'capture'}},
    {type: 'file', data: {file: 'readme.txt', url: mediaOrigin + 'readme'}}, {type: 'forward', data: {id: 'forward-1'}}]);
  const first = await next();
  assert.deepEqual(first.audioRefs.map(({kind, speaker}) => [kind, speaker]), [
    ['voice','当前发言人'], ['voice','转发者21'], ['video','当前发言人']
  ]);
  assert.equal(first.senderId, '1401');
  assert.deepEqual(first.audioSources.map(({kind, senderId}) => [kind, senderId]), [
    ['current','1401'], ['forward','1721'], ['current','1401']
  ]);
  assert.match(first.forwardTail, /末尾更正周四/u);
  assert.equal(first.forwardNodes.at(-1).senderId, '1721');
  assert.deepEqual(first.videos[0].frames.map(({atSec}) => atSec), [0, 4.4]);
  assert.match(first.files[0].textPreview, /尾段更正/u);
  assert.doesNotMatch(JSON.stringify(first), /cachePath|FIXTURE-SECRET|private\.txt|base64:\/\//);
  const recent = await rpc('media/recent_refs', {groupId: '1101'});
  assert.equal(recent.messages[0].files[0].ref, first.files[0].ref);
  assert.doesNotMatch(JSON.stringify(recent), /cachePath|FIXTURE-SECRET|private\.txt/);
  assert.equal(downloads.length, 2);
  for (const ref of first.audioRefs) {
    const chunk = m['media/audio_chunk']({id: ref.id, offset: 0});
    assert.equal(chunk.mimeType, 'audio/wav');
    assert.equal(chunk.base64.length, 160_000);
  }
  const result = await rpc('media/audio_chunk', {id: first.audioRefs[0].id, offset: 160_000});
  assert.deepEqual(Object.keys(result).sort(), ['base64', 'done', 'mimeType']);
  assert.equal(result.done, true);

  emit(671, [{type:'reply',data:{id:'670'}}, text('引用这一条')]);
  const reply = await next();
  assert.equal(reply.quote.senderId, '1401');
  assert.deepEqual(reply.quote.audioRefs, first.audioRefs);
  assert.deepEqual(reply.quote.audioSources, first.audioSources);
  const history = m['sessions/messages']({roomKey:'group:1101'});
  assert.doesNotMatch(JSON.stringify(history), /audioRefs|audioSources|cachePath/);

  emit(672, [{type:'reply',data:{id:'669'}}, text('不能读别群')]);
  assert.equal((await next()).quote, undefined);
  assert.ok(!mock.calls.some(call => call.action === 'get_record' && call.params.file === 'forbidden'));
  emit(673, [{type:'reply',data:{id:'668'}}, text('引用未缓存录音')]);
  const uncached = await next();
  assert.equal(uncached.quote.senderId, '1888');
  assert.equal(uncached.quote.audioRefs[0].speaker, '引用原作者');
  m.config({carrier: 'external', wsUrl: mock.url, groupPolicies: {'1101': {mode: 'ignore'}}});
  assert.throws(() => m['media/audio_chunk']({id: first.audioRefs[0].id, offset: 0}), /引用已失效/u);
});

test('verified DOCX previews read only the bounded document entry and reject external entities', () => {
  function zip(xml) {
    const name = Buffer.from('word/document.xml'), contents = Buffer.from(xml);
    const local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt32LE(contents.length, 20);
    central.writeUInt32LE(contents.length, 24);
    central.writeUInt16LE(name.length, 28);
    end.writeUInt32LE(0x06054b50);
    end.writeUInt16LE(1, 8);
    end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + name.length, 12);
    end.writeUInt32LE(local.length + name.length + contents.length, 16);
    return Buffer.concat([local, name, contents, central, name, end]);
  }
  const xml = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    '<w:p><w:r><w:t>实际是周四 &amp; 上午</w:t></w:r></w:p></w:body></w:document>';
  assert.deepEqual(packagePreview(zip(xml), '.docx'), {kind:'docx-text',text:'实际是周四 & 上午'});
  assert.equal(packagePreview(zip('<!DOCTYPE w [<!ENTITY ext SYSTEM "file:///secret">]>' + xml), '.docx').reason, 'docx_metadata_only');
  assert.equal(packagePreview(Buffer.from('%PDF-1.7\n'), '.pdf').reason, 'pdf_metadata_only');
});
