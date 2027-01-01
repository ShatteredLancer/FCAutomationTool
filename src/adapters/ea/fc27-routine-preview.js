import { contextKey, ownData } from '../../fc27/prelaunch-contract.js';
import { createTraditionalTransaction } from '../../fc27/traditional-transaction.js';
import { reserveDailyTiers } from '../../fc27/traditional-preview.js';
import { dailyTierCounts } from './fc27-sbc-contract.js';
import { readFc27PuzzlePolicy } from './fc27-fsu-read.js';
import { createFc27TraditionalProvider } from './fc27-traditional-provider.js';
import { routineFingerprint, matchesDailyExpiry, routineRows } from '../../fc27/routine.js';
import { previewRoutine, dailySupplyRow, routineSupply, orderedDailyRows } from '../../fc27/routine-planner.js';
import { isFc27TotwCard } from '../../domain/player-rarity.js';
import { requiresFc27SingleTotw, parseFc27SbcRequirements } from '../../fc27/sbc-requirements.js';
import { readPuzzleReservations } from '../../fc27/puzzle-reservations.js';
import { traditionalJournalScope, normalizeTraditionalJournal, isTerminalTraditionalJournal } from '../../fc27/traditional-journal.js';
import { createStreamlinedJournal, hasStreamlinedRemainder } from '../../streamlined/journal.js';
import { createStreamlinedPurchaseJournal, streamlinedPurchaseReservedIds } from '../../streamlined/purchase-journal.js';
import { estimateStreamlinedCover } from '../../streamlined/planner.js';
import { previewFc27PuzzleSquadCooperatively } from '../../fc27/puzzle-preview.js';
import { readFc27Context, readFc27CachedClub, isFc27PlayerItem } from './fc27-local-read.js';
import { projectRoutinePacks, openRoutineCatalog } from './fc27-routine-read.js';
import { createFc27TransactionTransport } from './fc27-transaction-transport.js';
import { inspectFc27PuzzlePlan } from './fc27-puzzle-read.js';
import { projectFc27StreamlinedItem, createFc27StreamlinedMatcher, readFc27StreamlinedPolicy } from './fc27-streamlined-read.js';

export async function readRoutinePacks(root, check, requireClear = false) {
  check();
  const reader = await createFc27TransactionTransport(root);
  try {
    check();
    if (requireClear) {
      const reply = await reader.request('unassigned');
      check(); reader.assert();
      const items = ownData(reply?.response, 'itemData');
      if (reply?.success !== true || reply.status !== 200 || !Array.isArray(items)) throw Error('FC27_UNASSIGNED_UNVERIFIED');
      if (items.length) throw Error('FC27_UNASSIGNED_NOT_CLEAR');
    }
    const response = await reader.request('packs');
    check(); reader.assert();
    if (response?.success !== true || response.status !== 200
        || ownData(ownData(root,'PurchaseDisplayGroup'),'MYPACKS') !== 'mypacks') throw Error('ROUTINE_PACKS_UNVERIFIED');
    return projectRoutinePacks(response.response);
  } finally { reader.cancel(); }
}

export async function readRoutineReservations(get, context) {
  const scope = traditionalJournalScope(context);
  const record = await get(scope, null);
  if (record != null && !isTerminalTraditionalJournal(normalizeTraditionalJournal(scope, record))) throw Error('FC27_RECOVERY_REQUIRED');
  const puzzle = await readPuzzleReservations(get, scope);
  const storage = { get, set: () => { throw Error('ROUTINE_READ_ONLY'); } };
  const contribution = await createStreamlinedJournal(storage).read(context);
  const purchase = await createStreamlinedPurchaseJournal(storage).read(context);
  const ids = puzzle.targets.flatMap(t => t.itemRefs.map(ref => ref.id));
  if (purchase) ids.push(...streamlinedPurchaseReservedIds(purchase));
  if (contribution && (hasStreamlinedRemainder(contribution)
      || contribution.batches.some(b => b.state !== 'confirmed'))) {
    ids.push(...contribution.plan.items.map(i => i.id));
  }
  return ids;
}

// Match the exact catalogue rules to the separately read squad contract.
// A change of set, child, counter or reward invalidates the consent boundary.
export function dailyRule(input) {
  const { set, rewards, challenge } = input.contract;
  const rawSet = { ...set, rewards: rewards.filter(r => r.scope === 'set')
    .map(({ type, value, count, tradable }) => ({ type, value, count, tradable })) };
  const child = { ...input.observed, score: null };
  return { signature: routineFingerprint(rawSet, child), name: child.name,
    progress: set.timesCompleted, start: set.startTime, repeats: set.repeats,
    slots: challenge.brickIndices, policy: input.policy };
}

