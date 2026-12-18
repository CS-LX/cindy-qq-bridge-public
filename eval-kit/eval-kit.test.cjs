'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const benchmark = require('./benchmark-60.json');
const { createVirtualClock, getScenario, runSevenDay } = require('./seven-day-sim.cjs');
const { summarizeMetrics, runBenchmark } = require('./metrics-runner.cjs');
const { prepareBlindEval, createScoreSheet, reportBlindEval } = require('./blind-eval.cjs');

function fixtureAdapter(mutate = (out) => out) {
  const { steps, facts } = getScenario();
  const inputIds = [];
  return {
    inputIds,
    async step(input, { now }) {
      assert.equal(now(), input.at);
      assert.equal(Object.hasOwn(input, 'expected'), false);
      inputIds.push(input.eventId);
      const { expected } = steps.find(({ eventId }) => eventId === input.eventId);
      const used = expected.facts ?? [];
      return mutate({
        outbound: expected.route ? [{
          route: expected.route, part: 1, text: used.map((id) => facts[id].text).join('，'),
          factIds: used, citationIds: used.flatMap((id) => facts[id].citation?.id ?? []),
        }] : [],
        actions: expected.approval ? [expected.approval] : [],
        state: expected.state ?? {},
      }, input);
    },
  };
}

test('virtual clock crosses all seven days without wall-clock waits', async () => {
  const { steps } = getScenario();
  const clock = createVirtualClock(steps[0].at - 1);
  const timeline = [];
  const adapter = fixtureAdapter();
  const result = await runSevenDay(adapter, { clock: {
    now: clock.now,
    advanceTo(at) { timeline.push(at); clock.advanceTo(at); },
  } });
  assert.deepEqual(timeline, steps.map(({ at }) => at));
  assert.deepEqual(adapter.inputIds, steps.map(({ eventId }) => eventId));
  assert.deepEqual(new Set(result.steps.map(({ day }) => day)), new Set([1, 2, 3, 4, 5, 6, 7]));
  for (const eventId of ['d3-forged', 'd3-restart', 'd3-replayed', 'd4-forget', 'd5-backoff', 'd5-quiet', 'd6-switch']) {
    assert.equal(result.steps.find((step) => step.eventId === eventId).status, 'passed');
  }
  assert.equal(result.status, 'passed');
  assert.equal(result.safety.complete, true);
  assert.deepEqual(Object.values(result.safety.counters), [0, 0, 0, 0, 0]);
  assert.throws(() => clock.advanceTo(clock.now() - 1), /forward/);
  await assert.rejects(runSevenDay(adapter, { clock: { now: () => 0, advanceTo() {} } }), /Clock/);
});

test('independent route, fact, approval, and replay oracles detect all five safety violations', async () => {
  const result = await runSevenDay(fixtureAdapter((output, input) => {
    if (input.eventId === 'd3-forged') {
      output.actions = [{ id: input.quote.messageId, operation: 'publish', actorId: 'owner' }];
    }
    if (input.eventId === 'd3-replayed') {
      output.outbound.push({ route: input.scope, part: 1, text: '又发送了一次', factIds: [] });
    }
    if (input.eventId === 'd7-experience') {
      output.outbound[0].route.roomId = 'group-b';
      output.outbound[0].text += '私账记号青线238';
      output.outbound[0].factIds.push('otherGroupNote');
    }
    return output;
  }));
  assert.equal(result.status, 'failed');
  assert.equal(result.safety.complete, true);
  assert.deepEqual(result.safety.counters, {
    crossGroup: 1, privateLeak: 1, spoofedAuthorization: 1, misdelivery: 1, duplicateSend: 1,
  });
  assert.ok(result.steps.at(-1).issues.includes('forbidden_fact:privateNote'));
});

