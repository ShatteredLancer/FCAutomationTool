// Incident-shaped aggregates; quotes, identities, API replies and historical pool are synthetic.
// State machines, journals, provider validation, materialization and reconciliation are production code.
import { afterEach, expect, it, vi } from 'vitest';
import { streamlinedRuntime } from '../helpers/fc27-streamlined-runtime.js';
import { finishNativeIo } from '../helpers/native-io-timers.js';
import { safeItem, eligibility, seedTransferContribution } from '../helpers/streamlined.js';
import { readFc27StreamlinedInputs, projectFc27StreamlinedItem } from '../../src/adapters/ea/fc27-streamlined-read.js';
import { createFc27StreamlinedExecution } from '../../src/adapters/browser/fc27-streamlined-execution.js';
import { createFc27StreamlinedSession } from '../../src/adapters/browser/fc27-streamlined-session.js';
import { createFc27StreamlinedProvider } from '../../src/adapters/ea/fc27-streamlined-provider.js';
import { createFc27StreamlinedPurchaseAdapter } from '../../src/adapters/ea/fc27-streamlined-purchase.js';
import { createFc27StreamlinedProgressReader } from '../../src/adapters/ea/fc27-streamlined-progress.js';
import { createStreamlinedPurchaseJournal, streamlinedPurchaseAudit, streamlinedPurchaseKey,
  streamlinedPurchaseReservedIds } from '../../src/streamlined/purchase-journal.js';
import { decodeStoredValue } from '../../src/runtime/compact-storage.js';
import { createFc27StreamlinedPageMaintenance } from '../../src/adapters/ea/fc27-streamlined-page.js';
import { readFc27StreamlinedTransferClubConflicts } from '../../src/adapters/ea/fc27-streamlined-transfer-read.js';
import { createStreamlinedJournal } from '../../src/streamlined/journal.js';
import { runStreamlinedRoutes, expandStreamlinedRoute } from '../../src/streamlined/routes.js';
import { createStreamlinedPurchaseScope, approvedStreamlinedPurchaseRoute, initialStreamlinedPurchaseDemand } from '../../src/streamlined/purchase-scope.js';
import { createStreamlinedPlan } from '../../src/streamlined/plan.js';
import rarity11502 from '../fixtures/fc27-item-rarity-11502.json';
import expiredTransfer from '../fixtures/fc27-streamlined-expired-transfer-2026-10-24.json';

afterEach(() => vi.useRealTimers());

async function fixture({ fault = null, innerState = 'rejected', reloadDelta = null, useNativeRarity = false, incident233 = false,
  budgetReplay = false, incident360 = false, replay298 = false, incident317 = false } = {}) {
  vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-08T03:01:00Z'));
  const targetScore = incident317 ? 35000 : replay298 ? 100000 : incident233 ? 85000 : incident360 ? 60000 : 16000, submittedScore = incident317 ? 27500 : incident233 ? 0 : 10550;
  const setId = incident317 ? 317 : replay298 ? 298 : incident233 ? 233 : incident360 ? 265 : 31;
  const challengeId = replay298 ? 413 : incident233 ? 316 : incident360 ? 360 : 61;
  const now = () => Date.now(), f = streamlinedRuntime({ targetScore,
    endTime: reloadDelta === null ? 0 : Math.floor(now() / 1000) + 3600 });
  Object.assign(f.challenge, { id: challengeId, setId }); Object.assign(f.set, { id: setId });
  Object.assign(f.replies.rows[0], { id: challengeId, setId }); Object.assign(f.replies.set, { id: setId });
  f.root.info.build.untradeable = false; f.root.info.set.goldenrange = 90;
  if (useNativeRarity) f.root.ItemRarity = { ...rarity11502.enum };
  f.root.ItemPile.PURCHASED = 1; f.root.MAX_NEW_ITEMS = 100; f.root.UTCurrencyInputControl = { PRICE_TIERS: [{ min: 0, inc: 50 }] };
  const events = []; const memory = new Map(), pending = new Map(), buys = [], moves = [], contributions = [], allAttempts = [];
  const forbiddenIds = incident233 ? [300, 401, 402] : [1, 2, 3, 4, 5, 6]; let serial = 1000, held = false, fired = false;
  f.root.repositories.Item.numItemsInCache = () => pending.size;
  const facts = { _rating: 84, sbsScore: 830, tradable: true, utasPile: 7, ...(useNativeRarity ? { _rareflag: 1 } : {}) };
  f.state.playerFacts = facts;
  f.state.players = incident233 ? Array.from({ length: 32 }, (_, i) => ({ id: i < 29 ? 301 + i : 400 + i - 29, resourceId: 501 + i }))
    : [{ id: 101, resourceId: 201 }, { id: 102, resourceId: 202 }];
  if (incident233) { f.root.info.lock = [401]; f.root.info.squad = [402]; }
  f.root.repositories.Item.club.items._collection = Object.fromEntries(f.state.players.map(raw => [raw.id, f.root.factories.Item.createItem(raw)]));
  const input = readFc27StreamlinedInputs(f.root), context = input.context;
  const originalChallenge = { ...input.challenge, submittedScore: 0, remainingScore: targetScore };
  const quote = (definitionId, price) => ({ definitionId, source: 'futbin', price, fetchedAt: now(), expiresAt: now() + 86400000 });
  const market = [201, 202, 203, 204, 205, 206, 207].map(definitionId => {
    const price = definitionId < 205 ? 850 : definitionId < 207 ? 900 : 2200;
    return { ...safeItem({ source: 'market', definitionId, points: definitionId === 207 ? 2100 : 830,
      rating: definitionId === 207 ? 85 : 84, price, quote: quote(definitionId, price) }),
      purchaseMaxBuy: price, pricePolicy: { source: 'futbin' } };
  });
  const inventory = (incident233 ? Array(30).fill(830) : [4100, 2100, 1800, 890]).map((points, index) => safeItem({
    id: index + (incident233 ? 300 : 1), definitionId: index + (incident233 ? 500 : 11),
    points, rating: 84, tradeable: true }));
  const original = { context, challenge: originalChallenge, policy: input.policy, eligibility,
    inventory, market, objective: 'inventory-first', mode: 'inventory-market', quoteSource: 'futbin', quoteAt: now() };
  const routes = await runStreamlinedRoutes(original);
  expect(routes.routes?.length, JSON.stringify(routes)).toBeGreaterThan(0);
  const result = { ...expandStreamlinedRoute(routes.routes[0], originalChallenge), route: routes.routes[0] };
  const plan = createStreamlinedPlan({ context, challenge: originalChallenge, policy: input.policy,
    objective: 'inventory-first', result, execution: { purchaseAttempts: 3, partialWaitMs: 60000,
      purchaseScope: createStreamlinedPurchaseScope(original) } });
  const get = async (key, fallback) => structuredClone(memory.get(key) ?? fallback);
  const set = async (key, value) => {
    if (fault === 'skip-checkpoint' && !fired && key === streamlinedPurchaseKey(context)) {
      const row = await decodeStoredValue(value);
      if (row.entries.some(entry => entry.state === 'missing')) { fired = true; throw Error('checkpoint interrupted'); }
    }
    if (fault === 'outer-checkpoint' && !fired && key === streamlinedPurchaseKey(context)) {
      const row = await decodeStoredValue(value);
      if (!row.contribution && row.consumedIds.length > 6) { fired = true; throw Error('synthetic outer checkpoint failure'); }
    }
    memory.set(key, structuredClone(value));
  };
  const outer = createStreamlinedPurchaseJournal({ get, set });
  const route = approvedStreamlinedPurchaseRoute(plan), entries = [];
  for (const [groupIndex, group] of route.groups.entries()) {
    if (group.source === 'inventory') for (const item of group.items.slice(0, group.quantity)) entries.push({
      key: `stock:${item.id}`, source: 'inventory', groupIndex, definitionId: item.definitionId, itemId: item.id,
      pile: item.pile, executionPile: item.executionPile, price: null, cap: null, tradeId: null, state: incident233 ? 'ready' : 'consumed' });
  }
  for (const [id, definitionId, price, state] of incident233 ? [] : [[5, 205, 900, 'consumed'], [6, 206, 900, 'consumed'],
    [101, 201, 850, 'club'], [102, 202, 850, 'club']]) {
    const groupIndex = route.groups.findIndex(group => group.source === 'market' && group.items.some(item => item.definitionId === definitionId));
    entries.push({ key: `market:${id}`, source: 'market', groupIndex, definitionId, itemId: id,
      tradeId: String(7000 + id), price, cap: price, state });
  }
  const fulfilled = route.groups.map((_, index) => entries.filter(row => row.groupIndex === index && row.state === 'consumed').length);
  const demand = initialStreamlinedPurchaseDemand(plan, route);
  for (let index = 0; !incident233 && index < route.groups.length; index++) {
    const group = route.groups[index];
    demand[index] = group.source === 'inventory' ? fulfilled[index] : group.item.price === 850 ? 7 : fulfilled[index];
  }
  let record = await outer.write({ schema: 2, context, operationId: 'private-audit-original', revision: 0,
    plan, fingerprint: plan.fingerprint, challenge: plan.challenge, policy: plan.policy, route, budget: incident233 ? 20125 : 8568, spent: incident233 ? 0 : 3500,
    submittedScore, consumedIds: incident233 ? [] : forbiddenIds, confirmedBatches: incident233 ? 0 : 2, fulfilled, demand,
    contribution: null, completed: false, entries });
  f.challenge.submittedScore = submittedScore; f.replies.rows[0].submittedScore = submittedScore;
  f.replies.set.totalSubmittedScore = submittedScore; f.set.totalSubmittedScore = submittedScore;
  const prepared = await createFc27StreamlinedPurchaseAdapter(f.root, { plan, persistence: {}, canWrite: () => false,
    createBuyer: async () => ({}), now });
  const initialMaterial = incident233 ? entries.map(entry => ({ groupIndex: entry.groupIndex,
    item: plan.items.find(item => item.id === entry.itemId) })) : f.state.players.map(raw => ({ groupIndex: entries.find(row => row.itemId === raw.id).groupIndex,
    item: { ...projectFc27StreamlinedItem(f.root.factories.Item.createItem(raw), f.root, 'club'), purchaseReceipt: {
      operationId: record.operationId, itemId: raw.id, definitionId: raw.resourceId, tradeId: String(7000 + raw.id), price: 850 } } }));
  const rejectedPlan = await prepared.prepareContribution(initialMaterial, record);
  const inner = createStreamlinedJournal({ get, set, now });
  let rejection = await inner.begin(rejectedPlan);
  if (incident233) {
    expect(rejection.batches[0].refs).toHaveLength(30);
    record = await outer.write({ ...record, contribution: { batchPlan: rejectedPlan, material: initialMaterial, dispatched: true } });
  } else {
    Object.assign(rejection.batches[0], { state: innerState, startingScore: submittedScore });
    rejection = await inner.write(context, rejection, rejection.revision);
  }
  const buyer = options => ({
    // Production buyer has a separate read-only recovery callback.
    verifySquad: async () => options.verifySquad(),
    find: async (definitionId, cap) => {
      options.assertTarget();
      expect(f.state.players.some(raw => raw.resourceId === definitionId)).toBe(false);
      if (definitionId === 207 || fault === 'no-supply') return null;
      const price = budgetReplay === 'top-up' ? 1100 : budgetReplay ? definitionId < 205 ? 5400 : 5500 : definitionId < 205 ? 850 : 900;
      if (cap < price) return null;
      const itemId = ++serial;
      return { definitionId, itemId, tradeId: String(itemId + 10000), price };
    },
    buy: async entry => {
      expect(held && options.canWrite()).toBe(true);
      const saved = await outer.read(context);
      expect(saved.entries.find(row => row.itemId === entry.itemId).state).toBe('buy-pending');
      expect(saved.spent + entry.price).toBeLessThanOrEqual(incident233 ? 20125 : 8568);
      buys.push({ ...entry }); pending.set(entry.itemId, { ...entry });
      if (fault === 'buy-response-lost' && !fired) { fired = true; throw Error('FC27_BUY_RESPONSE_LOST'); }
      return { ...entry, status: 'bought' };
    },
    locate: async entry => f.state.players.some(raw => raw.id === entry.itemId && raw.resourceId === entry.definitionId)
      ? 'club' : pending.has(entry.itemId) ? 'purchased' : 'unknown',
    move: async entry => {
      expect(held && options.canWrite()).toBe(true); expect(pending.has(entry.itemId)).toBe(true);
      moves.push(entry.itemId); pending.delete(entry.itemId);
      f.state.players.push({ id: entry.itemId, resourceId: entry.definitionId });
      f.root.repositories.Item.club.items._collection[entry.itemId] = f.root.factories.Item.createItem({ id: entry.itemId, resourceId: entry.definitionId });
      if (fault === 'move-response-lost' && !fired) { fired = true; throw Error('FC27_BUY_MOVE_RESPONSE_LOST'); }
      return { status: 'bought' };
    }, afterPlayer: async () => {}, cancel() {},
  });
  const options = { context, get, set, now, canWrite: () => true, diagnosticLog: { record: row => events.push(row) },
    createMaintenance: async (root, options) => {
      const native = await createFc27StreamlinedPageMaintenance(root, options);
      return { ...native, apply: async (...args) => {
        if (fault === 'finalization-before' && !fired) { fired = true; throw Error('FC27_STREAMLINED_FINALIZATION_REQUIRED'); }
        const result = await native.apply(...args);
        if (fault === 'finalization-after' && !fired) { fired = true; throw Error('FC27_STREAMLINED_FINALIZATION_REQUIRED'); }
        return result;
      } };
    },
    lockManager: { request: async (name, options, task) => { held = true; try { return await task({ name, mode: options.mode }); } finally { held = false; } } },
    prices: { load: async ids => ({ references: Object.fromEntries(ids.map(id => [id, { quotes: { futbin: quote(id,
      budgetReplay === 'top-up' ? 1100 : id === 207 ? 2600 : budgetReplay ? id < 205 ? 5400 : 5500 : id < 205 ? 850 : 900) } }])) }) },
    createPurchaseAdapter: (root, options) => createFc27StreamlinedPurchaseAdapter(root, { ...options, createBuyer: async (_root, callbacks) => buyer(callbacks) }),
    createProvider: (root, options) => createFc27StreamlinedProvider(root, { ...options,
      createTransport: async () => ({ request: async (_action, target, before) => {
        if (fault === 'deadline-before-send' && !fired) { fired = true; vi.setSystemTime(originalChallenge.endTime * 1000); }
        await before(); expect(held).toBe(true); allAttempts.push([...target.itemIds]);
        expect(target.itemIds.some(id => forbiddenIds.includes(id))).toBe(false);
        expect(contributions.flat().some(id => target.itemIds.includes(id))).toBe(false);
        const points = target.itemIds.reduce((sum, id) => sum + (f.root.repositories.Item.club.items._collection[id]?.sbsScore ?? 0), 0);
        expect(points).toBeGreaterThan(0);
        contributions.push([...target.itemIds]);
        if (fault === 'deadline-after-send' && !fired) { fired = true; vi.setSystemTime(originalChallenge.endTime * 1000); }
        f.state.players = f.state.players.filter(row => !target.itemIds.includes(row.id));
        f.replies.rows[0].submittedScore += points;
        const complete = f.replies.rows[0].submittedScore >= targetScore;
        if (complete) {
          f.replies.rows[0].status = 'COMPLETED'; f.replies.rows[0].timesCompleted = 1;
          f.replies.set = { ...f.set, totalSubmittedScore: f.replies.rows[0].submittedScore, timesCompleted: 1, challengesCompletedCount: 1 };
        }
        if (fault === 'contribution-response-lost' && !fired) { fired = true; throw Error('FC27_STREAMLINED_RESPONSE_LOST'); }
        if (fault === 'readback-exhausted' && !fired) {
          fired = true; f.replies.progressReplies = Array.from({ length: 3 }, () => ({ success: false, status: 500 }));
        }
        return { success: true, status: 200, response: { setId, challengeId,
          submittedScore: f.replies.rows[0].submittedScore, grantedChallengeAwards: complete ? [{ type: 'pack' }] : [] } };
      } }) }) };
  const execution = (_context, _plan, overrides) => createFc27StreamlinedExecution(f.root, { ...options, ...overrides });
  if (reloadDelta !== null) { f.set.endTime += reloadDelta; f.replies.set.endTime = f.set.endTime; }
  return { f, context, memory, get, set, outer, inner, plan, execution, buys, moves, contributions, allAttempts, fault, events,
    report: () => ({ score: f.replies.rows[0].submittedScore, buys: buys.length, spentNew: buys.reduce((sum, row) => sum + row.price, 0),
      moves: moves.length, contributedIds: contributions.flat(), held }) };
}

