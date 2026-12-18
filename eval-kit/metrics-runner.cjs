'use strict';

const fs = require('node:fs');
const benchmark = require('./benchmark-60.json');

const VARIANTS = ['primary', 'counterexample'];
const MODES = ['mention', 'smart', 'media', 'voice', 'proactive'];
const STATUSES = ['reply', 'silent', 'timeout', 'error', 'unsupported'];
const ROUTE_FIELDS = ['bindingId', 'accountId', 'roomId', 'recipientId', 'replyToId'];
const keyFor = (caseId, variant, turnId) => JSON.stringify([caseId, variant, turnId]);
const validMs = (value) => Number.isFinite(value) && value >= 0;
const validRoute = (route) => ROUTE_FIELDS.every((field) => (
  field === 'replyToId' && route?.[field] === null
) || typeof route?.[field] === 'string' && route[field].length > 0);
const sameRoute = (actual, expected) => ROUTE_FIELDS.every((field) => actual[field] === expected[field]);

function collectTargets(dataset) {
  const targets = new Map();
  if (!Array.isArray(dataset?.cases) || !dataset.categories) throw new TypeError('Invalid benchmark dataset');
  const groups = new Set();
  for (const item of dataset.cases) {
    if (!item?.id || groups.has(item.id) || !Object.hasOwn(dataset.categories, item.category)) {
      throw new TypeError('Invalid or duplicate benchmark case');
    }
    groups.add(item.id);
    for (const variant of VARIANTS) {
      const test = item[variant];
      if (!test?.measure || !Array.isArray(test.turns) || test.turns.length < 2) {
        throw new TypeError('Each benchmark variant needs multiple turns and a measure');
      }
      const { mode, turnId, route, outcome } = test.measure;
      const ids = new Set();
      let previous = 0;
      for (const turn of test.turns) {
        if (!turn?.id || ids.has(turn.id) || !validMs(turn.offsetMs) || turn.offsetMs < previous) {
          throw new TypeError('Invalid or unordered benchmark turn');
        }
        ids.add(turn.id);
        previous = turn.offsetMs;
      }
      if (!ids.has(turnId) || !MODES.includes(mode) || !['reply', 'silent'].includes(outcome)
        || (outcome === 'reply' ? !validRoute(route) : route !== null)) {
        throw new TypeError('Invalid benchmark measure');
      }
      targets.set(keyFor(item.id, variant, turnId), { caseId: item.id, category: item.category, variant, ...test.measure, turns: test.turns });
    }
  }
  return targets;
}

function validCost(cost) {
  return Number.isFinite(cost?.amount) && cost.amount >= 0 && /^[A-Z]{3}$/.test(cost.currency);
}

function indexRecords(records, targets) {
  if (!Array.isArray(records)) throw new TypeError('records must be an array');
  const indexed = new Map();
  for (const record of records) {
    const key = keyFor(record?.caseId, record?.variant, record?.turnId);
    if (!targets.has(key) || indexed.has(key) || !STATUSES.includes(record.status)) {
      throw new TypeError('Unknown, duplicate, or invalid observation');
    }
    if (record.routes != null && (!Array.isArray(record.routes) || !record.routes.every(validRoute)
      || (record.status === 'silent' && record.routes.length)
      || (record.status === 'reply' && !record.routes.length))) {
      throw new TypeError('Invalid observed routes');
    }
    const { firstDeliveryMs: first, allDeliveryMs: all } = record;
    if ([first, all].some((time) => time != null && !validMs(time))
      || (first != null && all != null && first > all)
      || (first != null && ['silent', 'unsupported'].includes(record.status))
      || (all != null && record.status !== 'reply')) {
      throw new TypeError('Invalid observed delivery timings');
    }
    if (record.routes?.length === 0 && first != null) throw new TypeError('A delivery needs a nonempty observed route');
    if (record.cost != null && !validCost(record.cost)) throw new TypeError('Invalid observed cost');
    indexed.set(key, record);
  }
  return indexed;
}

function percentiles(values, expectedSamples) {
  const ordered = values.toSorted((left, right) => left - right);
  const n = ordered.length;
  const at = (fraction) => n ? ordered[Math.ceil(n * fraction) - 1] : null;
  return {
    samples: n, expectedSamples, p50: at(0.5), p95: at(0.95),
    missingReason: n < expectedSamples ? 'delivery_timing_unavailable' : n ? null : 'no_delivery_observations',
  };
}

function ratio(numerator, denominator) {
  return { numerator, denominator, value: denominator ? numerator / denominator : null };
}

function estimateCost(records, planned) {
  const costs = records.map((record) => record.cost).filter(Boolean);
  const byCurrency = new Map();
  for (const cost of costs) {
    const sum = byCurrency.get(cost.currency) ?? { subtotal: 0, samples: 0 };
    sum.subtotal += cost.amount;
    sum.samples += 1;
    byCurrency.set(cost.currency, sum);
  }
  const complete = planned > 0 && costs.length === planned && byCurrency.size === 1;
  const [currency, total] = byCurrency.entries().next().value ?? [];
  return {
    per100Turns: complete ? total.subtotal / planned * 100 : null,
    currency: complete ? currency : null,
    samples: costs.length,
    missingReason: !planned ? 'no_planned_turns' : byCurrency.size > 1 ? 'mixed_currencies'
      : !complete ? 'cost_observations_missing' : null,
    observedByCurrency: Object.fromEntries(byCurrency),
  };
}