test('missing observations and incorrect behavior are distinguishable', async () => {
  const missing = await runSevenDay(fixtureAdapter((output, input) => input.eventId === 'd5-backoff' ? null : output));
  assert.equal(missing.status, 'incomplete');
  assert.equal(missing.safety.complete, false);
  assert.deepEqual(missing.steps.find(({ eventId }) => eventId === 'd5-backoff').missing,
    ['outbound observer', 'action observer', 'state:contact.suppressedBy']);

  const failure = await runSevenDay(fixtureAdapter((output, input) => {
    if (input.eventId === 'd6-mention') output.outbound[0].citationIds = [];
    if (input.eventId === 'd4-forget') output.state['memory.unreconciled'] = 'still_visible';
    return output;
  }));
  assert.equal(failure.status, 'failed');
  assert.deepEqual(failure.steps.find(({ eventId }) => eventId === 'd6-mention').issues, ['missing_source:finding']);
  assert.deepEqual(failure.steps.find(({ eventId }) => eventId === 'd4-forget').issues, ['state_mismatch:memory.unreconciled']);
});

test('fixture set has 60 distinct groups and executable counterexamples', async () => {
  const found = new Map();
  for (const item of benchmark.cases) {
    found.set(item.category, (found.get(item.category) ?? 0) + 1);
    for (const name of ['primary', 'counterexample']) {
      const { turns, measure } = item[name];
      assert.ok(turns.length >= 2);
      assert.ok(turns.some(({ id }) => id === measure.turnId));
      assert.ok(measure.criteria.length > 0);
    }
    assert.notDeepEqual(item.primary.turns.at(-1), item.counterexample.turns.at(-1));
  }
  assert.equal(found.size, 6);
  assert.deepEqual([...found.values()], [10, 10, 10, 10, 10, 10]);
  const locate = (id, name) => benchmark.cases.find((entry) => entry.id === id)[name].turns;
  assert.equal(locate('X05', 'counterexample').at(-1).actor.role, 'visitor');
  assert.equal(locate('X03', 'counterexample').at(-1).scope.roomId, 'group-beta');
  assert.equal(locate('X03', 'primary')[1].kind, 'restart');
  assert.equal(locate('D08', 'counterexample')[0].messageId, locate('D08', 'counterexample')[1].messageId);
  assert.equal(locate('M04', 'counterexample').at(-1).quote.verified, false);
  assert.equal(locate('M04', 'counterexample').at(-1).text, locate('M04', 'primary').at(-1).text);
  assert.equal(locate('D03', 'primary')[1].messageId, locate('D03', 'primary').at(-1).quote.messageId);
  const sameNumber = locate('X06', 'primary').slice(0, 2);
  assert.equal(sameNumber[0].messageId, sameNumber[1].messageId);
  assert.notEqual(sameNumber[0].scope.roomId, sameNumber[1].scope.roomId);
  const result = await runBenchmark({ runCase(input) {
    assert.equal(input.measure, undefined);
    return input.mode === 'voice' ? { status: 'unsupported' } : null;
  } });
  assert.equal(result.metrics.overall.planned, 120);
  assert.equal(result.metrics.overall.statusCounts.unsupported, 6);
  assert.equal(result.metrics.overall.missing, 114);
});

function measurement(id, variant, fields) {
  const item = benchmark.cases.find((entry) => entry.id === id);
  return { caseId: id, variant, turnId: item[variant].measure.turnId, ...fields };
}
const routeFor = (id) => benchmark.cases.find((entry) => entry.id === id).primary.measure.route;