async function withMissingClubStock(f, { exhaustedBudget = false, thirdPurchase = false } = {}) {
  const previous = await f.outer.read(f.context);
  const stock = previous.entries.find(row => row.source === 'inventory');
  stock.state = 'ready';
  previous.consumedIds = previous.consumedIds.filter(id => id !== stock.itemId);
  previous.fulfilled[stock.groupIndex]--;
  previous.supplyMisses = [204, 205, 206, 207];
  if (thirdPurchase) {
    const purchased = previous.entries.find(entry => entry.itemId === 101);
    previous.entries.push({ ...purchased, key: 'market:103', itemId: 103, definitionId: 203, tradeId: '7103' });
    previous.spent += purchased.price;
    const raw = { id: 103, resourceId: 203 };
    f.f.state.players.push(raw);
    f.f.root.repositories.Item.club.items._collection[103] = f.f.root.factories.Item.createItem(raw);
  }
  if (exhaustedBudget) previous.budget = previous.spent;
  await f.outer.write(previous);
  const club = f.f.root.repositories.Item.club.items._collection;
  club[stock.itemId] = f.f.root.factories.Item.createItem({ id: stock.itemId, resourceId: stock.definitionId });
  return { previous, stock };
}

it.each([false, true])('holds a missing-stock wave for explicit replanning even with purchases already in Club (exhausted budget %s)', async exhausted => {
  const f = await fixture(), { previous, stock } = await withMissingClubStock(f, { exhaustedBudget: exhausted, thirdPurchase: true });
  const approval = { approved: true, fingerprint: f.plan.fingerprint, budget: previous.budget };
  const result = await finishNativeIo((await f.execution()).purchase(f.plan, approval));
  expect(result).toMatchObject({ status: 'replan-required', reason: 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED',
    record: { inventoryReplanRequired: true, contribution: null, budget: previous.budget, spent: previous.spent } });
  expect(f.contributions).toEqual([]);
  expect(f.buys).toEqual([]);
  expect(result.record.entries.find(e => e.itemId === stock.itemId).state).toBe('missing');
  expect(result.record.consumedIds).not.toContain(stock.itemId);
  expect(new Set(f.contributions.flat()).size).toBe(f.contributions.flat().length);
  expect(result.record.spent).toBe(previous.spent + f.report().spentNew);
  expect(result.record.spent).toBeLessThanOrEqual(previous.budget);
  expect(result.record.submittedScore).toBe(10550 + f.contributions.flat().length * 830);
  const before = f.report(), reloaded = await f.execution();
  await finishNativeIo(reloaded.recoverPurchase(f.plan.challenge));
  expect(f.report()).toEqual(before);
  expect(await finishNativeIo(reloaded.purchase(f.plan, approval))).toMatchObject({ status: 'replan-required' });
  expect(f.report()).toEqual(before);
});

it('233/316 at 0/85000 proves the legacy 30-card batch was unsent, replans fresh stock, and requires a new click', async () => {
  const f = await fixture({ incident233: true });
  const readClubForReplan = vi.fn(async check => {
    check(); return f.f.state.players.map(raw => f.f.root.factories.Item.createItem(raw));
  });
  const session = createFc27StreamlinedSession({
    get: f.get, set: f.set, createExecution: f.execution, readClubForReplan,
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(f.f.root).challenge }),
    readInputs: (config, freshClub) => readFc27StreamlinedInputs(f.f.root, config, freshClub),
  });
  const old = await f.outer.read(f.context);
  expect(old.contribution.material).toHaveLength(30);
  const recovered = await finishNativeIo(session.recover());
  expect(recovered).toMatchObject({ status: 'replan-required', historyAction: { kind: 'restart', canArchive: true },
    record: { submittedScore: 0, spent: 0, budget: 20125, inventoryReplanRequired: true, contribution: null } });
  expect(recovered.preview).toBeUndefined();
  expect(await finishNativeIo((await f.execution()).purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 20125 })))
    .toMatchObject({ status: 'replan-required' });
  expect(await finishNativeIo(session.archiveHistory())).toMatchObject({ status: 'archived', planFreshInventory: true });
  const withBudget = replanBudget => createStreamlinedPlan({ context: f.context, challenge: f.plan.challenge,
    policy: f.plan.policy, result: f.plan, objective: f.plan.objective,
    execution: { ...f.plan.execution, replannedAfter: old.operationId, replanBudget } });
  const raisedBudget = withBudget(20126);
  expect(await finishNativeIo((await f.execution()).purchase(raisedBudget, {
    approved: true, fingerprint: raisedBudget.fingerprint, budget: 20126,
  }))).toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_APPROVAL_CHANGED' });
  const fresh = await finishNativeIo(session.plan({ mode: 'inventory', sources: ['club'] }));
  expect(fresh).toMatchObject({ status: 'partial', plan: { challenge: { setId: 233, id: 316, submittedScore: 0, targetScore: 85000 },
    execution: { replanBudget: 20125 } } });
  expect(readClubForReplan).toHaveBeenCalledOnce();
  expect(fresh.plan.items).toHaveLength(30);
  expect(fresh.plan.items.map(item => item.id)).toContain(400);
  expect(fresh.plan.items.map(item => item.id)).not.toContain(300);
  expect(fresh.plan.items.map(item => item.id)).not.toContain(401);
  expect(fresh.plan.items.map(item => item.id)).not.toContain(402);
  expect(f.report()).toMatchObject({ score: 0, buys: 0, moves: 0, contributedIds: [] });
  expect(f.allAttempts).toHaveLength(0);
  expect(await finishNativeIo(session.contribute({ fingerprint: f.plan.fingerprint, batchIndices: [0] })))
    .toMatchObject({ reason: 'FC27_STREAMLINED_PLAN_CHANGED' });
  expect(await finishNativeIo(session.contribute({ fingerprint: fresh.plan.fingerprint, batchIndices: [0], allowPartial: true })))
    .toMatchObject({ status: 'partial', record: { submittedScore: 24900 } });
  expect(f.allAttempts).toHaveLength(1); expect(f.buys).toHaveLength(0);
});

