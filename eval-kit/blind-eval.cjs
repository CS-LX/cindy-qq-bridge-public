'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomInt, randomUUID } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { categories } = require('./benchmark-60.json');

const SYSTEMS = ['legacy', 'current', 'candidate', 'dafeiyu'];
const DIMENSIONS = {
  addressee: '接话对象', timing: '时机', emotion: '情绪分寸',
  continuity: '连续性', reliability: '事实可靠', disturbance: '打扰程度',
};
const DIMENSION_KEYS = Object.keys(DIMENSIONS);
const MIN_REVIEWERS = 3;
const DEFAULT_CASES_PER_CATEGORY = 10;
const PROFILE = ['controlled', 'default'];
const SPEAKERS = ['owner', 'member', 'visitor', 'system'];
const PAIR_CHOICES = ['left', 'right', 'tie', 'abstain'];
const textPresent = (value) => typeof value === 'string' && value.trim().length > 0;
const validOffset = (value) => Number.isSafeInteger(value) && value >= 0;
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function shuffle(entries) {
  const shuffled = [...entries];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function redactFactory(input, systems) {
  const values = input.redactions ?? [];
  if (!Array.isArray(values) || values.some((value) => !textPresent(value))) throw new TypeError('Invalid redactions list');
  const terms = new Set(['大肥鱼', 'Dafeiyu', '大肥魚', ...values]);
  for (const system of systems.values()) {
    for (const key of ['aliases', 'sensitiveValues', 'modules']) {
      const list = system[key] ?? [];
      if (!Array.isArray(list) || list.some((term) => !textPresent(term))) throw new TypeError('Invalid system metadata list');
      for (const term of list) terms.add(term);
    }
    for (const term of [system.name, system.version, system.model]) if (textPresent(term)) terms.add(term);
  }
  const escaped = [...terms].map((term) => term.normalize('NFKC'))
    .toSorted((a, b) => b.length - a.length).map((term) => RegExp.escape(term));
  const knownText = new RegExp(escaped.join('|'), 'giu');
  return (value) => value.normalize('NFKC')
    .replace(/\[CQ:[^\]\r\n]*\]/giu, '[QQ标记已隐藏]')
    .replace(/https?:\/\/[^\s<>]+|www\.[^\s<>]+/giu, '[链接已隐藏]')
    .replace(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/giu, '[邮箱已隐藏]')
    .replace(/\b(?:bearer\s+|(?:token|api[_-]?key|password|secret)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s，,；;]+)/giu, '[敏感值已隐藏]')
    .replace(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/giu, '[编号已隐藏]')
    .replace(/\p{Nd}(?:[\s\p{Pd}.,]*\p{Nd}){4,}/gu, '[编号已隐藏]')
    .replace(/(?:[a-z]:[\\/]|\\\\)[^\s<>]+|\/(?:home|Users|var|tmp)\/[^\s<>]+/giu, '[路径已隐藏]')
    .replace(knownText, '[已脱敏]');
}

function displayText(value, redact, hidden = false) {
  if (hidden || value.private || /(?:\[private\]|\[私密\]|<private(?:\s|>))/iu.test(value.text)) return '[私密段已隐藏]';
  return redact(value.text);
}

function conditionFor(condition) {
  if (!textPresent(condition?.role) || !textPresent(condition?.materialId)
    || !textPresent(condition?.budget?.unit)
    || !Number.isFinite(condition.budget.limit) || condition.budget.limit <= 0
    || !PROFILE.includes(condition.profile)) throw new TypeError('Invalid comparison condition');
  return {
    role: condition.role,
    materialId: condition.materialId,
    budget: { unit: condition.budget.unit, limit: condition.budget.limit },
    profile: condition.profile,
  };
}