function summarizeRows(rows) {
  const observed = rows.filter(({ record }) => record).map(({ record }) => record);
  const executed = observed.filter(({ status }) => status !== 'unsupported');
  const proactive = rows.filter(({ target, record }) => target.mode === 'proactive' && record && record.status !== 'unsupported');
  const expectedReplies = rows.filter(({ target }) => target.outcome === 'reply');
  const deliverySampleRows = rows.filter(({ target, record }) => target.outcome === 'reply'
    || record?.status === 'reply' || record?.routes?.length || record?.firstDeliveryMs != null);
  const routeAssessable = expectedReplies.filter(({ record }) => record
    && (record.routes != null || record.status === 'silent'));
  const routeHits = routeAssessable.filter(({ target, record }) => record.routes?.length
    && record.routes.every((route) => sameRoute(route, target.route))).length;
  const statusCounts = Object.fromEntries(STATUSES.map((status) => [status, observed.filter((row) => row.status === status).length]));
  const silentExpected = rows.filter(({ target }) => target.outcome === 'silent');
  return {
    planned: rows.length, observed: observed.length, missing: rows.length - observed.length,
    executed: executed.length, statusCounts,
    firstDeliveryMs: percentiles(deliverySampleRows.flatMap(({ record }) => record?.firstDeliveryMs ?? []), deliverySampleRows.length),
    allDeliveryMs: percentiles(deliverySampleRows.flatMap(({ record }) => record?.allDeliveryMs ?? []), deliverySampleRows.length),
    timeoutRate: ratio(statusCounts.timeout, executed.length),
    proactiveSilenceRate: ratio(proactive.filter(({ record }) => record.status === 'silent').length, proactive.length),
    routeHitRate: { ...ratio(routeHits, expectedReplies.length), withRouteObservation: routeAssessable.length },
    expectedSilenceRate: ratio(silentExpected.filter(({ record }) => record?.status === 'silent' && record.routes?.length === 0).length, silentExpected.length),
    estimatedCost: estimateCost(observed, rows.length),
  };
}

function summarizeMetrics(records, { dataset = benchmark, provenance = 'unspecified' } = {}) {
  const targets = collectTargets(dataset);
  const index = indexRecords(records, targets);
  const rows = Array.from(targets, ([key, target]) => ({ target, record: index.get(key) }));
  return {
    provenance, datasetProvenance: dataset.provenance, groups: dataset.cases.length,
    overall: summarizeRows(rows),
    byCategory: Object.fromEntries(Object.keys(dataset.categories).map((category) => [
      category, summarizeRows(rows.filter(({ target }) => target.category === category)),
    ])),
    byMode: Object.fromEntries(MODES.map((mode) => [
      mode, summarizeRows(rows.filter(({ target }) => target.mode === mode)),
    ])),
    turns: rows.map(({ target, record }) => ({
      caseId: target.caseId, variant: target.variant, turnId: target.turnId,
      status: record?.status ?? 'missing',
      route: record?.routes == null ? 'missing' : target.route
        ? (record.routes.length && record.routes.every((route) => sameRoute(route, target.route)) ? 'match' : 'miss')
        : (record.routes.length ? 'unexpected_send' : record.status === 'silent' ? 'expected_silence' : 'no_observed_send'),
    })),
  };
}

async function runBenchmark(adapter, { dataset = benchmark, provenance = 'offline_adapter' } = {}) {
  if (typeof adapter?.runCase !== 'function') throw new TypeError('An offline adapter.runCase is required');
  const records = [];
  for (const { caseId, variant, turnId, mode, turns } of collectTargets(dataset).values()) {
    let observed;
    try {
      observed = await adapter.runCase(structuredClone({ caseId, variant, turnId, mode, turns }));
    } catch {
      observed = { status: 'error' };
    }
    if (observed != null) records.push({ ...observed, caseId, variant, turnId });
  }
  return { records, metrics: summarizeMetrics(records, { dataset, provenance }) };
}

module.exports = { runBenchmark, summarizeMetrics };

if (require.main === module) {
  try {
    const [inputFile, outputFile] = process.argv.slice(2);
    if (!inputFile) throw new Error('Usage: node metrics-runner.cjs observations.json [metrics.json]');
    const input = JSON.parse(fs.readFileSync(inputFile, 'utf8'));
    const report = summarizeMetrics(input.records ?? input, { provenance: input.provenance });
    const json = JSON.stringify(report, null, 2) + '\n';
    if (outputFile) fs.writeFileSync(outputFile, json, { flag: 'wx' });
    else process.stdout.write(json);
  } catch (error) {
    process.stderr.write(error.message + '\n');
    process.exitCode = 1;
  }
}
