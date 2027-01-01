import { filterStreamlinedItems } from './eligibility.js';
import { compareStreamlinedPlans } from './scoring.js';
import { integer, streamlinedProgress } from './contract.js';
import { runStreamlinedSteps } from './scheduling.js';
import { planStreamlinedRoutesSteps, expandStreamlinedRoute } from './routes.js';

export function splitStreamlinedBatches(items, limit) {
  if (!integer(limit, 1, 1000)) throw Error('FC27_STREAMLINED_BATCH_LIMIT_UNKNOWN');
  // External copies need an empty Club version slot. Put Club copies first
  // and never materialize two copies of that version in the same batch.
  const ordered = items.slice().sort((a, b) => Number(['unassigned', 'transfer'].includes(a.pile))
    - Number(['unassigned', 'transfer'].includes(b.pile)));
  const batches = [], nextVersion = new Map();
  let open = 0;
  for (const item of ordered) {
    let index = ['unassigned', 'transfer'].includes(item.pile)
      ? Math.max(open, nextVersion.get(item.definitionId) ?? 0) : open;
    while (batches[index]?.length >= limit) index++;
    (batches[index] ??= []).push(item);
    nextVersion.set(item.definitionId, index + 1);
    while (batches[open]?.length >= limit) open++;
  }
  return batches.filter(Boolean);
}

// Sparse 0/1 integer cover. Immutable back-links avoid copying complete card
// lists at every node. Yields inside hot loops keep progress and Stop usable.
export function* planStreamlinedSteps(input) {
  return yield* scoreCoverSteps(input, false);
}

// Detached SBC catalogue entries have no WorkArea VM. They may estimate
// material cover, but can never produce batches or an executable plan.
export async function estimateStreamlinedCover(input, options = {}) {
  return runStreamlinedSteps(scoreCoverSteps(input, true), options);
}