export function basicDailyTiers(root, row) {
  const { task, set, child } = row;
  const reward = [...set.rewards,...child.rewards];
  if (set.challengesCount !== 1 || set.scoreRequirement > 0 || child.score > 0
      || set.challengesCompletedCount !== 0 || set.repeatabilityMode !== 'REFRESH'
      || reward.length !== 1 || reward[0].type !== 'pack' || reward[0].count !== 1
      || !reward[0].value || typeof reward[0].tradable !== 'boolean') return null;
  const tiers = dailyTierCounts(root,child);
  const expected = {bronze:[1,0],silver:[0,1],gold:[5,5]}[task.id];
  if (!expected || set.name !== task.name || child.name !== set.name
      || set.name.toLowerCase() !== 'daily ' + task.id + ' upgrade'
      || !tiers || tiers.some((n,i)=>n !== expected[i])) return null;
  return tiers;
}

function scoreStock(root, maxRating) {
  const policy = readFc27StreamlinedPolicy(root, maxRating, maxRating);
  const inventory = [], entities = new Map();
  const repo = ownData(ownData(root, 'repositories'), 'Item');
  for (const pile of ['club','storage']) {
    const source = ownData(repo, pile);
    let raw = ownData(source, 'items') ?? source;
    for (let n = 0; n < 3 && ownData(raw, '_collection'); n++) raw = ownData(raw, '_collection');
    if (raw == null && pile === 'storage') continue;
    if (!raw || typeof raw !== 'object' || Object.keys(raw).length > 20000) throw Error('ROUTINE_INVENTORY');
    for (const k of Object.keys(raw)) {
      const entity = ownData(raw, k);
      if (!isFc27PlayerItem(entity)) continue;
      const item = projectFc27StreamlinedItem(entity, root, pile, policy);
      if (!item || entities.has(item.id)) throw Error('ROUTINE_INVENTORY');
      entities.set(item.id, entity);
      inventory.push(item);
    }
  }
  return { policy, inventory, entities };
}

