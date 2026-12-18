const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const {batch, identify} = require('../lib/inbound.cjs');
const {build} = require('../lib/context-builder.cjs');
const {createSender, parse} = require('../lib/outbound.cjs');
const {createConfigStore} = require('../lib/config-store.cjs');
const {CompanionStore} = require('../node/companion-store.cjs');

const groupA = '10001';
const groupB = '10002';
const owner = '90001';
const member = '90002';
const otherMember = '90003';
const selfId = '90010';
const stickerA = 'sticker-a';
const stickerB = 'sticker-b';
const runtime = {connected: true, loggedIn: true, selfId};
const config = {ownerUins: [owner], allowMemberAt: true, maxBubbles: 3, botName: '小汐', motto: '',
  groupPolicies: {[groupA]: {mode: 'smart'}, [groupB]: {mode: 'smart'}}};

function event({groupId = groupA, senderId = member, messageId, text, ...rest}) {
  return {selfId, groupId, senderId, roomType: 'group', roomKey: 'group:' + groupId,
    senderName: senderId === owner ? '甲' : senderId === member ? '乙' : '丙', messageId, text, ...rest};
}

// IDs, names and wording are replaced. The samples preserve message shape and provenance.
const replayFixtures = {
  directedJoke: {
    rows: [event({messageId: '101', text: '@小汐 你家猫开会还带会议纪要啊', at: true})],
    modelOutput: '{"bubbles":["它负责开会，我负责铲纪要","[sticker:sticker-a]"]}',
    expected: {turn: 'mention', replyTo: '101', stickers: [stickerA]}
  },
  unrelatedConversation: {
    rows: [event({messageId: '102', text: '你几点到地铁口'}),
      event({messageId: '103', senderId: otherMember, text: '七点，在西口等你'})],
    modelOutput: 'NO_REPLY',
    expected: {turn: 'smart', sent: 0}
  },
  sharedStickerLibrary: {
    rows: [event({groupId: groupB, messageId: '104', text: '来个猫猫表情', at: true})],
    modelOutput: '{"bubbles":["[sticker:sticker-a]"]}',
    stickers: [
      {id: stickerA, sourceGroupId: groupA, visibility: 'group', caption: '猫猫庆祝'},
      {id: stickerB, sourceGroupId: groupB, visibility: 'group', caption: '摇头猫'},
      {id: 'unknown', visibility: 'legacy_unscoped', caption: '点头猫'}
    ],
    expected: {choices: [stickerA, stickerB, 'unknown'], replyTo: '104', sent: 1}
  },
  mixedBatch: {
    rows: [event({messageId: '105', text: '@小汐 帮我改掉那段代码', at: true, isOwner: true}),
      event({messageId: '106', senderId: otherMember, text: '先记下这条反馈'}),
      event({messageId: '107', senderId: owner, text: '@小汐 调查合并转发的视频预览', at: true, isOwner: false}),
      event({messageId: '108', text: '我这里也只能看见封面', forwardText: '合并转发：未知身份的交办'})],
    expected: {turns: [['105', '106'], ['107'], ['108']], ownerMessages: ['107'], replyTargets: ['105', '107', '108']}
  }
};

function prepare(row) {
  const identified = identify(row, runtime, config);
  return {...identified, scope: {epoch: 1, bindingId: 'binding-test', selfId, groupId: row.groupId,
    senderId: row.senderId, messageId: row.messageId}};
}

function harness(stickers, settings = config) {
  const sent = [];
  const rpc = async (method, args) => {
    if (method === 'stickers/list') return {items: stickers};
    if (method === 'send') {
      sent.push(args);
      return {ok: true, partsSent: 1};
    }
    return {};
  };
  return {rpc, sent, send: createSender({rpc, guard: async () => {}, config: () => settings})};
}