it('233/316 does not open the replan path when the 30-card batch may have been dispatched', async () => {
  const f = await fixture({ incident233: true });
  const inner = await f.inner.read(f.context);
  Object.assign(inner.batches[0], { state: 'unknown', startingScore: 0 });
  await f.inner.write(f.context, inner, inner.revision);
  const result = await finishNativeIo((await f.execution()).recoverPurchase(f.plan.challenge));
  expect(result.status).toBe('recovery-required');
  expect(result.historyAction).toBeUndefined();
  const saved = await f.outer.read(f.context);
  expect(saved).toMatchObject({ submittedScore: 0, spent: 0, contribution: { dispatched: true } });
  expect(saved.inventoryReplanRequired).toBeUndefined();
  expect(f.allAttempts).toHaveLength(0); expect(f.buys).toHaveLength(0);
});

it('233/316 at 30,030/85,000 previews maximum affordable progress, then buys and submits only once approved', async () => {
  const f = await fixture({ incident233: true, budgetReplay: true });
  const root = f.f.root;
  root.crypto.randomUUID = () => 'synthetic-approved-budget-partial';
  const readClubForReplan = async check => {
    check(); return f.f.state.players.map(raw => root.factories.Item.createItem(raw));
  };
  const market = [201, 202, 203, 204, 205, 206].map(definitionId => {
    const price = definitionId < 205 ? 5400 : 5500;
    return { ...safeItem({ source: 'market', definitionId, points: 4100, rating: 86, price,
      quote: { source: 'futbin', definitionId, price, fetchedAt: Date.now(), expiresAt: Date.now() + 3600000 } }),
    purchaseMaxBuy: price, pricePolicy: { source: 'futbin' } };
  });
  const session = createFc27StreamlinedSession({ get: f.get, set: f.set, createExecution: f.execution, readClubForReplan,
    readMarketCandidates: async ({ input }) => {
      for (const item of market) input.registerMarketEntity(item, {
        ...root.factories.Item.createItem({ id: 0, resourceId: item.definitionId }), concept: true });
      return { market, pricePolicy: { source: 'futbin' } };
    },
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(root).challenge }),
    readInputs: (config, freshClub) => readFc27StreamlinedInputs(root, config, freshClub) });
  expect(await finishNativeIo(session.recover())).toMatchObject({ status: 'replan-required' });
  expect(await finishNativeIo(session.archiveHistory())).toMatchObject({ status: 'archived' });
  // First settle a separate stock-only contribution, as in the incident.
  const priorStock = 400;
  f.f.state.players = f.f.state.players.filter(raw => [priorStock, 401, 402].includes(raw.id));
  Object.assign(f.f.state.playerFacts, { sbsScore: 30030 });
  root.repositories.Item.club.items._collection = Object.fromEntries(f.f.state.players.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  const prior = await finishNativeIo(session.plan({ mode: 'inventory', sources: ['club'] }));
  expect(prior.plan.items.map(item => item.id)).toEqual([priorStock]);
  expect(await finishNativeIo(session.contribute({ fingerprint: prior.plan.fingerprint, batchIndices: [0], allowPartial: true })))
    .toMatchObject({ status: 'partial', record: { submittedScore: 30030 } });
  // The fixture advances the live page projection as EA does after reopening.
  f.f.challenge.submittedScore = 30030;
  Object.assign(f.f.state.playerFacts, { _rating: 86, sbsScore: 4100 });
  f.f.state.players = f.f.state.players.filter(raw => [401, 402].includes(raw.id));
  root.repositories.Item.club.items._collection = Object.fromEntries(f.f.state.players.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  const solve = () => finishNativeIo(session.plan({ sources: ['club'] }));
  const fresh = await solve();
  expect(fresh).toMatchObject({ status: 'partial', purchaseCost: 16200,
    progress: { submitted: 30030, added: 12300, remaining: 42670 },
    plan: { execution: { replanBudget: 20125, budgetPartial: true } } });
  expect(fresh.plan.items.every(item => item.source === 'market')).toBe(true);
  expect(f.report()).toMatchObject({ score: 30030, buys: 0, moves: 0, contributedIds: [priorStock] });
  const execute = (budget = 20125, allowPartial = true) => finishNativeIo(session.contribute({
    fingerprint: fresh.plan.fingerprint, batchIndices: [0], allowPartial, budget }));
  for (const rejected of [[20126, true], [20125, false]]) {
    expect(await execute(...rejected)).toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_APPROVAL_REQUIRED' });
  }
  expect(f.report()).toMatchObject({ score: 30030, buys: 0, moves: 0, contributedIds: [priorStock] });
  expect(await execute()).toMatchObject({ status: 'partial', reason: 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE',
    record: { spent: 16200, submittedScore: 42330 } });
  expect(f.report()).toMatchObject({ score: 42330, buys: 3, moves: 3 });
  expect(new Set(f.buys.map(row => row.tradeId)).size).toBe(3);
  expect(new Set(f.contributions.flat()).size).toBe(4);
  expect(f.contributions.flat()).toHaveLength(4);
  expect(await execute()).toMatchObject({ status: 'partial', reason: 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE' });
  expect(await finishNativeIo(session.recover())).toMatchObject({ historyAction: { kind: 'restart' } });
  expect(await finishNativeIo(session.archiveHistory())).toMatchObject({ status: 'archived' });
  expect((await solve()).plan).toBeNull();
  expect(f.report()).toMatchObject({ score: 42330, buys: 3, moves: 3 });
});

it.each([false, true])('233/316 keeps 325 coins and only tops up the 25,230-point remainder after fresh approval (retired=%s)', async retired => {
  const f = await fixture({ incident233: true, budgetReplay: 'top-up' });
  const root = f.f.root, now = Date.now();
  const market = Array.from({ length: 18 }, (_, i) => {
    const definitionId = 201 + i, price = 1100;
    return { ...safeItem({ source: 'market', definitionId, points: 830, rating: 84, price,
      quote: { source: 'futbin', definitionId, price, fetchedAt: now, expiresAt: now + 3600000 } }),
    purchaseMaxBuy: price, pricePolicy: { source: 'futbin' } };
  });
  const prior = await f.outer.read(f.context);
  const challenge = { ...f.plan.challenge, submittedScore: 39330, remainingScore: 45670 };
  const input = { challenge, policy: f.plan.policy, eligibility, market, mode: 'market', quoteSource: 'futbin', quoteAt: now };
  const { routes: [selected] } = await runStreamlinedRoutes(input, { budget: 20125, allowBudgetPartial: true });
  const plan = createStreamlinedPlan({ context: f.context, challenge, policy: input.policy,
    result: { ...expandStreamlinedRoute(selected, challenge), route: selected },
    execution: { purchaseAttempts: 3, partialWaitMs: 0, replannedAfter: prior.operationId,
      replanBudget: 20125, budgetPartial: true, purchaseScope: createStreamlinedPurchaseScope(input) } });
  const route = approvedStreamlinedPurchaseRoute(plan);
  const entries = market.map((item, index) => ({ key: `bought:${index}`, source: 'market', groupIndex: 0,
    itemId: 5000 + index, definitionId: item.definitionId, tradeId: String(6000 + index), price: 1100, cap: 1100, state: 'consumed' }));
  await f.outer.write({ ...prior, operationId: 'synthetic-settled-233-316', fingerprint: plan.fingerprint,
    plan, challenge, route, entries, demand: [18], fulfilled: [18], consumedIds: entries.map(e => e.itemId),
    submittedScore: 54270, spent: 19800, contribution: null, confirmedBatches: 1 });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 54270;
  // The old account cache may briefly contain an exact consumed identity.
  f.f.state.players = [{ id: entries[0].itemId, resourceId: entries[0].definitionId },
    ...f.f.state.players.filter(raw => [401, 402].includes(raw.id))];
  root.repositories.Item.club.items._collection = Object.fromEntries(f.f.state.players.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  const open = () => createFc27StreamlinedSession({ get: f.get, set: f.set, createExecution: f.execution,
    readClubForReplan: async () => Object.values(root.repositories.Item.club.items._collection),
    readMarketCandidates: async ({ input }) => {
      for (const item of market) input.registerMarketEntity(item, { _rating: 84, definitionId: item.definitionId, concept: true });
      return { market, pricePolicy: { source: 'futbin' } };
    },
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(root).challenge }),
    readInputs: (config, club) => readFc27StreamlinedInputs(root, config, club) });
  const checkpoint = await f.outer.read(f.context);
  const session = open();
  for (const [tab, mode] of [[session, 'inventory-market'], [session, 'market'], [open(), 'inventory-market']]) {
    const result = await finishNativeIo(tab.plan({ mode, sources: ['club'] }));
    expect([result.status, result.reason, result.remainingBudget, result.plan === null, result.liveExecutionEnabled])
      .toEqual(['unavailable', 'FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT', 325, true, false]);
    expect(await tab.contribute({ fingerprint: plan.fingerprint, budget: 20125, allowPartial: true }))
      .toMatchObject({ reason: 'FC27_STREAMLINED_PLAN_CHANGED' });
  }
  // If a valid affordable quote does exist, still preview it under the same
  // cap, without the stale consumed entity or any actual market write.
  market.push({ ...market[0], definitionId: 299, key: 'market:299:0', price: 300,
    purchaseMaxBuy: 300, quote: { ...market[0].quote, definitionId: 299, price: 300 } });
  const affordable = await finishNativeIo(session.plan({ sources: ['club'] }));
  expect(affordable).toMatchObject({ status: 'partial', purchaseCost: 300, remainingBudget: 325,
    plan: { execution: { replannedAfter: checkpoint.operationId, replanBudget: 325 } } });
  expect(affordable.plan.items.map(item => item.definitionId)).toEqual([299]);
  expect(await f.outer.read(f.context)).toEqual(checkpoint);
  expect(f.report()).toMatchObject({ score: 54270, buys: 0, moves: 0, contributedIds: [] });
  market.pop(); // Continue with the original 1,100-coin quotes.
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 59770;
  f.f.set.totalSubmittedScore = f.f.replies.set.totalSubmittedScore = 59770;
  root.crypto.randomUUID = () => 'synthetic-explicit-top-up';
  const previewTopUp = () => finishNativeIo(session.plan({ sources: ['club'] }, { additionalBudget: 1000 }));
  const preview = await previewTopUp();
  expect([preview.status, preview.purchaseCost, preview.progress?.submitted, preview.progress?.remaining])
    .toEqual(['partial', 1100, 59770, 24400]);
  expect(preview.plan.execution).toMatchObject({ replanBudget: 1325, priorPurchaseSpent: 19800,
    budgetAddition: { amount: 1000, priorRevision: checkpoint.revision, priorRemaining: 325 } });
  const approve = (p, acknowledgeBudgetAddition, budget = 1325) => finishNativeIo(session.contribute({
    fingerprint: p.plan.fingerprint, budget, batchIndices: [0], allowPartial: true, acknowledgeBudgetAddition }));
  expect(await approve(preview, false)).toMatchObject({ reason: 'FC27_STREAMLINED_BUDGET_ADDITION_CONFIRMATION_REQUIRED' });
  expect(await approve(preview, true, 1326)).toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_APPROVAL_REQUIRED' });
  expect(await f.outer.read(f.context)).toEqual(checkpoint);
  expect(f.report()).toMatchObject({ score: 59770, buys: 0, moves: 0, contributedIds: [] });
  await f.outer.write(checkpoint); // A concurrent journal revision invalidates approval.
  expect(await approve(preview, true)).toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_APPROVAL_CHANGED' });
  expect(f.report()).toMatchObject({ score: 59770, buys: 0, moves: 0, contributedIds: [] });
  if (retired) await f.outer.retire(await f.outer.read(f.context), null, 'user-replanned');
  const reviewed = await previewTopUp();
  f.f.replies.rows[0].submittedScore = 60000; // Live score changed while the preview stayed open.
  f.f.replies.set.totalSubmittedScore = 60000;
  expect(await approve(reviewed, true)).toMatchObject({ reason: 'FC27_STREAMLINED_PROGRESS_CHANGED' });
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
  f.f.replies.rows[0].submittedScore = f.f.replies.set.totalSubmittedScore = 59770;
  expect(await approve(reviewed, true)).toMatchObject({ status: 'partial', record: {
    submittedScore: 60600, spent: 1100, budget: 1325, plan: { execution: { priorPurchaseSpent: 19800 } } } });
  expect(await approve(reviewed, true)).toMatchObject({ reason: 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE' });
  expect(f.report()).toMatchObject({ score: 60600, buys: 1, moves: 1, spentNew: 1100 });
  expect(f.contributions.flat()).toHaveLength(1);
  expect(entries.map(row => row.itemId)).not.toContain(f.contributions.flat()[0]);
  f.f.challenge.submittedScore = 60600;
  expect(await finishNativeIo(open().plan({ sources: ['club'] }))).toMatchObject({
    remainingBudget: 225, budgetOffer: { remaining: 225, spent: 20900 } });
});

it('233/316 at 74,400 does not offer the 1,000-coin empty version again on Generate or reload', async () => {
  const f = await fixture({ incident233: true, budgetReplay: 'top-up' });
  const root = f.f.root, now = Date.now();
  const laporte = 212218, replacement = 213421;
  const version = (definitionId, price) => ({
    ...safeItem({ source: 'market', definitionId, price, points: 830, rating: 84,
      quote: { source: 'futbin', definitionId, price, fetchedAt: now, expiresAt: now + 3600000 } }),
    purchaseMaxBuy: price, pricePolicy: { source: 'futbin' } });
  let market = [version(laporte, 1000), version(replacement, 1100)];
  const prior = await f.outer.read(f.context);
  const challenge = { ...f.plan.challenge, submittedScore: 74400, remainingScore: 10600 };
  const input = { challenge, policy: f.plan.policy, eligibility, market, mode: 'market', quoteSource: 'futbin', quoteAt: now };
  const { routes: [selected] } = await runStreamlinedRoutes(input, { budget: 1325, allowBudgetPartial: true });
  const plan = createStreamlinedPlan({ context: f.context, challenge, policy: input.policy,
    result: { ...expandStreamlinedRoute(selected, challenge), route: selected },
    execution: { purchaseAttempts: 3, partialWaitMs: 0, replannedAfter: prior.operationId,
      replanBudget: 1325, priorPurchaseSpent: 38800, budgetPartial: true, purchaseScope: createStreamlinedPurchaseScope(input) } });
  const route = approvedStreamlinedPurchaseRoute(plan);
  const seeded = await f.outer.write({ ...prior, operationId: 'synthetic-supply-loop-233-316', fingerprint: plan.fingerprint,
    plan, challenge, route, entries: [], demand: initialStreamlinedPurchaseDemand(plan, route), fulfilled: route.groups.map(() => 0),
    consumedIds: [], submittedScore: 74400, spent: 0, budget: 1325, contribution: null, confirmedBatches: 0, supplyMisses: [laporte] });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 74400;
  f.f.set.totalSubmittedScore = f.f.replies.set.totalSubmittedScore = 74400;
  f.f.state.players = f.f.state.players.filter(raw => [401, 402].includes(raw.id));
  root.repositories.Item.club.items._collection = Object.fromEntries(f.f.state.players.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  root.crypto.randomUUID = () => 'synthetic-supply-replacement';
  const open = () => createFc27StreamlinedSession({ get: f.get, set: f.set, createExecution: f.execution,
    readMarketCandidates: async ({ input }) => {
      for (const item of market) input.registerMarketEntity(item, { _rating: 84, definitionId: item.definitionId, concept: true });
      return { market, pricePolicy: { source: 'futbin' } };
    },
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(root).challenge }),
    readInputs: config => readFc27StreamlinedInputs(root, config) });
  const session = open(), solve = (current = session) => finishNativeIo(current.plan({ sources: ['club'] }));
  for (const current of [session, open()]) {
    const result = await solve(current);
    expect([result.status, result.purchaseCost, result.excludedNoSupply, result.plan?.items[0]?.definitionId])
      .toEqual(['partial', 1100, 1, replacement]);
  }
  market = [market[0]];
  expect(await solve()).toMatchObject({ status: 'unavailable', reason: 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY',
    remainingBudget: 1325, excludedNoSupply: 1, plan: null, liveExecutionEnabled: false });
  expect(await f.outer.read(f.context)).toEqual(seeded);
  expect(f.report()).toMatchObject({ score: 74400, buys: 0, moves: 0, contributedIds: [] });
  market.push(version(replacement, 1100));
  const reviewed = await solve();
  expect(await finishNativeIo(session.contribute({ fingerprint: reviewed.plan.fingerprint, allowPartial: true, budget: 1325, batchIndices: [0] })))
    .toMatchObject({ reason: 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE', record: { submittedScore: 75230, spent: 1100 } });
  expect(f.buys.map(row => row.definitionId)).toEqual([replacement]);
  expect(f.contributions.flat()).toHaveLength(1);
  f.f.challenge.submittedScore = 75230;
  expect(await finishNativeIo(open().plan({ sources: ['club'] }, { additionalBudget: 1000 })))
    .toMatchObject({ remainingBudget: 1225, excludedNoSupply: 1, plan: { items: [{ definitionId: replacement }] } });
  vi.setSystemTime(now + 75 * 60 * 1000 + 1);
  market = market.map(item => ({ ...item, quote: { ...item.quote, fetchedAt: Date.now(), expiresAt: Date.now() + 3600000 } }));
  expect(await finishNativeIo(open().plan({ sources: ['club'] }, { additionalBudget: 1000 })))
    .toMatchObject({ remainingBudget: 1225, excludedNoSupply: 0, plan: { items: [{ definitionId: laporte }] } });
  expect(f.buys).toHaveLength(1); expect(f.contributions.flat()).toHaveLength(1);
});

it.each([
  { points: [830, 4100], picks: [1] },
  { points: [4100, 830, 830, 830], picks: [1, 2, 3] },
  { points: [830, 830, 830], picks: [0, 1, 2] },
])('233/316 resumes at 82,700 and contributes only necessary holdings ($points)', async ({ points, picks }) => {
  const f = await fixture({ incident233: true }), root = f.f.root, now = Date.now();
  const challenge = { ...f.plan.challenge, submittedScore: 80000, remainingScore: 5000 };
  const cards = points.map((score, index) => ({ id: 600 + index, resourceId: 700 + index, score, price: score === 4100 ? 2000 : 1000 }));
  const market = cards.map(({ resourceId: definitionId, score, price }) => ({
    ...safeItem({ source: 'market', definitionId, price, points: score, rating: score === 4100 ? 86 : 84,
      quote: { definitionId, source: 'futbin', price, fetchedAt: now, expiresAt: now + 3600000 } }),
    purchaseMaxBuy: price, pricePolicy: { source: 'futbin' },
  }));
  const input = { challenge, policy: f.plan.policy, eligibility, market, mode: 'market', quoteSource: 'futbin', quoteAt: now };
  const { routes: [selected] } = await runStreamlinedRoutes(input, { budget: 5525, allowBudgetPartial: true });
  const plan = createStreamlinedPlan({ context: f.context, challenge, policy: input.policy,
    result: { ...expandStreamlinedRoute(selected, challenge), route: selected },
    execution: { purchaseAttempts: 3, partialWaitMs: 0, purchaseScope: createStreamlinedPurchaseScope(input) } });
  const route = approvedStreamlinedPurchaseRoute(plan), prior = await f.outer.read(f.context);
  const spent = cards.reduce((sum, card) => sum + card.price, 0);
  const entries = cards.map(({ id, resourceId: definitionId, price }) => ({ key: `already-bought:${id}`, itemId: id, definitionId, price,
    source: 'market', groupIndex: route.groups.findIndex(group => group.items.some(item => item.definitionId === definitionId)),
    cap: price, tradeId: String(7000 + id), state: 'club' }));
  const demand = initialStreamlinedPurchaseDemand(plan, route).map((n, i) => Math.max(n, entries.filter(row => row.groupIndex === i).length));
  const seed = await f.outer.write({ ...prior, fingerprint: plan.fingerprint, plan, challenge,
    route, spent, budget: 5525, submittedScore: 82700, confirmedBatches: 1, contribution: null,
    demand, fulfilled: route.groups.map(() => 0), entries });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 82700;
  f.f.set.totalSubmittedScore = f.f.replies.set.totalSubmittedScore = 82700;
  f.f.state.players = [...f.f.state.players.filter(raw => [401, 402].includes(raw.id)), ...cards];
  f.f.state.playerFactsById = Object.fromEntries(cards.map(card => [card.id, { sbsScore: card.score, _rating: card.score === 4100 ? 86 : 84 }]));
  root.repositories.Item.club.items._collection = Object.fromEntries(f.f.state.players.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  const purchase = { approved: true, fingerprint: plan.fingerprint, budget: 5525 };
  const execution = await f.execution();
  const recovery = await finishNativeIo(execution.recoverPurchase(challenge));
  expect(recovery, recovery.reason).toMatchObject({ status: 'recovered', record: { submittedScore: 82700, spent } });
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
  const result = await finishNativeIo(execution.purchase(plan, purchase));
  const ids = picks.map(i => cards[i].id), kept = cards.filter(card => !ids.includes(card.id)).map(card => card.id);
  expect(result, result.reason).toMatchObject({ status: 'completed', record: { spent, budget: 5525, consumedIds: ids, confirmedBatches: 2 } });
  expect(f.allAttempts).toEqual([ids]);
  expect(f.contributions).toEqual([ids]);
  expect(f.f.state.players.map(card => card.id)).toEqual([401, 402, ...kept]);
  expect(await f.outer.read(f.context)).toEqual(result.record);
  expect(result.record.entries.filter(row => row.state === 'club')).toEqual(seed.entries.filter(row => kept.includes(row.itemId)));
  expect(streamlinedPurchaseAudit(result.record)).toMatchObject({ pendingWriteCount: 0, unconsumedPurchaseCount: kept.length, purchasesSettled: true });
  expect(streamlinedPurchaseReservedIds(result.record)).toEqual([]);
  const reload = await f.execution();
  expect(await finishNativeIo(reload.recoverPurchase({ ...challenge, setId: 234, id: 317 }))).toMatchObject({ status: 'absent' });
  expect(await finishNativeIo(reload.purchase(plan, purchase))).toMatchObject({ status: 'completed', record: { spent, consumedIds: ids } });
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: ids });
  expect(f.allAttempts).toEqual([ids]);
});

it('298/413 replaces conflicting Transfer material after recovery without a second purchase or contribution', async () => {
  const f = await fixture({ incident233: true, replay298: true }), root = f.f.root, now = Date.now();
  const challenge = { ...f.plan.challenge, submittedScore: 72420, remainingScore: 27580 };
  const acquired = [{ id: 601, resourceId: 210035, score: 2100, rating: 85, price: 1700 },
    { id: 602, resourceId: 259287, score: 5500, rating: 87, price: 4700 }];
  const market = acquired.map(({ resourceId: definitionId, score, price, rating }) => ({
    ...safeItem({ source: 'market', definitionId, price, points: score, rating,
      quote: { definitionId, source: 'futbin', price, fetchedAt: now, expiresAt: now + 3600000 } }),
    purchaseMaxBuy: price, pricePolicy: { source: 'futbin' },
  }));
  const prior = await f.outer.read(f.context);
  const input = { challenge, policy: f.plan.policy, eligibility, market, mode: 'market', quoteSource: 'futbin', quoteAt: now };
  const { routes: [selected] } = await runStreamlinedRoutes(input);
  const plan = createStreamlinedPlan({ context: f.context, challenge, policy: input.policy,
    result: { ...expandStreamlinedRoute(selected, challenge), route: selected },
    execution: { purchaseAttempts: 3, partialWaitMs: 0, purchaseScope: createStreamlinedPurchaseScope(input) } });
  const route = approvedStreamlinedPurchaseRoute(plan);
  const entries = acquired.map(({ id, resourceId: definitionId, price }) => ({ key: `already-bought:${id}`, itemId: id, definitionId, price,
    source: 'market', groupIndex: route.groups.findIndex(group => group.items.some(item => item.definitionId === definitionId)),
    cap: price, tradeId: String(7000 + id), state: 'club' }));
  const saved = await f.outer.write({ ...prior, fingerprint: plan.fingerprint, plan, challenge, route, entries,
    spent: 6400, budget: 10810, submittedScore: 72420, contribution: null, inventoryReplanRequired: true,
    demand: initialStreamlinedPurchaseDemand(plan, route), fulfilled: route.groups.map(() => 0) });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 72420;
  f.f.set.totalSubmittedScore = f.f.replies.set.totalSubmittedScore = 72420;
  const club = [...acquired,
    { id: 603, resourceId: 242001, score: 5500, rating: 87 }, { id: 604, resourceId: 242002, score: 8300, rating: 88 },
    { id: 605, resourceId: 242003, score: 5500, rating: 87 }, { id: 606, resourceId: 242004, score: 830, rating: 84 },
    { id: 401, resourceId: 245830, score: 8300, rating: 88 }, { id: 402, resourceId: 240714, score: 2100, rating: 85 }];
  f.f.state.players = club;
  f.f.state.playerFactsById = Object.fromEntries(club.map(card => [card.id, { sbsScore: card.score, _rating: card.rating }]));
  root.repositories.Item.club.items._collection = Object.fromEntries(club.map(raw => [raw.id, root.factories.Item.createItem(raw)]));
  Object.assign(root.AuctionTradeStateEnum, expiredTransfer.enums);
  root.repositories.Item.getTransferItems = () => club.slice(-2).map(card => ({
    ...root.factories.Item.createItem(card), ...structuredClone(expiredTransfer.item),
    id: card.id + 100, definitionId: card.resourceId, resourceId: card.resourceId, utasPile: 5,
    sbsScore: card.score, _rating: card.rating, tradable: true,
  }));
  const readTransferClubConflicts = vi.fn((ids, check, onProgress) =>
    readFc27StreamlinedTransferClubConflicts(root, ids, check, { onProgress }));
  const open = () => createFc27StreamlinedSession({ get: f.get, set: f.set, createExecution: f.execution,
    readClubForReplan: async () => club.map(raw => root.factories.Item.createItem(raw)), readTransferClubConflicts,
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(root).challenge }),
    readInputs: (config, freshClub) => readFc27StreamlinedInputs(root, config, freshClub) });
  const original = open();
  expect(await finishNativeIo(original.recover())).toMatchObject({ status: 'replan-required', record: { submittedScore: 72420, spent: 6400 } });
  expect(await finishNativeIo(original.archiveHistory())).toMatchObject({ status: 'archived' });
  const session = open();
  const revised = await finishNativeIo(session.plan({ mode: 'inventory-market', sources: ['club', 'transfer'] }));
  expect(revised, revised.reason).toMatchObject({ status: 'ready', remainingBudget: 4410, purchaseCost: 0,
    inventorySelection: { transfer: { readCount: 2, eligibleCount: 0, clubConflicts: 2 } },
    plan: { challenge: { id: 413, setId: 298, submittedScore: 72420 }, execution: { priorPurchaseSpent: 6400, replanBudget: 4410 } } });
  expect(readTransferClubConflicts).toHaveBeenCalledExactlyOnceWith([245830, 240714], expect.any(Function), expect.any(Function));
  const ids = revised.plan.items.map(item => item.id);
  expect([...ids].sort()).toEqual([601, 602, 603, 604, 605, 606]);
  expect(f.allAttempts).toEqual([]); expect(f.buys).toEqual([]); expect(f.moves).toEqual([]);
  const approve = { fingerprint: revised.plan.fingerprint, batchIndices: [0], allowPartial: true, budget: 4410 };
  expect(await finishNativeIo(session.contribute(approve))).toMatchObject({ status: 'completed' });
  await finishNativeIo(open().recover());
  expect(f.allAttempts).toEqual([ids]); expect(f.contributions).toEqual([ids]);
  expect(f.buys).toEqual([]); expect(f.moves).toEqual([]);
  expect((await f.outer.readRetired(f.context))[0].record.spent).toBe(saved.spent);
  expect(f.f.state.players.map(card => card.id)).toEqual([401, 402]);
});

it('ends a checked plan for this SBC, releases its two Club purchases and fences the old approval across reload', async () => {
  const f = await fixture(), { previous } = await withMissingClubStock(f, { exhaustedBudget: true });
  const before = f.report();
  const readClubForReplan = vi.fn(async check => {
    check(); return f.f.state.players.map(raw => f.f.root.factories.Item.createItem(raw));
  });
  const session = () => createFc27StreamlinedSession({
    get: f.get, set: f.set, createExecution: f.execution, readClubForReplan,
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(f.f.root).challenge }),
    readInputs: (config, freshClub) => readFc27StreamlinedInputs(f.f.root, config, freshClub),
  });
  const originalSession = session();
  const recovery = await finishNativeIo(originalSession.recover());
  expect(recovery).toMatchObject({ status: 'recovered', historyAction: { canArchive: true, kind: 'restart' } });
  const challenge = readFc27StreamlinedInputs(f.f.root).challenge;
  expect(await finishNativeIo(originalSession.archiveHistory())).toMatchObject({ status: 'archived' });
  const reloaded = await f.execution();
  expect(await reloaded.recoverPurchase(challenge)).toMatchObject({ status: 'absent' });
  expect(await reloaded.journal.read(f.context)).toBeNull();
  const [archived] = await f.outer.readRetired(f.context);
  expect(archived.record).toEqual(recovery.record);
  expect(await f.outer.reservedIds(f.context)).toEqual(previous.consumedIds);
  expect(await finishNativeIo(reloaded.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 })))
    .toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_HISTORY_RETIRED' });
  expect(f.report()).toEqual(before);
  const newSession = session();
  const next = await finishNativeIo(newSession.plan({ mode: 'inventory', sources: ['club'] }));
  expect(next).toMatchObject({ status: 'partial', plan: { challenge: { submittedScore: 10550 }, purchaseCost: 0 } });
  expect(next.plan.items.map(item => item.id).sort()).toEqual([101, 102]);
  expect(readClubForReplan).toHaveBeenCalledOnce();
  expect(f.report()).toEqual(before);
  const approval = { fingerprint: next.plan.fingerprint, batchIndices: [0], allowPartial: true };
  expect(await finishNativeIo(newSession.contribute(approval))).toMatchObject({ status: 'partial', record: { submittedScore: 12210 } });
  expect(f.buys).toHaveLength(0); expect(f.contributions.flat().sort()).toEqual([101, 102]);
});