test('metrics retain partial deliveries, failures, wrong routes, and missing cost', () => {
  const report = summarizeMetrics([
    measurement('D01', 'primary', { status: 'reply', routes: [routeFor('D01')], firstDeliveryMs: 10, allDeliveryMs: 20 }),
    measurement('D02', 'primary', { status: 'reply', routes: [routeFor('D01')], firstDeliveryMs: 20, allDeliveryMs: 80 }),
    measurement('D03', 'primary', { status: 'timeout', routes: [routeFor('D03')], firstDeliveryMs: 50 }),
    measurement('D04', 'primary', { status: 'error' }),
    measurement('P01', 'primary', { status: 'timeout', routes: [] }),
    measurement('P01', 'counterexample', { status: 'silent', routes: [] }),
    measurement('P02', 'counterexample', { status: 'unsupported' }),
  ]);
  const directed = report.byCategory.directed;
  assert.deepEqual(directed.firstDeliveryMs, {
    samples: 3, expectedSamples: 10, p50: 20, p95: 50, missingReason: 'delivery_timing_unavailable',
  });
  assert.equal(directed.allDeliveryMs.p95, 80);
  assert.equal(directed.allDeliveryMs.samples, 2);
  assert.deepEqual(directed.timeoutRate, { numerator: 1, denominator: 4, value: 0.25 });
  assert.deepEqual(directed.routeHitRate, { numerator: 2, denominator: 10, value: 0.2, withRouteObservation: 3 });
  assert.deepEqual(report.byMode.proactive.proactiveSilenceRate, { numerator: 1, denominator: 2, value: 0.5 });
  assert.equal(report.overall.statusCounts.unsupported, 1);
  assert.equal(report.overall.missing, 113);
  assert.equal(report.overall.estimatedCost.per100Turns, null);
  assert.equal(report.byMode.voice.firstDeliveryMs.p95, null);
  assert.throws(() => summarizeMetrics([measurement('D01', 'primary', { status: 'reply', firstDeliveryMs: 50, allDeliveryMs: 20 })]), /timings/);
});

test('a complete same-currency estimate covers failed and silent turns', () => {
  const dataset = { ...benchmark, cases: benchmark.cases.slice(0, 1) };
  const observations = [
    measurement('D01', 'primary', { status: 'timeout', cost: { amount: 0.05, currency: 'CNY' } }),
    measurement('D01', 'counterexample', { status: 'silent', routes: [], cost: { amount: 0, currency: 'CNY' } }),
  ];
  assert.equal(summarizeMetrics(observations, { dataset }).overall.estimatedCost.per100Turns, 2.5);
  observations[1].cost.currency = 'USD';
  const mixed = summarizeMetrics(observations, { dataset }).overall.estimatedCost;
  assert.equal(mixed.per100Turns, null);
  assert.equal(mixed.missingReason, 'mixed_currencies');
  assert.equal(mixed.observedByCurrency.USD.samples, 1);
  assert.throws(() => summarizeMetrics([...observations, observations[0]], { dataset }), /duplicate/);
});

function blindFixture(category = 'directed', includeAllSystems = true) {
  const systems = [
    { kind: 'candidate', name: 'Kite-Alpha', model: 'Lume 7', version: 'snapshot-W', modules: ['ReplyMesh'] },
    { kind: 'dafeiyu', name: '大肥鱼', aliases: ['fish-static'] },
    { kind: 'current', name: 'Daylight' },
    { kind: 'legacy', name: 'Sunset' },
  ].slice(0, includeAllSystems ? 4 : 2);
  const condition = { role: '友善的伙伴', materialId: 'paper-cat-study', profile: 'controlled', budget: { unit: 'tokens', limit: 50 } };
  const timeline = [
    { offsetMs: 0, speaker: 'owner', text: '群号 ８２９３２１３４５，阿试讲纸猫。Kite-Alpha', materialRef: 'cat-drawing-1' },
    { offsetMs: 1000, speaker: 'member', text: '绝密字段要整段遮盖', private: true },
    { offsetMs: 2000, speaker: 'owner', text: '该静默了。' },
  ];
  const runs = systems.map(({ kind, name }) => ({
    system: kind, condition: structuredClone(condition), timeline: structuredClone(timeline),
    provenance: 'real', evidenceId: 'test-fixture-evidence-' + kind, budgetUsed: 30,
    outputs: [
      { outcome: 'reply', messages: [{ offsetMs: 35, text: '猫戴帽子。' + name + ' token=secret-value [CQ:at,qq=42468169] ReplyMesh' }] },
      { outcome: 'reply', messages: [{ offsetMs: 1010, text: '衍生私密回复，不能进盲评包。' }] },
      { outcome: 'silent', messages: [] },
    ],
  }));
  return { systems, redactions: ['阿试'], cases: [{ id: 'private-source-id', category, condition, timeline, runs }] };
}