function normalizeInputs(timeline) {
  if (!Array.isArray(timeline) || !timeline.length) throw new TypeError('Missing scenario timeline');
  let prior = 0;
  return timeline.map((item) => {
    if (!validOffset(item?.offsetMs) || item.offsetMs < prior
      || !SPEAKERS.includes(item.speaker) || typeof item.text !== 'string'
      || (item.private != null && typeof item.private !== 'boolean')
      || (item.materialRef != null && !textPresent(item.materialRef))) throw new TypeError('Invalid timeline entry');
    prior = item.offsetMs;
    return {
      offsetMs: item.offsetMs, speaker: item.speaker, text: item.text,
      private: item.private === true, materialRef: item.materialRef ?? null,
    };
  });
}

function collectOutputs(outputs, timeline, redact) {
  if (!Array.isArray(outputs) || outputs.length !== timeline.length) {
    throw new TypeError('Every timeline turn needs an observed output or explicit silence');
  }
  return outputs.map((turn, index) => {
    if (turn?.outcome === 'silent') {
      if (!Array.isArray(turn.messages) || turn.messages.length) throw new TypeError('Invalid silence observation');
      return { outcome: 'silent', messages: [] };
    }
    if (turn?.outcome !== 'reply' || !Array.isArray(turn.messages) || !turn.messages.length) {
      throw new TypeError('Missing reply or silence observation');
    }
    let prior = timeline[index].offsetMs;
    const messages = turn.messages.map((message) => {
      if (typeof message?.text !== 'string' || !validOffset(message.offsetMs) || message.offsetMs < prior
        || (message.private != null && typeof message.private !== 'boolean')) throw new TypeError('Invalid reply observation');
      prior = message.offsetMs;
      return { offsetMs: message.offsetMs, text: displayText(message, redact,
        timeline[index].private || /(?:\[private\]|\[私密\]|<private(?:\s|>))/iu.test(timeline[index].text)) };
    });
    return { outcome: 'reply', messages };
  });
}

function checkRun(run, condition, timeline, redact) {
  if (!run) return { issue: 'missing_run' };
  let runCondition;
  let runInputs;
  try {
    runCondition = conditionFor(run.condition);
    runInputs = normalizeInputs(run.timeline);
  } catch {
    return { issue: 'missing_or_invalid_conditions' };
  }
  if (!isDeepStrictEqual(runCondition, condition) || !isDeepStrictEqual(runInputs, timeline)) {
    return { issue: 'condition_or_timeline_mismatch' };
  }
  if (!['real', 'synthetic'].includes(run.provenance)) return { issue: 'missing_provenance' };
  if (run.provenance === 'real' && !textPresent(run.evidenceId)) return { issue: 'missing_real_run_evidence' };
  if (!Number.isFinite(run.budgetUsed) || run.budgetUsed < 0 || run.budgetUsed > condition.budget.limit) {
    return { issue: 'missing_or_exceeded_budget' };
  }
  try {
    return {
      provenance: run.provenance, evidenceId: run.evidenceId ?? null, budgetUsed: run.budgetUsed,
      outputs: collectOutputs(run.outputs, timeline, redact),
    };
  } catch {
    return { issue: 'incomplete_observations' };
  }
}

function pairs(labels) {
  return labels.flatMap((left, index) => labels.slice(index + 1).map((right) => ({ left, right })));
}