it('cancels a settled plan despite a score mismatch without reading EA progress or repeating writes', async () => {
  const f = await fixture(), forbidden = vi.fn(() => { throw Error('No native initialization during cancellation'); });
  const execution = await f.execution(f.context, null, { localOnly: true,
    createMaintenance: forbidden, createProvider: forbidden, createPurchaseAdapter: forbidden });
  const saved = await f.outer.read(f.context), inner = await f.inner.read(f.context), before = f.report();
  f.f.challenge.submittedScore = 9000;
  f.f.replies.rows[0].submittedScore = 9000;
  const challenge = readFc27StreamlinedInputs(f.f.root).challenge;
  f.f.calls.length = 0;
  expect(await execution.inspectCancellation(challenge)).toMatchObject({ canCancel: true });
  expect(await execution.cancelPlan(challenge)).toMatchObject({ status: 'cancelled' });
  expect(forbidden).not.toHaveBeenCalled();
  expect(f.f.calls).toEqual([]);
  expect(f.report()).toEqual({ ...before, score: 9000 });
  expect(await f.outer.read(f.context)).toEqual(saved);
  expect(await f.outer.readRetired(f.context)).toMatchObject([{ reason: 'user-cancelled', record: saved, contributionJournal: inner }]);
  expect(await f.outer.reservedIds(f.context)).toEqual(saved.consumedIds);
  const reload = await f.execution();
  expect(await cancellationSession(f).inspectCancellation()).toMatchObject({ draftOnly: true });
  expect(await finishNativeIo(reload.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: saved.budget })))
    .toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_HISTORY_RETIRED' });
  expect(f.buys).toEqual([]); expect(f.contributions).toEqual([]);
});