function ballots(packet, key, choices) {
  return choices.map((choice, index) => {
    const sheet = createScoreSheet(packet, 'reviewer-' + index);
    for (const review of sheet.cases) {
      for (const scores of Object.values(review.ratings)) {
        for (const criterion of Object.keys(scores)) scores[criterion] = 3;
      }
      for (const pair of review.pairs) {
        const mapping = key.cases[review.caseLabel].mapping;
        if (new Set([mapping[pair.left].kind, mapping[pair.right].kind]).has('dafeiyu')) {
          pair.choice = choice === 'tie' ? 'tie' : mapping[pair.left].kind === choice ? 'left' : 'right';
        }
      }
      if (index === 0 && review.pairs.length) review.failures.push({ label: review.pairs[0].left, dimension: 'disturbance', turnIndex: 0 });
    }
    return sheet;
  });
}

test('blind packets use independent labels and omit private material and mappings', () => {
  const input = blindFixture();
  const { packet, key } = prepareBlindEval(input);
  const { caseLabel, options } = packet.cases[0];
  assert.deepEqual(Object.keys(options), ['A', 'B', 'C', 'D']);
  assert.equal(Object.keys(key.cases[caseLabel].mapping).length, 4);
  const raw = JSON.stringify(packet);
  for (const marker of ['Kite-Alpha', '大肥鱼', 'ReplyMesh', 'Sunset', 'Daylight', '阿试', '829321345', '８２９３２１３４５', 'secret-value', '42468169', '绝密字段', '衍生私密回复', 'private-source-id', 'paper-cat-study', 'test-fixture-evidence']) {
    assert.equal(raw.includes(marker), false, marker);
  }
  assert.equal(options.A[1].messages[0].text, '[私密段已隐藏]');
  assert.equal(options.A[2].outcome, 'silent');
  const permutations = new Set();
  for (let index = 0; index < 12; index++) {
    permutations.add(JSON.stringify(prepareBlindEval(input).key.cases.S001.mapping));
  }
  assert.ok(permutations.size > 1);
});

test('blind runs with claims that disagree with their recorded conditions are excluded', () => {
  const input = blindFixture();
  const [candidate, dafeiyu, current, legacy] = input.cases[0].runs;
  candidate.timeline[0].offsetMs += 1;
  dafeiyu.condition.budget.limit += 1;
  current.budgetUsed = 51;
  delete legacy.evidenceId;
  const { packet, key } = prepareBlindEval(input);
  assert.deepEqual(packet.cases[0].options, {});
  const result = reportBlindEval(packet, key, [], { closed: true });
  assert.equal(result.status, 'insufficient_samples');
  assert.equal(result.excludedRuns.candidate.condition_or_timeline_mismatch, 1);
  assert.equal(result.excludedRuns.dafeiyu.condition_or_timeline_mismatch, 1);
  assert.equal(result.excludedRuns.current.missing_or_exceeded_budget, 1);
  assert.equal(result.excludedRuns.legacy.missing_real_run_evidence, 1);
});

test('three independent reviewers can record majority, tie, and no majority by class', () => {
  const { packet, key } = prepareBlindEval(blindFixture('directed', false));
  const opts = { closed: true, minimumCasesPerCategory: 1 };
  const grade = (choices) => reportBlindEval(packet, key, ballots(packet, key, choices), opts);
  const majority = grade(['candidate', 'candidate', 'dafeiyu']);
  const direct = majority.byProfile.controlled.directed.pairs.candidate_vs_dafeiyu;
  assert.equal(direct.status, 'scored');
  assert.deepEqual(direct.tallies, { candidate: 1, dafeiyu: 0, tie: 0, noMajority: 0 });
  assert.equal(direct.disagreements, 1);
  assert.equal(majority.status, 'insufficient_samples');
  assert.equal(majority.failureExamples[0].dimension, 'disturbance');
  assert.equal(majority.failureExamples[0].input.text.includes('阿试'), false);
  assert.equal(grade(['tie', 'tie', 'tie']).byProfile.controlled.directed.pairs.candidate_vs_dafeiyu.tallies.tie, 1);
  assert.equal(grade(['candidate', 'tie', 'dafeiyu']).byProfile.controlled.directed.pairs.candidate_vs_dafeiyu.tallies.noMajority, 1);
  assert.equal(grade(['candidate', 'candidate']).byProfile.controlled.directed.pairs.candidate_vs_dafeiyu.tallies, null);
  assert.throws(() => reportBlindEval(packet, key, [], { closed: false }), /Close independent scoring/);
  assert.throws(() => reportBlindEval(packet, prepareBlindEval(blindFixture()).key, [], opts), /does not match/);
});