function* scoreCoverSteps({ challenge, inventory = [], market = [], eligibility, policy,
  objective = 'lowest-value', mode = 'inventory-market', maxNodes = 250000, maxStates = 50000,
  allowPartial = true, now = () => Date.now(), maxMs = 4000, quoteSource = 'futgg', quoteAt = now(),
  inventoryComplete = false, marketComplete = false } = {}, estimateOnly) {
  const blocked = reason => ({ status: 'blocked', reason: `FC27_STREAMLINED_${reason}`, liveExecutionEnabled: false });
  if (challenge?.mechanism !== 'streamlined' || !integer(challenge.remainingScore)
      || !['inventory-first', 'lowest-value', 'lowest-coins', 'fewest-cards'].includes(objective) || !['inventory', 'inventory-market', 'market'].includes(mode)
      || !integer(maxNodes, 1, 5000000) || !integer(maxStates, 1, 100000) || !integer(maxMs, 1, 60000)
      || !integer(quoteAt) || !['futgg', 'futbin'].includes(quoteSource)) return blocked('PLAN_INPUT_INVALID');
  if (!challenge.remainingScore || challenge.status === 'COMPLETED') return { status: 'completed', items: [], batches: [], liveExecutionEnabled: false };
  if ((!estimateOnly || objective === 'inventory-first') && !integer(challenge.selectionLimit, 1, 1000)) return blocked('BATCH_LIMIT_UNKNOWN');
  if (objective === 'inventory-first') {
    const result = yield* planStreamlinedRoutesSteps({ challenge, inventory, market, eligibility, policy, objective, mode, quoteSource, quoteAt },
      { maxNodes, maxStates, maxMs, now });
    const route = result.routes?.[0];
    if (!route || result.status === 'cancelled' || result.status === 'partial' && !allowPartial) return { ...result, items: [], batches: [] };
    return { ...result, ...expandStreamlinedRoute(route, challenge), route };
  }
  const filtered = filterStreamlinedItems([...(mode === 'market' ? [] : inventory), ...(mode === 'inventory' ? [] : market)], { eligibility, policy });
  if (filtered.status !== 'observed') return filtered;
  const excluded = { ...filtered.excluded };
  const candidates = filtered.items.filter(item => {
    if (item.source !== 'market') return true;
    const q = item.quote;
    const valid = integer(item.price, 1, 15000000) && q?.source === quoteSource && q?.definitionId === item.definitionId
      && q.price === item.price && integer(q.fetchedAt) && q.fetchedAt <= quoteAt && integer(q.expiresAt) && q.expiresAt > quoteAt;
    if (!valid) excluded['market-quote'] = (excluded['market-quote'] ?? 0) + 1;
    return valid;
  }).sort((a, b) => Number(a.source === 'market') - Number(b.source === 'market')
    || Number(a.price == null) - Number(b.price == null)
    || (a.price ?? 0) / a.points - (b.price ?? 0) / b.points || b.points - a.points || a.key.localeCompare(b.key));
  const target = challenge.remainingScore, started = now();
  let nodes = 0, processed = 0, budget = null, best = null;
  const empty = { score: 0, purchaseCost: 0, materialValue: 0, unknownValue: 0, count: 0, storagePenalty: 0, prev: null, item: null };
  let partial = empty;
  const rank = (a, b) => compareStreamlinedPlans(a, b, objective);
  const append = (prev, item) => ({ score: prev.score + item.points,
    purchaseCost: prev.purchaseCost + (item.source === 'market' ? item.price : 0),
    materialValue: prev.materialValue + (item.source === 'inventory' ? item.price ?? 0 : 0),
    unknownValue: prev.unknownValue + Number(item.source === 'inventory' && item.price == null),
    storagePenalty: prev.storagePenalty + Number(policy.storageFirst && item.pile !== 'storage'), count: prev.count + 1, prev, item });
  const remember = state => {
    if (state.score >= target) { if (!best || rank(state, best) < 0) best = state; }
    else if (state.score > partial.score || state.score === partial.score && rank(state, partial) < 0) partial = state;
  };
  // A feasible seed survives exhausted search. It is never labelled optimal.
  for (const order of [candidates, candidates.slice().sort((a, b) => Number(a.source === 'market') - Number(b.source === 'market')
    || (a.price ?? Infinity) - (b.price ?? Infinity) || b.points - a.points)]) {
    let seed = empty;
    for (const item of order) { seed = append(seed, item); remember(seed); if (seed.score >= target) break; }
  }
  const states = new Map([[0, empty]]);
  // The first seed includes every eligible item if it cannot reach the
  // target. Searching subsets cannot improve that maximum available score.
  const shortEstimate = estimateOnly && !best;
  outer: for (const item of shortEstimate ? [] : candidates) {
    const before = [...states.values()];
    for (const state of before) {
      if (nodes >= maxNodes) { budget = 'nodes'; break outer; }
      const candidate = append(state, item); nodes++; remember(candidate);
      if (candidate.score < target) {
        const previous = states.get(candidate.score);
        if (!previous || rank(candidate, previous) < 0) states.set(candidate.score, candidate);
      }
      if (nodes % 256 === 0) {
        const cancelled = yield { phase: 'search', nodes, maxNodes, processed, candidates: candidates.length, elapsedMs: now() - started,
          bestScore: best?.score ?? partial.score, bestPurchaseCost: best?.purchaseCost ?? null };
        if (cancelled) { budget = 'cancelled'; break outer; }
        if (now() - started >= maxMs) { budget = 'time'; break outer; }
      }
      if (states.size > maxStates) { budget = 'states'; break outer; }
    }
    processed++;
  }
  const chosen = best ?? partial, items = [];
  for (let state = chosen; state.item; state = state.prev) items.push(state.item);
  items.reverse();
  const batches = estimateOnly ? [] : splitStreamlinedBatches(items, challenge.selectionLimit);
  const reached = !!best, searchComplete = budget === null;
  return { status: budget === 'cancelled' ? 'cancelled' : reached ? 'ready' : allowPartial && items.length ? 'partial' : 'unavailable',
    reason: budget ? `FC27_STREAMLINED_SEARCH_${budget.toUpperCase()}` : reached ? 'FC27_STREAMLINED_LOCAL_PLAN' : 'FC27_STREAMLINED_POOL_SHORTAGE',
    items: estimateOnly ? items : batches.flat(), batches, score: chosen.score,
    purchaseCost: chosen.purchaseCost, materialValue: chosen.unknownValue ? null : chosen.materialValue,
    unknownValueCount: chosen.unknownValue, progress: streamlinedProgress(challenge, chosen.score),
    nodes, maxNodes, elapsedMs: now() - started, searchComplete, optimalWithinPricedPool: searchComplete && !chosen.unknownValue,
    poolComplete: inventoryComplete && (mode === 'inventory' || marketComplete),
    candidateCount: candidates.length, excluded, liveExecutionEnabled: false };
}

export function planStreamlined(input) {
  const iterator = planStreamlinedSteps(input); let step;
  do { step = iterator.next(); } while (!step.done);
  return step.value;
}

export async function runStreamlinedPlan(input, { onProgress = () => {}, stopped = () => false,
  schedule, metricsNow } = {}) {
  return runStreamlinedSteps(planStreamlinedSteps(input), { onProgress, stopped, schedule, metricsNow });
}