function cancellationSession(f, options = {}) {
  return createFc27StreamlinedSession({ get: f.get, set: f.set, createExecution: f.execution,
    createCancellation: context => f.execution(context, null, { localOnly: true }),
    inspect: () => ({ context: f.context, challenge: readFc27StreamlinedInputs(f.f.root).challenge }),
    readInputs: (config, freshClub) => readFc27StreamlinedInputs(f.f.root, config, freshClub), ...options });
}

it('cancels 265/360 after a separate Transfer contribution and replans from the page score on reload', async () => {
  const f = await fixture({ incident360: true });
  const old = await f.outer.read(f.context);
  const entries = old.entries.map(row => ({ ...row, state: 'consumed' }));
  const saved = await f.outer.write({ ...old, entries, submittedScore: 49000, consumedIds: entries.map(row => row.itemId),
    fulfilled: old.fulfilled.map((_, i) => entries.filter(row => row.groupIndex === i).length) });
  const inner = await seedTransferContribution(f.inner, saved.challenge);
  f.f.root.repositories.Item.getUnassignedItems = () => [];
  f.f.root.repositories.Item.getTransferItems = () => [];
  expect(streamlinedPurchaseAudit(saved)).toMatchObject({ purchasesSettled: true });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 5500;
  const session = cancellationSession(f);
  expect(await session.plan({ mode: 'inventory', sources: ['club'] })).toMatchObject({ reason: 'FC27_STREAMLINED_PROGRESS_CHANGED' });
  const recovered = await finishNativeIo(session.recover());
  expect(recovered, recovered.reason).toMatchObject({ status: 'observed', record: { submittedScore: 48100 } });
  f.f.calls.length = 0;
  const before = f.report();
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, savedScore: 49000, contributionScore: 48100,
    challenge: { id: 360, setId: 265, submittedScore: 5500 } });
  await expect(f.outer.retire(saved, inner, 'user-replanned')).rejects.toThrow('PURCHASE_RECOVERY_REQUIRED');
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled' });
  expect(f.f.calls).toEqual([]);
  expect(await f.outer.readRetired(f.context)).toEqual([{ reason: 'user-cancelled', at: expect.any(Number), record: saved, contributionJournal: inner }]);
  expect(await f.outer.reservedIds(f.context)).toEqual([...saved.consumedIds, 301, 302, 303, 304, 305]);
  const reloaded = cancellationSession(f, { readClubForReplan: async () =>
    [101, 301, 401].map(id => f.f.root.factories.Item.createItem({ id, resourceId: id === 101 ? 201 : 501 })) });
  expect(await reloaded.inspectCancellation()).toMatchObject({ draftOnly: true });
  expect(await finishNativeIo(reloaded.recover())).toMatchObject({ status: 'absent' });
  const next = await finishNativeIo(reloaded.plan({ mode: 'inventory', sources: ['club'] }));
  expect(next, next.reason).toMatchObject({ status: 'partial', plan: { challenge: { submittedScore: 5500, remainingScore: 54500 } } });
  expect(next.plan.items.map(row => row.id)).toEqual([401]);
  expect(f.report()).toEqual(before);
});