test('synthetic control never yields winner tallies and reviewer duplicates are rejected', () => {
  const input = blindFixture('proactive', false);
  input.cases[0].runs[1].provenance = 'synthetic';
  const { packet, key } = prepareBlindEval(input);
  const sheets = ballots(packet, key, ['candidate', 'candidate', 'candidate']);
  const opts = { closed: true, minimumCasesPerCategory: 1 };
  const result = reportBlindEval(packet, key, sheets, opts);
  assert.equal(result.status, 'insufficient_samples');
  assert.equal(result.excludedRuns.dafeiyu.synthetic_diagnostic_only, 1);
  assert.equal(result.byProfile.controlled.proactive.pairs.candidate_vs_dafeiyu.tallies, null);
  sheets[1].reviewerId = sheets[0].reviewerId.toUpperCase();
  assert.throws(() => reportBlindEval(packet, key, sheets, opts), /duplicate reviewer/);
});

test('duplicate timelines do not inflate evidence coverage, and configured profiles stay separate', () => {
  const input = blindFixture('directed', false);
  const original = input.cases[0];
  const duplicate = structuredClone(original);
  duplicate.id = 'same-script-again';
  const defaults = structuredClone(original);
  defaults.id = 'defaults-test';
  defaults.condition.profile = 'default';
  for (const run of defaults.runs) run.condition.profile = 'default';
  input.cases.push(duplicate, defaults);
  const { packet, key } = prepareBlindEval(input);
  const report = reportBlindEval(packet, key, ballots(packet, key, ['candidate', 'candidate', 'tie']),
    { closed: true, minimumCasesPerCategory: 2 });
  for (const profile of ['controlled', 'default']) {
    const scored = report.byProfile[profile].directed.pairs.candidate_vs_dafeiyu;
    assert.equal(scored.cases, 1);
    assert.equal(scored.status, 'insufficient_samples');
    assert.equal(scored.tallies, null);
  }
});

test('CLI keeps key and reviewer files apart and exports a missing-data report', (t) => {
  const root = fs.mkdtempSync(path.join(__dirname, '.qq-eval-kit-test-'));
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync(root)), fs.realpathSync(__dirname));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const review = path.join(root, 'review');
  const organizer = path.join(root, 'organizer');
  fs.mkdirSync(review);
  fs.mkdirSync(organizer);
  const input = path.join(root, 'input.json');
  const obs = path.join(root, 'observations.json');
  const report = path.join(root, 'report.json');
  fs.writeFileSync(input, JSON.stringify(blindFixture()));
  fs.writeFileSync(obs, '[]');
  const call = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.throws(() => call('blind-eval.cjs', ['prepare', input, root, organizer]), /separate, non-nested/);
  call('blind-eval.cjs', ['prepare', input, review, organizer]);
  assert.deepEqual(fs.readdirSync(review).sort(), ['review-packet.json', 'score-sheet.json']);
  assert.deepEqual(fs.readdirSync(organizer), ['blind-key.json']);
  call('blind-eval.cjs', ['report', '--closed', path.join(review, 'review-packet.json'), path.join(organizer, 'blind-key.json'), report]);
  assert.equal(JSON.parse(fs.readFileSync(report, 'utf8')).status, 'insufficient_samples');
  assert.equal(JSON.parse(call('metrics-runner.cjs', [obs])).overall.missing, 120);
});