function prepareBlindEval(input) {
  if (!Array.isArray(input?.systems) || !Array.isArray(input.cases)) throw new TypeError('systems and cases are required');
  const systems = new Map();
  for (const system of input.systems) {
    if (!SYSTEMS.includes(system?.kind) || systems.has(system.kind) || !textPresent(system.name)) {
      throw new TypeError('Invalid or duplicate system kind');
    }
    systems.set(system.kind, system);
  }
  const redact = redactFactory(input, systems);
  const evaluationId = randomUUID();
  const packet = { version: 1, evaluationId, dimensions: DIMENSIONS, cases: [] };
  const key = {
    version: 1, evaluationId, cases: {},
    systems: Object.fromEntries([...systems].map(([kind, system]) => [kind, {
      name: system.name, version: system.version ?? null, model: system.model ?? null, modules: system.modules ?? [],
    }])),
  };
  const ids = new Set();
  const entries = input.cases.map((test) => {
    if (!textPresent(test?.id) || ids.has(test.id) || !Object.hasOwn(categories, test.category)
      || !Array.isArray(test.runs)) throw new TypeError('Invalid or duplicate blind evaluation case');
    ids.add(test.id);
    const condition = conditionFor(test.condition);
    const timeline = normalizeInputs(test.timeline);
    const runs = new Map();
    for (const run of test.runs) {
      if (!systems.has(run?.system) || runs.has(run.system)) throw new TypeError('Unknown or duplicate system run');
      runs.set(run.system, run);
    }
    return { test, condition, timeline, runs };
  });

  for (const [index, { test, condition, timeline, runs }] of shuffle(entries).entries()) {
    const caseLabel = 'S' + String(index + 1).padStart(3, '0');
    const issues = {};
    const valid = [];
    for (const kind of SYSTEMS) {
      if (!systems.has(kind)) {
        issues[kind] = 'system_unavailable';
        continue;
      }
      const result = checkRun(runs.get(kind), condition, timeline, redact);
      if (result.issue) issues[kind] = result.issue;
      else {
        if (result.provenance === 'synthetic') issues[kind] = 'synthetic_diagnostic_only';
        valid.push({ kind, ...result });
      }
    }
    const options = {};
    const mapping = {};
    for (const [position, scripted] of shuffle(valid).entries()) {
      const label = String.fromCharCode(65 + position);
      options[label] = scripted.outputs;
      mapping[label] = {
        kind: scripted.kind, provenance: scripted.provenance,
        evidenceId: scripted.evidenceId, budgetUsed: scripted.budgetUsed,
      };
    }
    key.cases[caseLabel] = {
      sourceCaseId: test.id, category: test.category, profile: condition.profile,
      budget: condition.budget, conditionDigest: hash(condition), timelineDigest: hash(timeline), issues, mapping,
    };
    packet.cases.push({
      caseLabel, category: test.category, profile: condition.profile,
      timeline: timeline.map((line) => ({
        offsetMs: line.offsetMs, speaker: line.speaker, text: displayText(line, redact),
      })),
      options,
    });
  }
  key.packetDigest = hash(packet);
  return { packet, key };
}

function createScoreSheet(packet, reviewerId = '') {
  return {
    evaluationId: packet.evaluationId, reviewerId,
    cases: packet.cases.map(({ caseLabel, options }) => {
      const labels = Object.keys(options);
      return {
        caseLabel,
        ratings: Object.fromEntries(labels.map((label) => [
          label, Object.fromEntries(DIMENSION_KEYS.map((dimension) => [dimension, null])),
        ])),
        pairs: pairs(labels).map(({ left, right }) => ({ left, right, choice: null })),
        failures: [],
      };
    }),
  };
}

function validRating(value) {
  return Number.isInteger(value) && value >= 1 && value <= 5;
}