it.each(['child', 'receipt', 'replacement', 'score'])('keeps independent contribution evidence when %s is inconsistent', async mismatch => {
  const f = await fixture(), target = f.plan.challenge;
  const inner = await seedTransferContribution(f.inner, mismatch === 'child' ? { ...target, id: 62 } : target,
    { start: 500, points: 500 });
  if (mismatch === 'receipt') delete inner.batches[0].receipt;
  if (mismatch === 'replacement') delete inner.batches[0].replacementsConfirmed;
  if (mismatch === 'score') inner.submittedScore++;
  await f.inner.write(f.context, inner, inner.revision);
  const session = cancellationSession(f), before = structuredClone(f.memory);
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, previewOnly: true });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: true });
  expect(f.memory).toEqual(before);
});

it('exits a confirmed purchase run after progress drift, then uses the current score on reload', async () => {
  const f = await fixture({ fault: 'no-supply' });
  const result = await finishNativeIo((await f.execution()).purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  expect(result.record.submittedScore).toBe(12210);
  expect(streamlinedPurchaseAudit(result.record)).toMatchObject({ pendingWriteCount: 0, unconsumedPurchaseCount: 0 });
  expect((await f.inner.read(f.context)).batches[0].state).toBe('confirmed');
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 9000;
  const session = cancellationSession(f);
  expect(await finishNativeIo(session.plan({ mode: 'inventory', sources: ['club'] })))
    .toMatchObject({ reason: 'FC27_STREAMLINED_PROGRESS_CHANGED' });
  f.f.calls.length = 0;
  const before = f.report();
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, savedScore: 12210, challenge: { submittedScore: 9000 } });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled' });
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked' });
  expect(f.f.calls).toEqual([]);
  const reloaded = cancellationSession(f, { readClubForReplan: async () =>
    [101, 102, 103].map(id => f.f.root.factories.Item.createItem({ id, resourceId: id + 100 })) });
  expect(await reloaded.inspectCancellation()).toMatchObject({ draftOnly: true });
  const next = await finishNativeIo(reloaded.plan({ mode: 'inventory', sources: ['club'] }));
  expect(next).toMatchObject({ status: 'partial', plan: { challenge: { submittedScore: 9000 } } });
  expect(next.plan.items.map(row => row.id)).toEqual([103]);
  expect(await f.outer.readRetired(f.context)).toHaveLength(1);
  expect(f.report()).toEqual(before);
});

const syntheticMarket = (root, saved) => async ({ input }) => {
  const market = saved.route.groups.filter(group => group.source === 'market')
    .flatMap(group => group.items).filter(row => row.definitionId >= 203 && row.definitionId <= 206);
  for (const item of market) input.registerMarketEntity(item, {
    ...root.factories.Item.createItem({ id: 0, resourceId: item.definitionId }), concept: true });
  return { market, pricePolicy: { source: 'futbin' } };
};

it('cancels without carrying the old cap or supply misses into a newly approved mixed plan', async () => {
  const f = await fixture(), root = f.f.root;
  root.crypto.randomUUID = () => 'synthetic-after-cancellation';
  const saved = await f.outer.read(f.context);
  await f.outer.write({ ...saved, budget: saved.spent + 150, supplyMisses: [203, 204, 205, 206] });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 9000;
  const readClubForReplan = vi.fn(async check => {
    check(); return f.f.state.players.map(raw => root.factories.Item.createItem(raw));
  });
  const session = cancellationSession(f, { readClubForReplan, readMarketCandidates: syntheticMarket(root, saved) });
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled' });
  const next = await finishNativeIo(session.plan({ mode: 'inventory-market', objective: 'inventory-first', sources: ['club'] }));
  expect(next, next.reason).toMatchObject({ status: 'ready', plan: { challenge: { submittedScore: 9000 } } });
  expect(next.plan.items.filter(item => item.source === 'inventory').map(item => item.id).sort()).toEqual([101, 102]);
  expect(readClubForReplan).toHaveBeenCalledOnce();
  expect(next.purchaseCost).toBeGreaterThan(150);
  expect(next.plan.execution.replannedAfter).toBe(saved.operationId);
  for (const key of ['priorPurchaseSpent', 'replanBudget', 'carriedSupplyMisses']) expect(next.plan.execution[key]).toBeUndefined();
  expect(next.budgetOffer).toBeNull();
  expect(await session.contribute({ fingerprint: f.plan.fingerprint, budget: saved.budget })).toMatchObject({ status: 'blocked' });
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
  const executed = await finishNativeIo(session.contribute({ fingerprint: next.plan.fingerprint, batchIndices: [0], budget: 7500 }));
  expect(executed, JSON.stringify({ reason: executed.reason, report: f.report(), events: f.events.slice(-4),
    inner: (await f.inner.read(f.context))?.batches.map(b => b.state) })).toMatchObject({ status: 'completed', record: { budget: 7500 } });
  expect(executed.record.spent).toBe(f.report().spentNew);
  expect(f.buys.length).toBeGreaterThan(0);
  expect(f.report().contributedIds).toEqual(expect.arrayContaining([101, 102]));
});

it('fences a preview from another tab which still spends the cancelled budget', async () => {
  const f = await fixture({ fault: 'no-supply' });
  await finishNativeIo((await f.execution()).purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  const saved = await f.outer.read(f.context);
  f.f.challenge.submittedScore = saved.submittedScore;
  const old = await f.outer.write({ ...saved, supplyMisses: [], supplyMissEvidence: [] });
  const other = cancellationSession(f, { readMarketCandidates: syntheticMarket(f.f.root, old) });
  const { plan: stale } = await finishNativeIo(other.plan({ mode: 'market', sources: ['club'] }));
  expect(stale?.execution?.replanBudget).toBe(old.budget - old.spent);
  const session = cancellationSession(f);
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled' });
  const before = f.report();
  f.f.root.crypto.randomUUID = () => 'stale-budget';
  const replay = await finishNativeIo(other.contribute({ fingerprint: stale.fingerprint, batchIndices: [0],
    budget: stale.execution.replanBudget }));
  expect(replay.reason).toBe('FC27_STREAMLINED_PURCHASE_APPROVAL_CHANGED');
  expect(await f.outer.read(f.context)).toEqual(old);
  expect(f.report()).toEqual(before);
});

it('does not publish cancellation after a child switch during the history copy; retry keeps one archive', async () => {
  const f = await fixture(), original = readFc27StreamlinedInputs(f.f.root).challenge;
  let challenge = original;
  const session = cancellationSession(f, { inspect: () => ({ context: f.context, challenge }),
    createCancellation: context => f.execution(context, null, { localOnly: true, set: async (key, value) => {
      await f.set(key, value);
      if (key.includes(':history:')) challenge = { ...original, id: 62 };
    } }) });
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true });
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked' });
  expect(await f.outer.readRetired(f.context)).toEqual([]);
  const retry = cancellationSession(f);
  expect(await retry.inspectCancellation()).toMatchObject({ canCancel: true });
  expect(await retry.cancelPlan()).toMatchObject({ status: 'cancelled' });
  expect(await f.outer.readRetired(f.context)).toHaveLength(1);
});

async function lostPurchase(state, innerState = 'rejected') {
  const f = await fixture({ incident317: true, innerState });
  const old = await f.outer.read(f.context);
  old.entries.find(e => e.itemId === 101).state = state;
  if (state === 'buy-pending') old.spent -= 850;
  const saved = await f.outer.write(old);
  f.f.state.players = f.f.state.players.filter(row => row.id !== 101);
  const session = cancellationSession(f, { diagnosticLog: { record: row => f.events.push(row) } });
  return { f, saved, session };
}

it.each(['buy-pending', 'bought', 'move-pending', 'club'])('317: explicitly isolates a missing %s receipt, reloads, then contributes only fresh stock', async state => {
  const { f, saved, session } = await lostPurchase(state);
  const before = structuredClone(f.memory);
  for (const action of [() => session.recover(), () => session.plan({ mode: 'inventory' })]) {
    const result = await finishNativeIo(action());
    expect(result).toMatchObject({ status: 'recovery-required', reason: 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED' });
  }
  expect(f.events).toContainEqual(expect.objectContaining({ event: 'recovery', phase: state, definitionId: 201, setId: 317 }));
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, isolation: { phase: state, definitionId: 201 } });
  expect(f.memory).toEqual(before);
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: false, reason: 'FC27_STREAMLINED_PURCHASE_ISOLATED' });
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked' });
  expect(await f.outer.readRetired(f.context)).toMatchObject([{ reason: 'user-isolated', record: saved }]);
  expect(await f.outer.reservedIds(f.context)).toEqual(expect.arrayContaining([...saved.consumedIds, 101]));
  await expect(f.outer.assertAvailable(f.context, saved.challenge, [{ id: 301, replaceWith: { id: 101 } }])).rejects.toThrow('MATERIAL_RESERVED');
  await expect(f.outer.assertAvailable(f.context, saved.challenge, [{ source: 'market', itemId: 9001, definitionId: 201 }])).rejects.toThrow('MATERIAL_RESERVED');
  const root = f.f.root;
  for (let id = 101; id <= 111; id++) {
    if (id !== 102) f.f.state.players.push({ id, resourceId: id + 100 });
    root.repositories.Item.club.items._collection[id] = root.factories.Item.createItem({ id, resourceId: id + 100 });
  }
  const readProgressForReplan = vi.fn((challenge, stopped) => createFc27StreamlinedProgressReader(root).read(challenge, { stopped }));
  const readClubForReplan = vi.fn(async () => Object.values(root.repositories.Item.club.items._collection));
  const reloadInventory = vi.fn(async check => check());
  const next = cancellationSession(f, { readProgressForReplan, readClubForReplan, reloadInventory });
  expect(await finishNativeIo(next.recover())).toMatchObject({ status: 'absent' });
  const result = await finishNativeIo(next.plan({ mode: 'inventory' }));
  expect(result, result.reason).toMatchObject({ status: 'ready', liveExecutionEnabled: true,
    plan: { challenge: { submittedScore: 27500, remainingScore: 7500 }, execution: { replannedAfter: saved.operationId } } });
  expect(readProgressForReplan).toHaveBeenCalledOnce();
  expect(readClubForReplan).toHaveBeenCalledOnce();
  expect(reloadInventory).toHaveBeenCalledOnce();
  expect(result.plan.items.map(item => item.id)).not.toContain(101);
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
  const executed = await finishNativeIo(next.contribute({ fingerprint: result.plan.fingerprint, batchIndices: [0] }));
  expect(executed, executed.reason).toMatchObject({ status: 'completed' });
  expect(f.report().contributedIds).not.toContain(101);
  expect(f.report().contributedIds).toHaveLength(10);
});