export async function previewDailyMaterials(root, { config, rows, check, onProgress, catalog }, { get, prices, market, puzzleMarket }) {
  check();
  const context = readFc27Context(root);
  if (config.scope !== contextKey(context, 'daily')) throw Error('ROUTINE_CHANGED');
  const reservedIds = await readRoutineReservations(get, context);
  const packs = config.packs.length && rows.some(r => r.status === 'ready' && r.task.enabled && r.task.packs !== 'keep')
    ? await readRoutinePacks(root, check, true) : [];
  check();
  const prepared = new Map(), hints = new Map();
  let stock, basicStock;
  const assert = () => {
    check();
    if (JSON.stringify(context) !== JSON.stringify(readFc27Context(root))) throw Error('ROUTINE_CHANGED');
  };
  async function estimate(items) {
    const ids = [...new Set(items.map(i => i.definitionId).filter(id => !hints.has(id)))];
    for (let i = 0; i < ids.length; i += 1000) {
      assert();
      const batch = ids.slice(i, i+1000);
      let data;
      try { data = await prices.cachedEstimates(batch, { isCurrent: () => { assert(); return true; } }); }
      catch { /* Optional hints cannot authorize any order. */ }
      assert();
      for (const id of batch) hints.set(id, data?.prices?.get(id) ?? null);
    }
    return items.map(i => ({ ...i, price: hints.get(i.definitionId) }));
  }
  async function normal(row, { used, budget, supply, iteration }) {
    const { set, child, task } = row;
    const tiers = basicDailyTiers(root,row);
    if (tiers && child.status === 'NOT_STARTED') {
      const policy = readFc27PuzzlePolicy(root, Math.min(config.maxRating,83));
      basicStock ??= readFc27CachedClub(root).items.map(c=>({...c,
        protected:c.special !== false || c.evolution !== false || c.cosmetic !== false}));
      const inventory = { schema:1, context, kind:'normalized-inventory', status:'provisional',
        items:basicStock.filter(c=>!used.has(c.id)) };
      const result = reserveDailyTiers({context,inventory,policy,setId:set.id,id:child.id,bronze:tiers[0],silver:tiers[1]});
      if (result.status !== 'reserved') return {reason:result.reason,shortage:result.reason==='SAFE_MATERIAL_SHORTAGE',missing:result.missing};
      return { execution:'traditional', items:await estimate(result.selected),
        rule:{signature:row.fingerprint,name:child.name,progress:set.timesCompleted,start:set.startTime,
          repeats:set.repeats,slots:null,policy}, startRequired:true };
    }
    if (!prepared.has(row)) {
      if (child.status !== 'IN_PROGRESS') return { reason: 'FC27_IN_PROGRESS_PUZZLE_REQUIRED' };
      const simple = tiers || set.challengesCount === 1 && child.requirements.length && child.requirements.every(r =>
        r.pairs.length === 1 && (r.pairs[0].key === 3 ? r.count === -1 : [26,28].includes(r.pairs[0].key)))
        && (set.rewards.length + child.rewards.length) === 1;
      if (simple) {
        const reader = await createFc27TraditionalProvider(root, { daily: true, current: () => { assert(); return true; } });
        try {
          const input = await reader.prepareInputs({ setId: set.id, maxRating: Math.min(config.maxRating, 83) });
          assert();
          const rule = dailyRule(input);
          if (input.contract.challenge.id !== child.id || input.contract.set.name !== set.name || rule.name !== child.name
            || rule.progress !== set.timesCompleted || rule.repeats !== set.repeats || rule.start !== set.startTime
            || rule.signature !== row.fingerprint || !matchesDailyExpiry(set.endTime,input.contract.set.endTime))
            return { reason: 'FC27_DAILY_SET_CHANGED' };
          if (input.contract.squadEmpty !== true) return {reason:'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED'};
          prepared.set(row, input);
        } finally { reader.cancel(); }
      } else {
        let detached;
        const read = await inspectFc27PuzzlePlan(root, { setId: set.id, challengeId: child.id, checkEmpty:true,
          maxRating: config.maxRating, catalog: { status: 'observed', challenges: [child] } },
        input => { detached = input; return { status: 'observed' }; });
        assert();
        if (!detached || read.status !== 'observed') return { reason: read.reason ?? 'ROUTINE_INVENTORY' };
        prepared.set(row, detached);
      }
    }
    const input = prepared.get(row);
    const inventory = { ...input.inventory, items: input.inventory.items.filter(c => !used.has(c.id)) };
    if (input.contract) {
      const plan = createTraditionalTransaction({ daily: true }).prepare({ ...input, inventory });
      if (plan.status !== 'prepared') return { reason: plan.reason, shortage: plan.reason === 'SAFE_MATERIAL_SHORTAGE' };
      return { execution: 'traditional', items: await estimate(plan.selected), rule: dailyRule(input),
        startRequired:!!tiers && iteration > 0 };
    }
    if (!input.squadEmpty) return {reason:'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED'};
    const puzzle = { ...input, inventory };
    const plan = await previewFc27PuzzleSquadCooperatively(puzzle, { assertCurrent: assert });
    assert();
    if (plan.status === 'preview') return { items: await estimate(plan.selected), excluded: plan.excludedByReason };
    const totw = plan.reason === 'FC27_PUZZLE_TOTW_REQUIRED';
    const missing = { reason: plan.reason, excluded: plan.excludedByReason, totw,
      shortage: /SHORTAGE|INSUFFICIENT|TOTW_REQUIRED|NO_PLAN_FOUND/.test(plan.reason) };
    if (!missing.shortage || supply) return missing;
    let craft, marketCard, craftSet;
    if (totw && ['craft','compare'].includes(task.totw)) {
      const dependency = await dailySupplyRow(task,catalog);
      assert();
      if (dependency) {
        craftSet = dependency.set.name;
        craft = await scoring(dependency,{used,budget,iteration:0});
      }
    }
    if (budget.coins >= 150 && puzzleMarket && (!totw || ['market','compare'].includes(task.totw))) {
      const parsed = parseFc27SbcRequirements(child.requirements, input.challenge.slotCount-input.challenge.brickIndices.length);
      const keepOwnedTotw = !totw && parsed.status === 'observed' && requiresFc27SingleTotw(parsed.rules);
      const result = await puzzleMarket(puzzle,{budget,objective:task.objective,keepOwnedTotw,check:assert});
      assert();
      if (/401|403|TIMEOUT|CONTEXT_CHANGED|CANCELLED/.test(result.reason)) throw Error(result.reason);
      const best = result.status === 'suggested' && result.plans?.[0];
      if (best?.purchases?.length) {
        const purchases = best.purchases.map(c => ({definitionId:c.definitionId,price:c.estimatedUnitPrice,rating:c.rating,source:c.priceSource}));
        if (!totw) return {items:await estimate(best.selectedOwned),purchases};
        const index = best.purchases.findIndex(isFc27TotwCard);
        if (index >= 0) marketCard = { ...purchases[index], cost:best.estimatedCost,
          items:best.purchaseCount ?? best.purchases.length };
        if (task.totw === 'market' && marketCard) return {items:await estimate(best.selectedOwned),purchases};
      }
    }
    if (!totw) return missing;
    return { ...missing,supply:{ ...routineSupply({craft,market:marketCard,used,budget,objective:task.objective}),craftSet } };
  }

  async function scoring(row, { used, budget, iteration }) {
    const { child, task, set } = row;
    if (!['AND','OR'].includes(child.eligibilityOperation)) return { reason: 'ROUTINE_RULES_UNKNOWN' };
    if (!stock) {
      stock = scoreStock(root, config.maxRating);
      stock.inventory = await estimate(stock.inventory);
    }
    const { policy, entities } = stock;
    const challenge = { mechanism: 'streamlined', id: child.id, setId: set.id,
      targetScore: child.score, remainingScore: iteration ? child.score : child.remainingScore,
      submittedScore: iteration ? 0 : child.submitted, status: child.status,
      eligibility: child.requirements, eligibilityOperation: child.eligibilityOperation };
    const eligibility = createFc27StreamlinedMatcher(root, challenge, entities);
    const input = { context, challenge, policy, eligibility, inventory: stock.inventory.filter(c => !used.has(c.id)),
      objective: task.objective === 'value' ? 'lowest-value' : 'lowest-coins', mode: 'inventory',
      assertCurrent: assert, registerMarketEntity(item, entity) { entities.set('market:' + item.definitionId, entity); } };
    const stopped = () => { assert(); return false; };
    let result = await estimateStreamlinedCover(input, { stopped });
    if (budget.coins && market && (result.status !== 'ready' || task.objective === 'value')) {
      const data = await market({ input, check: assert, quoteDeadlineAt: Date.now()+30000, allowPartialQuotes: true });
      assert();
      const mixed = await estimateStreamlinedCover({ ...input, market: data.market, mode: 'inventory-market',
        quoteSource: data.pricePolicy?.source ?? 'futbin' }, { stopped });
      if (mixed.status === 'ready' && (result.status !== 'ready' ||
          mixed.purchaseCost <= budget.coins && mixed.items.filter(i => i.source === 'market').length <= budget.items)) result = mixed;
    }
    const points = (result.score ?? 0) + ' / ' + challenge.remainingScore;
    if (result.status !== 'ready') return { reason: result.reason, points, shortage: ['partial','unavailable'].includes(result.status) };
    return { items: result.items.filter(i => i.source === 'inventory'), purchases: result.items.filter(i => i.source === 'market'),
      excluded: result.excluded, points };
  }
  const result = await previewRoutine({ config, rows, packs, reservedIds, check: assert, onProgress,
    solve: async (row, state) => {
      try { return await (row.child.score > 0 ? scoring : normal)(row, state); }
      catch (error) {
        assert();
        if (['FC27_REQUIREMENT_UNSUPPORTED','FC27_DAILY_CUSTOM_LAYOUT','FC27_DAILY_SLOT_MISMATCH','FC27_CHALLENGE_UNVERIFIED',
          'FC27_REQUIREMENTS_UNVERIFIED','FC27_DAILY_SET_CHANGED'].includes(error.message)) return {reason:error.message};
        throw error;
      }
    } });
  assert();
  if (config.rewardTiming === 'each') {
    const first = result.lines.find(l=>l.category==='direct' && l.execution==='traditional');
    // Authorize counts and tiers, not a hypothetical squad made from unopened packs.
    const ordered = orderedDailyRows(rows);
    const index = first ? ordered.findIndex(r=>r.task.id===first.taskId) : -1;
    result.next = [];
    if (index >= 0) for (const r of ordered.slice(index)) {
      if (r.status !== 'ready') continue;
      const tiers = basicDailyTiers(root,r);
      if (!tiers || r.task.packs === 'start') break;
      for (let n = r.task.id===first.taskId ? 1 : 0; n < r.count && result.next.length < 8; n++) {
        result.next.push({ name:r.task.name, taskId:r.task.id, setId:r.set.id, challengeId:r.child.id,
          completed:r.set.timesCompleted+n, fingerprint:r.fingerprint, expires:r.set.endTime,
          start:r.set.startTime, repeats:r.set.repeats, tiers, createdAt:first.createdAt });
      }
    }
  }
  return result;
}

export async function nextDailyMaterials(root, {config, step, check}, dependencies) {
  const current = () => { check(); return true; };
  const catalog = await openRoutineCatalog(root,current);
  const details = await catalog.children(step.setId);
  check();
  const row = routineRows(config,catalog.sets,{[step.setId]:details}).find(r=>r.task.id===step.taskId);
  if (row?.status !== 'ready' || row.set.id!==step.setId || row.child.id!==step.challengeId
      || row.fingerprint!==step.fingerprint || !matchesDailyExpiry(row.set.endTime,step.expires)
      || row.set.timesCompleted!==step.completed || row.set.startTime!==step.start || row.set.repeats!==step.repeats
      || JSON.stringify(basicDailyTiers(root,row))!==JSON.stringify(step.tiers)) throw Error('FC27_DAILY_SET_CHANGED');
  const result = await previewDailyMaterials(root,{config,rows:[{...row,count:1}],check,catalog},dependencies);
  return result.lines[0];
}