function indexSheets(packet, sheets) {
  if (!Array.isArray(sheets)) throw new TypeError('Score sheets must be an array');
  const reviewers = new Set();
  const knownCases = new Map(packet.cases.map((test) => [test.caseLabel, test]));
  const results = new Map();
  for (const sheet of sheets) {
    const reviewerId = textPresent(sheet?.reviewerId) && sheet.reviewerId.trim().normalize('NFKC').toLowerCase();
    if (sheet?.evaluationId !== packet.evaluationId || !reviewerId
      || reviewers.has(reviewerId) || !Array.isArray(sheet.cases)) {
      throw new TypeError('Invalid or duplicate reviewer');
    }
    reviewers.add(reviewerId);
    const reviewedCases = new Set();
    for (const review of sheet.cases) {
      const test = knownCases.get(review?.caseLabel);
      if (!test || !review.ratings || !Array.isArray(review.pairs) || !Array.isArray(review.failures)
        || reviewedCases.has(review.caseLabel)) throw new TypeError('Invalid or duplicate reviewed case');
      reviewedCases.add(review.caseLabel);
      const allLabels = Object.keys(test.options);
      const scored = new Set();
      for (const [label, scores] of Object.entries(review.ratings)) {
        if (!allLabels.includes(label) || !scores || Object.keys(scores).some((key) => !DIMENSION_KEYS.includes(key))
          || Object.values(scores).some((value) => value != null && !validRating(value))) throw new TypeError('Invalid dimension ratings');
        if (DIMENSION_KEYS.every((dimension) => validRating(scores[dimension]))) scored.add(label);
      }
      const allowedPairs = new Set(pairs(allLabels).map(({ left, right }) => left + right));
      const votes = new Map();
      for (const { left, right, choice } of review.pairs) {
        const pair = left + right;
        if (!allowedPairs.delete(pair) || (choice != null && !PAIR_CHOICES.includes(choice))) throw new TypeError('Invalid or duplicate pair vote');
        if (choice == null || choice === 'abstain') continue;
        if (!scored.has(left) || !scored.has(right)) throw new TypeError('A pair vote requires all dimension ratings on both sides');
        votes.set(pair, choice === 'tie' ? 'tie' : choice === 'left' ? left : right);
      }
      for (const failure of review.failures) {
        if (!allLabels.includes(failure?.label) || !DIMENSION_KEYS.includes(failure.dimension)
          || !Number.isSafeInteger(failure.turnIndex) || failure.turnIndex < 0
          || failure.turnIndex >= test.timeline.length) throw new TypeError('Invalid failure example');
      }
      if (!results.has(review.caseLabel)) results.set(review.caseLabel, []);
      results.get(review.caseLabel).push({ votes, failures: review.failures });
    }
  }
  return { reviewers: reviewers.size, results };
}