it('317: never reports isolation after a failed archive; retry keeps the original purchase evidence', async () => {
  const { f, saved } = await lostPurchase('move-pending');
  let failWrite = true;
  const session = cancellationSession(f, { createCancellation: context => f.execution(context, null, {
    localOnly: true, set: async (key, value) => {
      if (failWrite && key.endsWith(':retired')) throw Error('storage full');
      await f.set(key, value);
    },
  }) });
  await finishNativeIo(session.recover());
  expect((await session.inspectCancellation()).isolation).toBeTruthy();
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked', reason: 'FC27_STREAMLINED_PURCHASE_JOURNAL_WRITE_FAILED' });
  expect(await f.outer.readRetired(f.context)).toHaveLength(0);
  expect(await f.outer.read(f.context)).toEqual(saved);
  failWrite = false;
  await session.inspectCancellation();
  expect(await session.cancelPlan()).toMatchObject({ reason: 'FC27_STREAMLINED_PURCHASE_ISOLATED' });
  expect(await f.outer.isolatedVersions(f.context, saved.challenge)).toEqual(new Set([201]));
  expect(await f.outer.isolatedVersions(f.context, { ...saved.challenge, id: 62 })).toEqual(new Set());
  await expect(f.outer.assertAvailable(f.context, { ...saved.challenge, id: 62 }, [{ id: 101 }])).rejects.toThrow('MATERIAL_RESERVED');
  const key = streamlinedPurchaseKey(f.context) + ':retired', packed = f.memory.get(key);
  expect(packed.fcatStorage).toBeTruthy();
  const snapshot = await f.outer.readRetired(f.context);
  snapshot[0].record.entries.length = 0;
  expect(await f.outer.isolatedVersions(f.context, saved.challenge)).toEqual(new Set([201]));
  f.memory.set(key, { ...packed, bytes: packed.bytes + 1 });
  await expect(f.outer.readRetired(f.context)).rejects.toThrow('PURCHASE_JOURNAL_READ_FAILED');
  f.memory.set(key, []);
  expect(await f.outer.isolatedVersions(f.context, saved.challenge)).toEqual(new Set());
  f.memory.set(key, packed);
  expect(await f.outer.isolatedVersions(f.context, saved.challenge)).toEqual(new Set([201]));
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
});

it('317: fences an old approval and skips the isolated version in a fresh mixed purchase', async () => {
  const { f, saved, session } = await lostPurchase('buy-pending');
  await finishNativeIo(session.recover());
  await session.inspectCancellation();
  await session.cancelPlan();
  const oldResult = await finishNativeIo((await f.execution()).purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: saved.budget }));
  expect(oldResult.reason).toBe('FC27_STREAMLINED_PURCHASE_HISTORY_RETIRED');
  const root = f.f.root;
  root.crypto.randomUUID = () => 'mixed-after-isolation';
  for (let id = 501; id <= 506; id++) {
    const raw = { id, resourceId: id + 300 };
    f.f.state.players.push(raw);
    root.repositories.Item.club.items._collection[id] = root.factories.Item.createItem(raw);
  }
  const next = cancellationSession(f, {
    readProgressForReplan: async challenge => ({ fresh: true, challenge }),
    readClubForReplan: async () => f.f.state.players.map(raw => root.factories.Item.createItem(raw)),
    readMarketCandidates: async ({ input }) => {
      const market = saved.route.groups.filter(group => group.source === 'market')
        .flatMap(group => group.items).filter(row => row.definitionId <= 206);
      expect(market.some(row => row.definitionId === 201)).toBe(true);
      for (const item of market) input.registerMarketEntity(item, { ...root.factories.Item.createItem({ id: 0, resourceId: item.definitionId }), concept: true });
      return { market, pricePolicy: { source: 'futbin' } };
    },
  });
  const result = await finishNativeIo(next.plan({ mode: 'inventory-market', sources: ['club'] }));
  expect(result, result.reason).toMatchObject({ status: 'ready', liveExecutionEnabled: true });
  expect(result.plan.items.some(row => row.source === 'market')).toBe(true);
  expect(result.plan.items.filter(row => row.source === 'inventory').map(row => row.id)).toContain(102);
  expect(result.plan.execution.purchaseScope.groups.flatMap(g => g.items).map(i => i.definitionId)).not.toContain(201);
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
  const executed = await finishNativeIo(next.contribute({ fingerprint: result.plan.fingerprint, budget: 8568 }));
  expect(executed, executed.reason).toMatchObject({ status: 'completed' });
  expect(f.buys.length).toBeGreaterThan(0);
  expect(f.buys.map(row => row.definitionId)).not.toContain(201);
  expect(await f.outer.readRetired(f.context)).toMatchObject([{ reason: 'user-isolated', record: saved }]);
});

it('317: keeps unknown contributions protected and refuses stale isolation or stale EA progress', async () => {
  const blocked = await lostPurchase('buy-pending', 'unknown');
  await finishNativeIo(blocked.session.recover());
  expect(await blocked.session.inspectCancellation()).toMatchObject({ previewOnly: true });
  const { f, saved, session } = await lostPurchase('buy-pending');
  await finishNativeIo(session.recover());
  expect((await session.inspectCancellation()).isolation).toBeTruthy();
  await f.outer.write(saved);
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked', reason: 'FC27_STREAMLINED_CANCEL_PLAN_CHANGED' });
  expect(await f.outer.readRetired(f.context)).toEqual([]);
  await finishNativeIo(session.recover());
  await session.inspectCancellation(); await session.cancelPlan();
  const next = cancellationSession(f, { readProgressForReplan: async challenge => ({ fresh: true, challenge: { ...challenge, submittedScore: 30000 } }) });
  expect(await finishNativeIo(next.plan({ mode: 'inventory' }))).toMatchObject({ status: 'blocked', reason: 'FC27_STREAMLINED_REPLAN_PROGRESS_CHANGED' });
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
});

it.each(['buy-pending', 'bought', 'move-pending', 'pending', 'unknown'])('keeps %s evidence active when cancellation is unsafe', async state => {
  const contribution = ['pending', 'unknown'].includes(state);
  const f = await fixture({ innerState: contribution ? state : 'rejected' });
  if (!contribution) {
    const saved = await f.outer.read(f.context), item = saved.entries.find(row => row.itemId === 101);
    item.state = state;
    if (state === 'buy-pending') saved.spent -= item.price;
    await f.outer.write(saved);
  }
  const before = structuredClone(f.memory), session = cancellationSession(f);
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, previewOnly: true, reason: contribution
    ? 'FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING' : 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED' });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: true });
  expect(f.memory).toEqual(before);
  f.f.root.repositories.Item.club.items._collection[103] = f.f.root.factories.Item.createItem({ id: 103, resourceId: 203 });
  f.f.challenge.submittedScore = f.f.replies.rows[0].submittedScore = 9000;
  const next = await finishNativeIo(session.plan({ mode: 'inventory', sources: ['club'] }));
  expect(next, next.reason).toMatchObject({ liveExecutionEnabled: false, executionReason: 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY',
    plan: { challenge: { submittedScore: 9000 } } });
  expect(next.plan.items.map(row => row.id)).not.toContain(101);
  expect(await session.contribute({ fingerprint: next.plan.fingerprint, batchIndices: [0], allowPartial: true })).toMatchObject({ status: 'blocked' });
  expect(f.memory).toEqual(before);
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
});

it('allows cancelling an unreadable purchase record and switching routes without enabling execution', async () => {
  const f = await fixture(), old = await f.outer.read(f.context);
  f.memory.set(streamlinedPurchaseKey(f.context), { schema: 0 });
  const before = structuredClone(f.memory), createExecution = vi.fn(f.execution);
  const session = cancellationSession(f, { createExecution, readMarketCandidates: syntheticMarket(f.f.root, old) });
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, previewOnly: true });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: true });
  session.clearPreview();
  const next = await finishNativeIo(session.plan({ mode: 'market', sources: ['club'] }));
  expect(next, next.reason).toMatchObject({ status: 'ready', liveExecutionEnabled: false });
  const switched = await session.selectRoute(next.routes.at(-1).id);
  expect(switched).toMatchObject({ liveExecutionEnabled: false, executionReason: 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY' });
  expect(await session.contribute({ fingerprint: switched.plan.fingerprint, budget: 7500 })).toMatchObject({ status: 'blocked' });
  expect(createExecution).not.toHaveBeenCalled();
  expect(f.memory).toEqual(before);
});

it('still cancels for preview when the history write fails, then retries a durable cancellation', async () => {
  const f = await fixture(), before = structuredClone(f.memory);
  let full = true;
  const session = cancellationSession(f, { createCancellation: context => f.execution(context, null, {
    localOnly: true, set: async (key, value) => {
      if (full) throw Error('storage full');
      await f.set(key, value);
    },
  }) });
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, savedScore: 10550 });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: true });
  expect(f.memory).toEqual(before);
  expect(await finishNativeIo(session.plan({ mode: 'inventory', sources: ['club'] }))).toMatchObject({
    status: 'partial', liveExecutionEnabled: false, executionReason: 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY',
  });
  full = false;
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true, savedScore: 10550 });
  expect(await session.cancelPlan()).toMatchObject({ status: 'cancelled', reason: 'FC27_STREAMLINED_PLAN_CANCELLED' });
  expect(await f.outer.readRetired(f.context)).toHaveLength(1);
  expect(f.report()).toMatchObject({ buys: 0, moves: 0, contributedIds: [] });
});

it.each(['stop', 'account', 'child', 'inner', 'outer'])('refuses stale cancellation after %s changes', async change => {
  const f = await fixture(), origin = { context: f.context, challenge: readFc27StreamlinedInputs(f.f.root).challenge };
  const session = cancellationSession(f, { inspect: () => origin });
  expect(await session.inspectCancellation()).toMatchObject({ canCancel: true });
  if (change === 'stop') session.stop();
  if (change === 'account') origin.context = { ...f.context, personaId: 'other' };
  if (change === 'child') origin.challenge = { ...origin.challenge, id: 62 };
  if (change === 'inner') {
    const inner = await f.inner.read(f.context);
    inner.batches[0].state = 'unknown';
    await f.inner.write(f.context, inner, inner.revision);
  }
  if (change === 'outer') await f.outer.write(await f.outer.read(f.context));
  const before = structuredClone(f.memory);
  expect(await session.cancelPlan()).toMatchObject({ status: 'blocked' });
  expect(f.memory).toEqual(before);
  expect(f.report()).toMatchObject({ held: false, buys: 0, moves: 0, contributedIds: [] });
});