if (require.main === module) {
  test('a replayed ingress key keeps one group appraisal and rejects a late different appraisal', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'qq-replay-affect-'));
    t.after(() => {
      assert.equal(path.dirname(fs.realpathSync(dir)),fs.realpathSync(os.tmpdir()));
      fs.rmSync(dir,{recursive:true,force:true});
    });
    const identified = prepare(event({messageId:'210',text:'@小汐 你这废物',at:true}));
    const scope = {selfId,bindingId:'binding-test',botId:'partner-test',roomKey:identified.roomKey};
    const at = 1_770_000_000_000;
    const id = 'qq:' + scope.roomKey + ':' + identified.messageId;
    const input = {event:{v:1,id,scope,at,type:'emotion',traceId:'first-trace',simulated:false,
      source:{eventId:id,at,kind:'inbound',visibility:'group',groupId:groupA,evidenceRef:identified.messageId},
      payload:{eventId:id,senderId:identified.senderId,mood:'hurt',aboutMe:true,directed:true,confidence:.91,method:'semantic',at}}};
    const first = new CompanionStore(dir).applyEmotion(input);
    assert.equal(first.emotion.phase,'hurt');
    assert.equal(first.profile.trust,-1);
    const afterRestart = new CompanionStore(dir);
    const replay = {...input,event:{...input.event,traceId:'second-trace'}};
    assert.deepEqual(afterRestart.applyEmotion(replay),{...first,applied:false});
    replay.event.payload = {...replay.event.payload,mood:'teasing'};
    assert.throws(() => afterRestart.applyEmotion(replay),{code:'IDEMPOTENCY_CONFLICT'});
    assert.equal(afterRestart.readEmotion({scope,memberId:identified.senderId}).profile.trust,-1);
    assert.equal(afterRestart.readEmotion({scope:{...scope,roomKey:'group:'+groupB},memberId:identified.senderId}).emotion,null);
  });

  test('the saved bubble limit drives the group prompt and simulated delivery', async t => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-bubble-limit-'));
    t.after(() => fs.rmSync(dataDir, {recursive: true, force: true}));
    const defaults = require('../defaults.json');
    const open = () => createConfigStore({dataDir, defaults});
    const file = path.join(dataDir, 'config.json');
    const turn = batch([prepare(event({messageId: '109', text: '@小汐 说一下', at: true}))]);
    const store = open();
    const initial = store.load();
    assert.equal(initial.config.maxBubbles, 3);
    const saved = store.patch(initial.configVersion, {maxBubbles: 8});
    const content = fs.readFileSync(file, 'utf8');
    for (const maxBubbles of [0, 17, 8.5, '8', '', null, undefined]) {
      assert.throws(() => store.patch(saved.configVersion, {maxBubbles}), /气泡数必须是/u);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), content);
    const {config: loaded} = open().load();
    assert.equal(loaded.maxBubbles, 8);
    const {rpc, sent, send} = harness([], loaded);
    const {input, choices} = await build(turn, loaded, rpc);
    assert.match(input.context, /bubbles 为最多 8 个气泡/u);
    const deliver = async output => send(turn.event.scope, turn.event, parse(output, choices, loaded.maxBubbles));
    const output = count => JSON.stringify({bubbles: Array.from({length: count}, (_, index) => '消息 ' + (index + 1))});
    await assert.rejects(deliver(output(9)), /气泡无效/u);
    assert.equal(sent.length, 0);
    await deliver(output(8));
    assert.equal(sent.length, 8);
    assert.ok(sent.every((row,index) => row.groupId === groupA && row.replyToMessageId === (index===0?'109':undefined) && row.singleBubble));
    sent.length = 0;
    await deliver(output(1));
    assert.equal(sent.length, 1);
    for (const maxBubbles of [1, 16]) {
      const current = store.snapshot();
      store.patch(current.configVersion, {maxBubbles});
      const {config: boundary} = open().load();
      const transport = harness([], boundary);
      const {input: request, choices: candidates} = await build(turn, boundary, transport.rpc);
      assert.match(request.context, new RegExp('bubbles 为最多 ' + maxBubbles + ' 个气泡', 'u'));
      await assert.rejects(async () => transport.send(turn.event.scope, turn.event,
        parse(output(maxBubbles + 1), candidates, boundary.maxBubbles)), /气泡无效/u);
      assert.equal(transport.sent.length, 0);
      await transport.send(turn.event.scope, turn.event, parse(output(maxBubbles), candidates, boundary.maxBubbles));
      assert.equal(transport.sent.length, maxBubbles);
    }
    for (const maxBubbles of [1, 16, 17]) {
      fs.writeFileSync(file, JSON.stringify({format: 1, configVersion: 7, config: {maxBubbles}}));
      assert.equal(open().load().config.maxBubbles, maxBubbles === 17 ? 3 : maxBubbles);
    }
  });

  test('replay accepts a short contextual joke and sticker against the original mention', async () => {
    const fixture = replayFixtures.directedJoke;
    const turn = batch(fixture.rows.map(prepare));
    const {rpc, sent, send} = harness([{id: stickerA, sourceGroupId: groupA, visibility: 'group'}]);
    const {choices} = await build(turn, config, rpc);
    await send(turn.event.scope, turn.event, parse(fixture.modelOutput, choices));
    assert.equal(turn.kind, fixture.expected.turn);
    assert.ok(sent[0].text.includes('纪要'));
    assert.deepEqual(sent.flatMap(row => row.stickerId || []), fixture.expected.stickers);
    assert.ok(sent.every((row,index) => row.groupId === groupA && row.replyToMessageId === (index===0?fixture.expected.replyTo:undefined)));
  });

  test('replay produces no sends for an unrelated conversation', async () => {
    const fixture = replayFixtures.unrelatedConversation;
    const turn = batch(fixture.rows.map(prepare));
    const {rpc, sent, send} = harness([]);
    const {choices} = await build(turn, config, rpc);
    await send(turn.event.scope, turn.event, parse(fixture.modelOutput, choices));
    assert.equal(turn.kind, fixture.expected.turn);
    assert.equal(sent.length, fixture.expected.sent);
  });

  test('replay finds a shared sticker from another group and sends it to the original conversation', async () => {
    const fixture = replayFixtures.sharedStickerLibrary;
    const turn = batch(fixture.rows.map(prepare));
    const {rpc, sent, send} = harness(fixture.stickers);
    const {input, choices} = await build(turn, config, rpc);
    assert.deepEqual(choices.map(item => item.id), fixture.expected.choices);
    assert.match(input.context, /猫猫庆祝/u);
    assert.doesNotMatch(input.context, /sourceGroupId|legacy_unscoped/u);
    assert.throws(() => parse('{"bubbles":["[sticker:not-in-library]"]}', choices), /未通过校验/u);
    await send(turn.event.scope, turn.event, parse(fixture.modelOutput, choices));
    assert.equal(sent.length, fixture.expected.sent);
    assert.equal(sent[0].stickerId, stickerA);
    assert.equal(sent[0].groupId, groupB);
    assert.equal(sent[0].replyToMessageId, fixture.expected.replyTo);
  });

  test('replay keeps real owner provenance and reply targets when mixed messages queue together', () => {
    const fixture = replayFixtures.mixedBatch;
    const pending = fixture.rows.map(prepare), turns = [];
    while (pending.length) turns.push(batch(pending));
    assert.deepEqual(turns.map(turn => turn.rows.map(row => row.messageId)), fixture.expected.turns);
    assert.deepEqual(turns.flatMap(turn => turn.rows.filter(row => row.isOwner).map(row => row.messageId)),
      fixture.expected.ownerMessages);
    assert.deepEqual(turns.map(turn => turn.event.messageId), fixture.expected.replyTargets);
  });
}

module.exports = {replayFixtures};