function reportBlindEval(packet, key, sheets, { closed = false, minimumCasesPerCategory = DEFAULT_CASES_PER_CATEGORY } = {}) {
  if (closed !== true) throw new Error('Close independent scoring before revealing the blind key');
  if (!packet?.evaluationId || packet.evaluationId !== key?.evaluationId || hash(packet) !== key.packetDigest) {
    throw new Error('The blind key does not match this review packet');
  }
  if (!Number.isSafeInteger(minimumCasesPerCategory) || minimumCasesPerCategory < 1) throw new TypeError('Invalid sample threshold');
  const { reviewers, results } = indexSheets(packet, sheets);
  const report = {
    evaluationId: packet.evaluationId, reviewers, minimumReviewers: MIN_REVIEWERS, minimumCasesPerCategory,
    byProfile: {}, excludedRuns: {}, failureExamples: [],
  };
  for (const profile of PROFILE) {
    report.byProfile[profile] = Object.fromEntries(Object.keys(categories).map((category) => [
      category, {
        pairs: Object.fromEntries(pairs(SYSTEMS).map(({ left, right }) => [
          left + '_vs_' + right, { status: 'insufficient_samples', cases: 0, disagreements: 0, tallies: null },
        ])),
      },
    ]));
  }
  const totals = new Map();
  const distinctSamples = new Map();
  const knownExamples = new Set();
  for (const test of packet.cases) {
    const hidden = key.cases[test.caseLabel];
    const reviews = results.get(test.caseLabel) ?? [];
    for (const [system, issue] of Object.entries(hidden.issues)) {
      const exclusions = report.excludedRuns[system] ??= {};
      exclusions[issue] = (exclusions[issue] ?? 0) + 1;
    }
    for (const { left, right } of pairs(Object.keys(test.options))) {
      const a = hidden.mapping[left];
      const b = hidden.mapping[right];
      if (a.provenance !== 'real' || b.provenance !== 'real') continue;
      const byKind = [a.kind, b.kind].toSorted((x, y) => SYSTEMS.indexOf(x) - SYSTEMS.indexOf(y));
      const pairKey = byKind.join('_vs_');
      const bucket = report.byProfile[hidden.profile][hidden.category].pairs[pairKey];
      const votes = reviews.flatMap((review) => review.votes.get(left + right) ?? []);
      if (votes.length < MIN_REVIEWERS) continue;
      const sample = JSON.stringify([hidden.conditionDigest, hidden.timelineDigest]);
      const counted = distinctSamples.get(bucket) ?? new Set();
      if (counted.has(sample)) continue;
      counted.add(sample);
      distinctSamples.set(bucket, counted);
      const voteCounts = { [left]: 0, [right]: 0, tie: 0 };
      for (const vote of votes) voteCounts[vote] += 1;
      if (Object.values(voteCounts).filter(Boolean).length > 1) bucket.disagreements += 1;
      const majority = Object.keys(voteCounts).find((vote) => voteCounts[vote] > votes.length / 2);
      const winner = majority === undefined ? 'noMajority' : majority === 'tie' ? 'tie' : hidden.mapping[majority].kind;
      const tally = totals.get(bucket) ?? { [a.kind]: 0, [b.kind]: 0, tie: 0, noMajority: 0 };
      tally[winner] += 1;
      totals.set(bucket, tally);
      bucket.cases += 1;
    }
    for (const { failures } of reviews) {
      for (const { label, dimension, turnIndex } of failures) {
        const identity = JSON.stringify([test.caseLabel, label, dimension, turnIndex]);
        if (knownExamples.has(identity)) continue;
        knownExamples.add(identity);
        report.failureExamples.push({
          caseLabel: test.caseLabel, label, category: test.category, profile: test.profile,
          provenance: hidden.mapping[label].provenance, dimension, turnIndex,
          input: test.timeline[turnIndex], output: test.options[label][turnIndex],
        });
      }
    }
  }
  for (const [bucket, tally] of totals) {
    if (bucket.cases < minimumCasesPerCategory) continue;
    bucket.status = 'scored';
    bucket.tallies = tally;
  }
  report.status = Object.values(report.byProfile.controlled).every(({ pairs: comparisons }) =>
    comparisons.candidate_vs_dafeiyu.status === 'scored') ? 'scored' : 'insufficient_samples';
  return report;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function main(args) {
  if (args[0] === 'prepare' && args.length === 4) {
    const [, inputFile, reviewDir, organizerDir] = args;
    const reviewPath = fs.realpathSync(reviewDir);
    const organizerPath = fs.realpathSync(organizerDir);
    if ([path.relative(reviewPath, organizerPath), path.relative(organizerPath, reviewPath)].some((diff) =>
      diff === '' || !(diff === '..' || diff.startsWith('..' + path.sep) || path.isAbsolute(diff)))) {
      throw new Error('Use separate, non-nested review and organizer directories');
    }
    const { packet, key } = prepareBlindEval(readJson(inputFile));
    const destinations = [
      [path.join(organizerPath, 'blind-key.json'), key],
      [path.join(reviewPath, 'review-packet.json'), packet],
      [path.join(reviewPath, 'score-sheet.json'), createScoreSheet(packet)],
    ];
    if (destinations.some(([file]) => fs.existsSync(file))) throw new Error('An output file already exists');
    for (const [file, value] of destinations) writeJson(file, value);
    return;
  }
  if (args[0] === 'report' && args[1] === '--closed' && args.length >= 5) {
    const [, , packetFile, keyFile, outputFile, ...scores] = args;
    const report = reportBlindEval(readJson(packetFile), readJson(keyFile), scores.map(readJson), { closed: true });
    writeJson(outputFile, report);
    return;
  }
  throw new Error('Usage: node blind-eval.cjs prepare input.json review-directory organizer-directory\n'
    + '       node blind-eval.cjs report --closed review-packet.json blind-key.json report.json [score.json ...]');
}

module.exports = { prepareBlindEval, createScoreSheet, reportBlindEval };

if (require.main === module) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