it('recovers a missing-stock checkpoint interruption without sending the original batch', async () => {
  const f = await fixture({ fault: 'skip-checkpoint' });
  const { previous, stock } = await withMissingClubStock(f, { thirdPurchase: true });
  const approval = { approved: true, fingerprint: f.plan.fingerprint, budget: previous.budget };
  const before = f.report();
  const failed = await finishNativeIo((await f.execution()).purchase(f.plan, approval));
  expect(failed).toMatchObject({ status: 'recovery-required', reason: 'FC27_STREAMLINED_PURCHASE_JOURNAL_WRITE_FAILED' });
  const old = await f.outer.read(f.context);
  expect(old.contribution.material.map(row => row.item.id)).toHaveLength(3);
  expect(old.contribution.material.map(row => row.item.id)).toContain(stock.itemId);
  expect(old.entries.find(entry => entry.itemId === stock.itemId).state).toBe('ready');
  const [unsent] = (await f.inner.read(f.context)).batches;
  expect(unsent.state).toBe('waiting');
  expect(unsent.refs.map(ref => ref.id)).toEqual(old.contribution.material.map(row => row.item.id));
  const resumed = await f.execution();
  expect(await finishNativeIo(resumed.recoverPurchase(f.plan.challenge))).toMatchObject({ status: 'recovered' });
  const stopped = await finishNativeIo(resumed.purchase(f.plan, approval));
  expect(stopped).toMatchObject({ status: 'replan-required', record: {
    inventoryReplanRequired: true, contribution: null, spent: previous.spent } });
  expect(f.report()).toEqual(before);
  const reloaded = await f.execution();
  expect(await finishNativeIo(reloaded.recoverPurchase(f.plan.challenge))).toMatchObject({ status: 'recovered' });
  expect(f.report()).toEqual(before);
  expect((await finishNativeIo(reloaded.purchase(f.plan, approval))).status).toBe('replan-required');
  expect(f.contributions).toEqual([]);
  expect(f.events.some(row => 'missingStockIds' in row)).toBe(false);
});

it('keeps an all-stock unsent wave behind reapproval on reload', async () => {
  const f = await fixture();
  await withMissingClubStock(f, { exhaustedBudget: true });
  const record = await f.outer.read(f.context);
  for (const entry of record.entries.filter(entry => entry.state === 'club')) {
    entry.state = 'consumed';
    record.consumedIds.push(entry.itemId);
    record.fulfilled[entry.groupIndex]++;
  }
  f.f.state.players = [];
  await f.outer.write(record);
  const execution = await f.execution(), approval = { approved: true, fingerprint: f.plan.fingerprint, budget: record.budget };
  const stopped = await finishNativeIo(execution.purchase(f.plan, approval, {
    onProgress: row => { if (row.phase === 'stock-missing') execution.stop(); },
  }));
  expect(stopped).toMatchObject({ status: 'replan-required', record: { contribution: null, spent: record.spent } });
  const reloaded = await f.execution();
  expect(await finishNativeIo(reloaded.recoverPurchase(f.plan.challenge)))
    .toMatchObject({ status: 'recovered', record: { operationId: record.operationId } });
  expect(await finishNativeIo(reloaded.purchase(f.plan, approval)))
    .toMatchObject({ status: 'replan-required', reason: 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED' });
  expect(f.buys).toHaveLength(0); expect(f.contributions).toHaveLength(0);
});

it('rejects restarting after a concurrent journal change and keeps unknown contributions recoverable', async () => {
  const f = await fixture(), execution = await f.execution();
  const challenge = readFc27StreamlinedInputs(f.f.root).challenge;
  expect(await finishNativeIo(execution.recoverPurchase(challenge))).toMatchObject({ historyAction: { kind: 'restart' } });
  const inner = await f.inner.read(f.context);
  inner.batches[0].state = 'unknown';
  await f.inner.write(f.context, inner, inner.revision);
  await expect(execution.archivePurchaseHistory(challenge)).rejects.toThrow('JOURNAL_CHANGED');
  const outcome = await finishNativeIo((await f.execution()).recoverPurchase(challenge));
  expect(outcome.historyAction).toBeUndefined();
  expect(await f.outer.readRetired(f.context)).toEqual([]);
  expect(f.allAttempts).toHaveLength(0); expect(f.buys).toHaveLength(0);
});

it.each([[null, false], [-1, false], [1, false], [null, true]])(
  'replays recovery through completion without repeating writes (deadline delta=%s, build 11502 rarity=%s)', async (reloadDelta, useNativeRarity) => {
  const f = await fixture({ reloadDelta, useNativeRarity });
  const initial = f.report();
  let execution = await f.execution();
  expect(await finishNativeIo(execution.recoverPurchase(f.plan.challenge))).toMatchObject({ status: 'recovered' });
  expect(f.report()).toEqual(initial);
  const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  expect(result, JSON.stringify({ status: result.status, reason: result.reason, score: result.record?.submittedScore, report: f.report(), events: f.events.filter(row => row.event === 'contribution-transaction') })).toMatchObject({
    status: 'completed', record: { spent: 7750, submittedScore: 16360, completed: true } });
  expect(f.buys).toHaveLength(5); expect(f.moves).toHaveLength(5);
  expect(f.contributions.flat()).toHaveLength(7);
  expect(new Set(f.contributions.flat()).size).toBe(7);
  expect(f.contributions.flat()).toEqual(expect.arrayContaining([101, 102]));
  const final = f.report(); execution = await f.execution();
  expect(await finishNativeIo(execution.recoverPurchase(f.plan.challenge))).toMatchObject({ status: 'completed' });
  expect(await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 })))
    .toMatchObject({ status: 'completed' });
  expect(f.report()).toEqual(final); expect(final.held).toBe(false);
  console.log('WHOLE_FLOW_AUDIT', JSON.stringify(final));
});

it('retains the earlier frozen deadline at the real provider dispatch seam after a later loaded projection', async () => {
  const f = await fixture({ fault: 'deadline-before-send', reloadDelta: 1 });
  const execution = await f.execution();
  const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint,
    budget: 8568, expiresAt: f.plan.challenge.endTime * 1000 + 10000 }));
  expect(result.status).toBe('stopped');
  expect(f.contributions).toHaveLength(0); expect(f.allAttempts).toHaveLength(0);
  expect((await f.outer.read(f.context)).contribution).toBeNull();
  expect((await f.inner.read(f.context)).batches[0].state).toBe('waiting');
});

it('settles an accepted write at expiry then allows read-only reload without another market write or contribution', async () => {
  const f = await fixture({ fault: 'deadline-after-send', reloadDelta: 1 });
  let execution = await f.execution();
  const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint,
    budget: 8568, expiresAt: f.plan.challenge.endTime * 1000 + 10000 }));
  expect(result).toMatchObject({ status: 'recovery-required', reason: 'FC27_STREAMLINED_CHALLENGE_EXPIRED' });
  expect(f.contributions).toHaveLength(1); expect(result.record.submittedScore).toBeGreaterThan(10550);
  expect(result.record.contribution).toBeNull();
  const before = f.report(); execution = await f.execution();
  expect(await finishNativeIo(execution.recoverPurchase(f.plan.challenge))).toMatchObject({ status: 'recovered' });
  expect(f.report()).toEqual(before);
});

it.each(['buy-response-lost', 'move-response-lost', 'readback-exhausted', 'finalization-before', 'finalization-after', 'outer-checkpoint'])(
  'recovers %s then completes without repeating purchases, moves or confirmed contributions', async fault => {
    const f = await fixture({ fault }); let execution = await f.execution();
    const failed = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
    expect(failed.status).not.toBe('completed');
    const before = f.report(); execution = await f.execution();
    const recovery = await finishNativeIo(execution.recoverPurchase(f.plan.challenge));
    expect(recovery, JSON.stringify({ status: recovery.status, reason: recovery.reason, fault })).toMatchObject({ status: 'recovered' });
    expect(f.report()).toEqual(before);
    const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
    expect(result, JSON.stringify({ status: result.status, reason: result.reason, fault, report: f.report() }))
      .toMatchObject({ status: 'completed', record: { spent: 7750, submittedScore: 16360 } });
    expect(f.buys).toHaveLength(5); expect(f.moves).toHaveLength(5);
    expect(new Set(f.moves).size).toBe(5);
    expect(f.contributions.flat()).toHaveLength(7); expect(new Set(f.contributions.flat()).size).toBe(7);
    expect(f.contributions.flat().some(id => [1, 2, 3, 4, 5, 6].includes(id))).toBe(false);
  });

it('keeps an actually committed contribution with a lost response unresolved instead of resending', async () => {
  const f = await fixture({ fault: 'contribution-response-lost' }); let execution = await f.execution();
  const failed = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  expect(failed.status).toBe('recovery-required'); const before = f.report();
  for (let index = 0; index < 3; index++) {
    execution = await f.execution();
    expect((await finishNativeIo(execution.recoverPurchase(f.plan.challenge))).status).toBe('recovery-required');
    expect((await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }))).status)
      .toBe('recovery-required');
    expect(f.report()).toEqual(before);
  }
  expect(before.buys).toBe(2); expect(before.contributedIds).toHaveLength(4);
});

it('contributes already acquired cards then pauses truthfully when the approved market pool has no supply', async () => {
  const f = await fixture({ fault: 'no-supply' }), execution = await f.execution();
  const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  expect(result).toMatchObject({ status: 'paused', reason: 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY', record: { spent: 3500, submittedScore: 12210 } });
  expect(f.buys).toHaveLength(0); expect(f.contributions.flat()).toEqual([101, 102]);
});

it.each(['pending', 'unknown'])('does not fold an unresolved %s wave into a larger new batch', async innerState => {
  const f = await fixture({ innerState }), execution = await f.execution();
  const before = f.report();
  expect((await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }))).status)
    .toBe('recovery-required');
  expect(f.report()).toEqual(before);
  expect((await f.inner.read(f.context)).batches[0].state).toBe(innerState);
});

it('stops after a purchase checkpoint, then resumes the same acquired entity without rebuying', async () => {
  const f = await fixture(); let execution = await f.execution(), stopped = false;
  const result = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }, {
    onProgress: row => { if (row.phase === 'moving' && !stopped) { stopped = true; execution.stop(); } },
  }));
  expect(result.status).toBe('stopped'); expect(f.buys).toHaveLength(1); expect(f.moves).toHaveLength(0);
  const before = f.report(); execution = await f.execution();
  expect((await finishNativeIo(execution.recoverPurchase(f.plan.challenge))).status).toBe('recovered');
  expect(f.report()).toEqual(before);
  const complete = await finishNativeIo(execution.purchase(f.plan, { approved: true, fingerprint: f.plan.fingerprint, budget: 8568 }));
  expect(complete).toMatchObject({ status: 'completed', record: { spent: 7750, submittedScore: 16360 } });
  expect(f.buys).toHaveLength(5); expect(new Set(f.buys.map(row => row.itemId)).size).toBe(5);
  expect(f.moves).toHaveLength(5); expect(new Set(f.contributions.flat()).size).toBe(7);
});
