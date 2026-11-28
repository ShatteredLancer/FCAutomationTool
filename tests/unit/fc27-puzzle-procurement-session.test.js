import { expect, it, vi } from 'vitest';
import { puzzleFillFixture } from '../helpers/fc27-puzzle-fill-fixture.js';
import { createFc27PuzzleProcurementSession } from '../../src/fc27/puzzle-procurement-session.js';
import * as procurement from '../../src/fc27/puzzle-procurement.js';
import clubAffinity from '../fixtures/fc27-puzzle-club-affinity-2026-10-09.json';
import { evaluateFc27PuzzleRating, evaluateFc27PuzzleSquad, boundFc27PuzzleChemistry } from '../../src/fc27/puzzle-evaluator.js';
import { previewFc27PuzzleSquad } from '../../src/fc27/puzzle-preview.js';
import { createGalleryReferencePrices } from '../../src/gallery/reference-prices.js';
import { marketRow } from '../helpers/fc27-market-fixture.js';
import { minimumQualityFixture } from '../helpers/fc27-puzzle-minimum-quality-fixture.js';
import * as search from '../../src/fc27/puzzle-preview.js';

it.each(['normal', 'deadline', 'expiry', 'cancel'])('checks final mixed owned reuse with original safeguards: %s', async mode => {
  const x = fixture(), f = minimumQualityFixture(2);
  x.input = f.input; x.now = f.input.now;
  let at = x.now, cancelled = false, searched = false;
  x.input.inventory.items = f.owned().map(item => ({ ...item, rating: 80 }));
  const baseline = previewFc27PuzzleSquad(x.input);
  const cards = baseline.selected.slice(0, 2).map((ref, i) => {
    const card = { ...x.input.inventory.items.find(item => item.id === ref.id), definitionId: 99001 + i };
    delete card.id; delete card.pile; return card;
  });
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', source: 'ea-defid', season: '27',
    observedAt: x.now, query, entries: cards }));
  const original = procurement.suggestFc27PuzzleJointPurchasesCooperatively;
  // Freeze a global-search winner to isolate the production finishing boundary.
  // Its concept/owned facts are identical; final native validation still runs.
  const joint = vi.spyOn(procurement, 'suggestFc27PuzzleJointPurchasesCooperatively').mockImplementation(async (input, entries, options) => {
    if (options.reuseOwnedOnly) return original(input, entries, options);
    if (!searched) {
      searched = true;
      at += mode === 'deadline' ? 30001 : mode === 'expiry' ? 300001 : 0;
      cancelled = mode === 'cancel';
    }
    return { status: 'suggested', reason: 'FC27_PURCHASE_SUGGESTIONS_READY', nodes: 1, localSearchNodes: 0,
      plans: [{ selectedOwned: baseline.selected.slice(2), purchases: cards.map((card, i) => ({
        catalogRef: `fc27:${card.definitionId}`, definitionId: card.definitionId, rating: card.rating, slot: baseline.selected[i].slot })),
      teamFacts: baseline.teamFacts, purchaseCount: 2, estimatedCost: 1200, inventoryValue: 9000, materialValue: 10200 }] };
  });
  const loadPublicPrices = vi.fn(ids => publicPrices({ ...x, now: at }, id => id === 99001 ? 200 : 1000)(ids));
  try {
    const result = await createFc27PuzzleProcurementSession({ ...x.options, now: () => at, loadPublicPrices })
      .plan(x.input, { optimizeMaterialValue: true, ownedIncumbent: baseline,
        assertCurrent: () => { if (cancelled) throw Error('FC27_PUZZLE_FILL_TARGET_CHANGED'); } });
    if (mode === 'cancel') {
      expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_FILL_TARGET_CHANGED', plans: [] });
      expect(joint.mock.calls.some(call => call[2].reuseOwnedOnly)).toBe(false);
      return;
    }
    expect(result.status, JSON.stringify(result)).toBe('suggested');
    expect(result.plans[0]).toMatchObject({ materialValue: 10200, estimatedCost: 200, purchaseCount: 1 });
    expect(result.plans[0].selectedOwned).toContainEqual(baseline.selected[1]);
    expect(result.plans[0].conceptPlan).toMatchObject({ status: 'prepared', purchaseCount: 1, estimatedCost: 200 });
    expect(joint.mock.calls.filter(call => call[2].reuseOwnedOnly)).toHaveLength(1);
    expect(loadPublicPrices).toHaveBeenCalledTimes(mode === 'expiry' ? 3 : 2);
    expect(result.valueExpiresAt).toBeGreaterThan(at);
    expect(x.transport.readQuotePage).not.toHaveBeenCalled();
    expect(result.diagnostics.nodes).toBeLessThanOrEqual(50000);
  } finally { joint.mockRestore(); }
});

it('keeps the owned baseline through catalog discovery, prices a silver substitute, and retains it on cached repeat', async () => {
  const x = fixture(), f = minimumQualityFixture(2);
  x.input = f.input; x.now = f.input.now;
  x.input.inventory.items = f.owned().map(item => ({ ...item, rating: 80 }));
  const baseline = previewFc27PuzzleSquad(x.input);
  const card = { ...f.entries[2], definitionId: 9001, rating: 73 };
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', source: 'ea-defid', season: '27',
    observedAt: x.now, query, entries: query.level === 'silver' ? [card] : [] }));
  const route = vi.spyOn(search, 'iterateFc27PuzzleCandidateRoutes').mockImplementation(function* () {
    yield; return { status: 'blocked', reason: 'FC27_PUZZLE_SEARCH_LIMIT', nodes: 1, searchComplete: false };
  });
  try {
    const session = createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, id => id === 9001 ? 200 : 1000) });
    const options = { optimizeMaterialValue: true, materialCeiling: 11000, ownedIncumbent: baseline };
    const first = await session.plan(x.input, options), second = await session.plan(x.input, options);
    for (const result of [first, second]) {
      expect(result.status, JSON.stringify(result)).toBe('suggested');
      expect(result.plans[0]).toMatchObject({ materialValue: 10200, estimatedCost: 200, purchaseCount: 1 });
      expect(result.ownedBaseline).toEqual({ materialValue: 11000, priceSource: 'futgg', valueExpiresAt: x.now + 300000 });
      expect(result.plans[0].selectedOwned).toHaveLength(10);
      expect(result.diagnostics.nodes).toBeLessThanOrEqual(20000);
      expect(result.queries.length).toBeLessThanOrEqual(3);
    }
    expect(second.requests).toBe(0);
    expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  } finally { route.mockRestore(); }
});

it.each(['FC27_MARKET_HTTP_401', 'FC27_MARKET_HTTP_403', 'FC27_MARKET_HTTP_429', 'FC27_PUZZLE_FILL_TARGET_CHANGED'])(
  'does not turn a priced owned baseline into a successful market result after %s', async reason => {
    const x = fixture(), f = minimumQualityFixture(2);
    x.input = f.input; x.now = f.input.now;
    x.input.inventory.items = f.owned().map(item => ({ ...item, rating: 80 }));
    const baseline = previewFc27PuzzleSquad(x.input);
    x.transport.readCatalogPage.mockRejectedValue(Error(reason));
    const result = await createFc27PuzzleProcurementSession({ ...x.options,
      loadPublicPrices: publicPrices(x, () => 1000) }).plan(x.input,
      { optimizeMaterialValue: true, ownedIncumbent: baseline });
    expect(result).toMatchObject({ status: 'blocked', reason, plans: [],
      ownedBaseline: { materialValue: 11000, priceSource: 'futgg', valueExpiresAt: x.now + 300000 } });
    expect(x.transport.readCatalogPage).toHaveBeenCalledOnce();
    expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  });

function fixture() {
  const input = puzzleFillFixture(); input.challenge.rawRequirements[1].pairs[0].values = [33];
  input.inventory.items[10].positions = [7];
  const now = input.now;
  const card = { definitionId: 901, rating: 60, rarity: 0, nationId: 1, leagueId: 1, teamId: 11,
    positions: [5], groups: [], special: false, evolution: false, cosmetic: false };
  const cache = new Map();
  const transport = { readCatalogPage: vi.fn(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: now, entries: [card] })),
  readQuotePage: vi.fn(async query => ({ status: 'observed', season: '27', platform: input.context.platform,
    source: 'ea-visible-buy-now', definitionId: query.definitionId, observedAt: now, eligible: 1, price: 300 })) };
  const options = { createTransport: vi.fn(async () => transport), now: () => now,
    get: async (key, fallback) => structuredClone(cache.get(key) ?? fallback),
    set: async (key, value) => { cache.set(key, structuredClone(value)); } };
  return { input, now, cache, transport, options, session: createFc27PuzzleProcurementSession(options) };
}

function publicPrices(x, priceOf) {
  return vi.fn(async ids => ({ policy: { source: 'futgg' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId,
      season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, {
        schema: 2, source, definitionId, season: '27', platform: 'pc', price: priceOf(definitionId),
        fetchedAt: x.now, sourceUpdatedAt: null, expiresAt: x.now + 300000, error: null,
      }])) }])) }));
}

it('176/247 uses a national catalog page and can rebuild a capped league across Club and market', async () => {
  const x = fixture(), { input } = x;
  input.challenge.setId = 176; input.challenge.id = 247;
  input.policy.maxRating = 82;
  input.challenge.rawRequirements = [marketRow(5, 4, -1, 1), marketRow(6, 2), marketRow(7, 5, -1, 1),
    marketRow(9, 3), marketRow(19, 76), marketRow(35, 28)];
  const positions = [25, 25, 18, 16, 14, 14, 12, 5, 5, 5, 0];
  input.challenge.formation.positions = positions;
  const base = input.inventory.items[0];
  input.inventory.items = positions.map((position, i) => ({ ...base, id: i + 1, definitionId: 101 + i,
    rating: i < 6 ? 73 : 80, leagueId: i < 4 ? 31 : i < 8 ? 30 : 29, nationId: 10,
    teamId: i < 2 ? 101 : i === 9 ? 108 : 100 + i, positions: [i === 6 || i === 10 ? 7 : position] }));
  const seed = procurement.findFc27PuzzleRepairSeed(input);
  expect(seed).toMatchObject({ status: 'ready', teamFacts: { chemistry: 27 } });
  // This Club striker can replace a starter from league 31, making room for
  // its keeper. Neither the striker alone nor the keeper alone can repair the seed.
  input.inventory.items.push({ ...base, id: 91, definitionId: 191, rating: 80,
    leagueId: 29, nationId: 10, teamId: 301, positions: [25] });
  const keeper = { definitionId: 901, rating: 79, rarity: 0, nationId: 10, leagueId: 31, teamId: 405,
    positions: [0], groups: [], special: false, evolution: false, cosmetic: false };
  const fixed = procurement.findFc27PuzzleRepairSeed(input);
  expect(procurement.suggestFc27PuzzlePurchases(input, fixed, [keeper]).plans).toEqual([]);
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: query.nation === 10 && query.level === 'gold' ? [keeper] : [] }));
  const session = createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, () => 650) });
  const run = () => session.plan(input, { optimizeMaterialValue: true, adaptiveSearch: true });
  for (const result of [await run(), await run()]) {
    expect(result.status, JSON.stringify(result.diagnostics)).toBe('suggested');
    expect(result.diagnostics.route).toBe('joint');
    expect(result.plans[0].purchases.map(card => card.definitionId)).toEqual([901]);
    expect(result.plans[0].teamFacts.chemistry).toBeGreaterThanOrEqual(28);
    expect(result.plans[0].teamFacts.teamRating).toBeGreaterThanOrEqual(76);
    expect(result.plans[0].selectedOwned.map(card => card.id)).toContain(91);
    expect(result.diagnostics.nodes).toBeLessThanOrEqual(20000);
  }
  expect(x.transport.readCatalogPage.mock.calls).toHaveLength(3);
});

it.each([false, true])('163/266 prices lower-rated combinations before keeping a high-rated first-page solution (float=%s)', async float => {
  const x = fixture();
  x.input.challenge.rawRequirements = [marketRow(18, 3, 1), marketRow(19, 81)];
  x.input.policy.maxRating = 82;
  x.input.chemistry.rating.floatCalculationEnabled = float;
  x.input.inventory.items = [{ ...x.input.inventory.items[0], rating: 82, rarity: 3, special: true }];
  const cards = new Map();
  const lanes = new Map([[82, [14, 1100]], [80, [6, 700]], [79, [9, 200]]].map(([rating, [count, price]]) => [
    rating, Array.from({ length: count }, (_, index) => {
      const definitionId = rating * 100 + index;
      cards.set(definitionId, { definitionId, rating, price, rarity: 0, nationId: 1, leagueId: 1, teamId: 11,
        positions: [5], groups: [], special: false, evolution: false, cosmetic: false });
      return definitionId;
    }),
  ]));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: x.now, pageEndObserved: true, entries: (query.definitionIds ?? []).map(id => cards.get(id)) }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options,
    loadRatedFodder: async ratings => ratings.map(rating => lanes.get(rating) ?? []),
    loadPublicPrices: publicPrices(x, id => cards.get(id).price) }).plan(x.input, { keepOwnedTotw: true, totwBudget: 10000 });
  expect(result.plans[0]).toMatchObject({ purchaseCount: 10, estimatedCost: 5600, teamFacts: { teamRating: 81 },
    selectedOwned: [{ id: 1, rating: 82 }] });
  expect(result.plans[0].purchases.filter(card => card.rating === 79)).toHaveLength(6);
  expect(x.transport.readCatalogPage.mock.calls.some(([query]) => query.definitionIds?.some(id => cards.get(id).rating < 80))).toBe(true);
  expect(result.diagnostics.nodes).toBeLessThan(1000);
});

it.each([false, true])('owned-TOTW rating counts agree with full enumeration and prefer lower rating on coin ties (float=%s)', float => {
  const input = puzzleFillFixture();
  input.challenge.rawRequirements = [marketRow(18, 3, 1), marketRow(19, 81)];
  input.policy.maxRating = 82;
  input.chemistry.rating.floatCalculationEnabled = float;
  const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3];
  const counter = { ties: 0, feasible: 0 };
  const item = input.inventory.items[0];
  for (let trial = 0; trial < 24; trial++) {
    const stock = [{ ...item, rarity: 3, special: true, rating: 82 }, ...Array.from({ length: trial === 0 ? 0 : 5 }, (_, i) => ({
      ...item, id: 20 + i, definitionId: 120 + i, rating: 79 + (trial + i) % 4,
    }))];
    input.inventory.items = stock;
    const market = Array.from({ length: trial === 0 ? 14 : 8 }, (_, i) => ({ definitionId: 500 + i,
      rating: trial === 0 ? i < 10 ? 82 : 79 : 79 + (trial * 5 + i * i + i) % 4,
      rarity: 0, nationId: 1, leagueId: 1, teamId: 1, positions: [5], groups: [], special: false, evolution: false, cosmetic: false,
    }));
    const prices = new Map(market.map((card, i) => [card.definitionId, trial === 0 ? 500 : 200 + (trial + i) % 4 * 100]));
    const all = [...stock.slice(1), ...market], scores = [];
    for (let mask = 0; mask < 2 ** all.length; mask++) {
      const normal = all.filter((_card, i) => (mask & (1 << i)) !== 0);
      if (normal.length !== 10) continue;
      const squad = [stock[0], ...normal];
      const facts = evaluateFc27PuzzleRating({ squad, rating: input.chemistry.rating });
      if (facts.teamRating < 81) continue;
      scores.push([normal.reduce((sum, c) => sum + (prices.get(c.definitionId) ?? 0), 0), facts.teamRating,
        squad.reduce((sum, c) => sum + c.rating, 0), normal.filter(c => prices.has(c.definitionId)).length]);
    }
    const wanted = scores.sort(compare)[0];
    const result = procurement.suggestFc27PuzzleJointPurchases(input, market, { keepOwnedTotw: 10, walletLimit: 20000, prices });
    if (!wanted) { expect(result.status).toBe('blocked'); continue; }
    expect(result.status, JSON.stringify({ trial, wanted, reason: result.reason })).toBe('suggested');
    const [plan] = result.plans;
    expect([plan.estimatedCost, plan.teamFacts.teamRating, [...plan.selectedOwned, ...plan.purchases].reduce((sum, card) => sum + card.rating, 0),
      plan.purchaseCount]).toEqual(wanted);
    if (scores.some(score => score[0] === wanted[0] && score[1] > wanted[1])) counter.ties++;
    counter.feasible++;
  }
  expect(counter.feasible).toBeGreaterThan(1);
  expect(counter.ties).toBeGreaterThan(0);
});

it.each(['deadline', 'expiry'])('keeps the cheaper owned refinement after optional search %s', async mode => {
  const x = fixture();
  x.input.inventory.items[10].positions = [5];
  const baseline = previewFc27PuzzleSquad(x.input);
  const cheap = { ...x.input.inventory.items[0], id: 9001, definitionId: 9001 };
  x.input.inventory.items.push(cheap);
  let at = x.now;
  const loadPublicPrices = vi.fn(async ids => publicPrices({ ...x, now: at }, id => id === 9001 ? 200 : 1000)(ids));
  x.transport.readCatalogPage.mockImplementation(async query => {
    at += mode === 'expiry' ? 300001 : 30001;
    return { status: 'observed', season: '27', source: 'ea-defid', query, observedAt: at, entries: [] };
  });
  const result = await createFc27PuzzleProcurementSession({ ...x.options, now: () => at, loadPublicPrices })
    .plan(x.input, { optimizeMaterialValue: true, ownedIncumbent: baseline });
  expect(result.status, JSON.stringify(result)).toBe('suggested');
  expect(result.plans[0]).toMatchObject({ purchaseCount: 0, estimatedCost: 0, materialValue: 10200 });
  expect(result.plans[0].selectedOwned.some(item => item.id === cheap.id)).toBe(true);
  expect(result.ownedBaseline.materialValue).toBe(11000);
  expect(result.valueExpiresAt).toBeGreaterThan(at);
  expect(result.ownedBaseline.valueExpiresAt).toBeGreaterThan(at);
  expect(x.transport.readCatalogPage).toHaveBeenCalledOnce();
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  expect(loadPublicPrices).toHaveBeenCalledTimes(mode === 'expiry' ? 2 : 1);
  if (mode === 'expiry') expect(loadPublicPrices.mock.calls[1][0]).toHaveLength(12);
});

it.each(['increased', 'missing', 'expired', 'source-changed', '401', 'context-changed'])(
  'revalidates the final owned comparison after expiry: %s', async mode => {
    const x = fixture(); x.input.inventory.items[10].positions = [5];
    const baseline = previewFc27PuzzleSquad(x.input);
    x.input.inventory.items.push({ ...x.input.inventory.items[0], id: 9001, definitionId: 9001 });
    let at = x.now, changed = false;
    const loadPublicPrices = vi.fn(async ids => {
      const refresh = at > x.now;
      if (refresh && mode === '401') throw Error('FC27_MARKET_HTTP_401');
      if (refresh && mode === 'context-changed') changed = true;
      const snapshot = await publicPrices({ ...x, now: mode === 'expired' ? x.now : at }, id =>
        id === 9001 ? refresh && mode === 'increased' ? 2000 : refresh && mode === 'missing' ? null : 200 : 1000)(ids);
      if (refresh && mode === 'source-changed') snapshot.policy.source = 'futbin';
      return snapshot;
    });
    x.transport.readCatalogPage.mockImplementation(async query => {
      at += 300001;
      return { status: 'observed', season: '27', source: 'ea-defid', query, observedAt: at, entries: [] };
    });
    const result = await createFc27PuzzleProcurementSession({ ...x.options, now: () => at, loadPublicPrices })
      .plan(x.input, { optimizeMaterialValue: true, ownedIncumbent: baseline,
        assertCurrent: () => { if (changed) throw Error('FC27_PUZZLE_FILL_INPUTS_CHANGED'); } });
    if (mode === 'increased') {
      expect(result).toMatchObject({ status: 'suggested', plans: [{ materialValue: 11000, purchaseCount: 0 }] });
      expect(result.plans[0].selectedOwned.some(card => card.id === 9001)).toBe(false);
    } else {
      expect(result.status).toBe('blocked'); expect(result.plans).toEqual([]);
      if (mode === '401') expect(result.reason).toBe('FC27_MARKET_HTTP_401');
      if (mode === 'context-changed') expect(result.reason).toBe('FC27_PUZZLE_FILL_INPUTS_CHANGED');
      if (mode === 'source-changed') expect(result.reason).toBe('FC27_PUBLIC_PRICE_POLICY_INVALID');
    }
    expect(loadPublicPrices).toHaveBeenCalledTimes(2);
    expect(x.transport.readCatalogPage).toHaveBeenCalledOnce();
    expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  });

it.each(['mixed', 'no-rating', 'native-gold-quality', 'native-exact-gold-count'])('compares a cheap lower-tier league route without bypassing %s', async mode => {
  // Live FUTNEXT Set78/121 illustrates 5 capped gold + 6 bronze at rating75/
  // chem26. IDs, positions, clubs and prices here are synthetic, not its squad.
  const x = fixture(); x.input.inventory.items = []; x.input.policy.maxRating = 82;
  const club = marketRow(12, 9, 2); club.pairs[0].values = [9, 1];
  x.input.challenge.setId = 78; x.input.challenge.id = 121;
  x.input.challenge.rawRequirements = [club, marketRow(11, 13, 2), marketRow(5, 4), marketRow(6, 3), marketRow(19, 75), marketRow(35, 26)];
  if (mode === 'no-rating') x.input.challenge.rawRequirements = x.input.challenge.rawRequirements.filter(rule => rule.pairs[0].key !== 19);
  if (mode === 'native-gold-quality') x.input.challenge.rawRequirements.push(marketRow(3, 3, -1, 2));
  if (mode === 'native-exact-gold-count') x.input.challenge.rawRequirements.push(marketRow(17, 3, 11, 2));
  const entries = Array.from({ length: 17 }, (_, i) => ({ definitionId: 9000 + i, rating: i < 11 ? 80 : 64,
    rarity: 0, nationId: 1, leagueId: 13, teamId: i < 11 ? 9 : 500,
    positions: [5], groups: [], special: false, evolution: false, cosmetic: false }));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: x.now, entries: entries.filter(row => query.level === (row.rating < 65 ? 'bronze' : 'gold')
      && (!query.team || row.teamId === query.team) && (!query.league || row.leagueId === query.league)
      && (!query.nation || row.nationId === query.nation)).slice(query.start, query.start + query.count) }));
  const session = createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, id => id < 9011 ? 800 : 200) });
  const result = await session.plan(x.input, { optimizeMaterialValue: true });
  expect(result.status, JSON.stringify(result)).toBe('suggested');
  expect(result.diagnostics.initialEstimatedCost).toBe(8800);
  expect(result.plans[0].estimatedCost).toBe(['mixed', 'no-rating'].includes(mode) ? 5200 : 8800);
  expect(result.plans[0].purchases.filter(card => card.rating < 65)).toHaveLength(['mixed', 'no-rating'].includes(mode) ? 6 : 0);
  expect(result.plans[0].teamFacts.teamRating).toBeGreaterThanOrEqual(75);
  expect(result.plans[0].teamFacts.chemistry).toBeGreaterThanOrEqual(26);
  expect(x.transport.readCatalogPage.mock.calls.some(([query]) => query.level === 'bronze' && query.league === 13)).toBe(['mixed', 'no-rating'].includes(mode));
  expect(x.transport.readCatalogPage.mock.calls.length).toBeLessThanOrEqual(3);
  expect(result.diagnostics.nodes).toBeLessThanOrEqual(50000);
});

it.each([250, 251, 256, 257])('bounds %i owned definitions to the real 250-ID public loader contract', async count => {
  const x = fixture(); x.input.inventory.items[10].positions = [5];
  const template = x.input.inventory.items[0];
  x.input.inventory.items = Array.from({ length: count }, (_, index) => ({ ...template, id: index + 1, definitionId: index + 101 }));
  const preview = previewFc27PuzzleSquad(x.input);
  const reader = createGalleryReferencePrices({ now: () => x.now,
    readFutgg: async ids => ids.map(definitionId => ({ definitionId, price: 200 })) });
  const loadPublicPrices = vi.fn((ids, options) => reader.load(ids, { ...options, platform: 'pc', sources: ['futgg'], policy: { source: 'futgg' } }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).optimizeOwned(x.input, preview);
  expect(result).toMatchObject({ materialValue: 2200 });
  expect(result.valueQuotedCount).toBe(250);
  expect(result.valueCoverageComplete).toBe(count === 250);
  expect(loadPublicPrices.mock.calls[0][0].slice(0, preview.selected.length))
    .toEqual(preview.selected.map(item => item.definitionId));
  expect(loadPublicPrices.mock.calls.flatMap(([ids]) => ids)).toHaveLength(250);
  expect(new Set(loadPublicPrices.mock.calls.flatMap(([ids]) => ids)).size).toBe(250);
  expect(x.transport.readCatalogPage).not.toHaveBeenCalled();
});

it('keeps material-value planning on a fully priced incumbent and searches the quoted low-tier subset when coverage is partial', async () => {
  const f = minimumQualityFixture(2);
  f.input.inventory.items = f.owned().map(item => ({ ...item, rating: 80 }));
  const incumbent = previewFc27PuzzleSquad(f.input);
  expect(incumbent.status).toBe('preview');
  const anchor = f.input.inventory.items[0];
  const silver = { ...anchor, id: 9001, definitionId: 9001, rating: 74 };
  f.input.inventory.items.push(silver, ...Array.from({ length: 249 }, (_, index) => ({
    ...anchor, id: 10000 + index, definitionId: 10000 + index, rating: 80,
  })));
  const x = fixture(); x.input = f.input; x.now = f.input.now;
  const loadPublicPrices = publicPrices(x, id => id === silver.definitionId ? 200 : 1000);
  const session = createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices });
  const result = await session.plan(f.input, { optimizeMaterialValue: true, ownedIncumbent: incumbent });
  expect(result.status, JSON.stringify(result)).toBe('suggested');
  expect(result.diagnostics).toMatchObject({ objective: 'material-value', scopeTruncated: true,
    unknownCount: 11, ownedValueCandidateCount: 261, ownedValueQuotedCount: 250,
    searchComplete: false, optimalWithinPool: false });
  expect(result.plans[0]).toMatchObject({ valueCoverageComplete: false, unpricedOwnedCount: 11,
    valueReason: 'FC27_PUZZLE_VALUE_SCOPE_TRUNCATED' });
  expect(result.plans[0].materialValue).toBeLessThan(incumbent.selected.length * 1000);
  expect(result.plans[0].selectedOwned.some(item => item.definitionId === silver.definitionId)).toBe(true);
  const quoted = new Set(loadPublicPrices.mock.calls.flatMap(([ids]) => ids));
  expect(result.plans[0].selectedOwned.every(item => quoted.has(item.definitionId))).toBe(true);
});

it('prices the incumbent and optional owned candidates in one bounded call while retaining its baseline on partial quotes', async () => {
  const x = fixture(); x.input.inventory.items[10].positions = [5];
  const preview = previewFc27PuzzleSquad(x.input);
  x.input.inventory.items.push({ ...x.input.inventory.items[0], id: 1001, definitionId: 9001 });
  const ordinary = publicPrices(x, id => id === 9001 ? null : 200);
  const loadPublicPrices = vi.fn((ids, options) => ordinary(ids, options));
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).optimizeOwned(x.input, preview);
  expect(result).toMatchObject({ materialValue: 2200, valueQuotedCount: 11, valueCoverageComplete: false });
  expect(loadPublicPrices).toHaveBeenCalledTimes(1);
  expect(loadPublicPrices.mock.calls[0][0]).toContain(9001);
  expect(loadPublicPrices.mock.calls[0][1].deadlineAt).toBe(x.now + 90000);
});

it.each(['missing', 'failed', 'expired'])('preserves a cash-feasible plan when owned values are %s', async mode => {
  const x = fixture(); x.input.inventory.items.pop();
  const ordinary = publicPrices(x, id => id === 101 && mode === 'missing' ? null : 200);
  let calls = 0;
  const loadPublicPrices = vi.fn(async (...args) => {
    calls++;
    if (calls === 1 && mode === 'failed') throw Error('FC27_PUBLIC_PRICE_UNAVAILABLE');
    const snapshot = await ordinary(...args);
    if (calls === 1 && mode === 'expired') for (const quote of Object.values(snapshot.references[101].quotes)) {
      quote.fetchedAt = x.now - 300001; quote.expiresAt = x.now - 1;
    }
    return snapshot;
  });
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices })
    .plan(x.input, { optimizeMaterialValue: true });
  expect(result.status).toBe('suggested');
  expect(result.plans[0]).toMatchObject({ purchaseCount: 1, estimatedCost: 200, materialValue: null,
    valueReason: 'FC27_PUZZLE_VALUE_INCOMPLETE' });
  expect(result.diagnostics).toMatchObject({ objective: 'additional-coins', scopeTruncated: true });
  expect(result.diagnostics.unknownCount).toBeGreaterThan(0);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('retains a feasible plan without a stale total when owned values expire during catalog discovery', async () => {
  const x = fixture(); x.input.inventory.items.pop();
  const read = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const result = await read(query); x.now += 300001; return result;
  });
  const result = await createFc27PuzzleProcurementSession({ ...x.options, now: () => x.now,
    loadPublicPrices: publicPrices(x, () => 200) }).plan(x.input, { optimizeMaterialValue: true });
  expect(result).toMatchObject({ status: 'suggested', plans: [{ purchaseCount: 1, estimatedCost: 200,
    materialValue: null, valueReason: 'FC27_BUY_REFERENCE_PRICE_EXPIRED' }],
    diagnostics: { scopeTruncated: true, objective: 'unverified-material-value', optimalWithinPool: false } });
  expect(result.plans[0].purchases[0].priceReference.quotes.futgg.expiresAt).toBeGreaterThan(x.now);
});

it('optimizes total material value while preserving the separately priced cash purchase plan', async () => {
  const x = fixture(); x.input.inventory.items.pop();
  const template = (await x.transport.readCatalogPage({})).entries[0];
  x.transport.readCatalogPage.mockClear();
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: [901, 902, 903].map(definitionId => ({ ...template, definitionId })) }));
  const session = createFc27PuzzleProcurementSession({ ...x.options,
    loadPublicPrices: publicPrices(x, id => id === 101 ? 10000 : 200) });
  const result = await session.plan(x.input, { optimizeMaterialValue: true, quoteCeiling: 300 });
  expect(result.status).toBe('suggested');
  const plan = result.plans[0];
  expect(plan.materialValue).toBe(2200);
  expect(plan.selectedOwned.some(item => item.definitionId === 101)).toBe(false);
  expect(plan.estimatedCost).toBe(plan.purchaseCount * 200);
  expect(plan.estimatedCost + plan.inventoryValue).toBe(plan.materialValue);
  expect(plan.purchases.every(item => item.estimatedUnitPrice <= 300)).toBe(true);
  expect(result.diagnostics.objective).toBe('material-value');
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('prices every owned card in a feasible repair incumbent under the total-value objective', async () => {
  const x = fixture(); x.input.inventory.items.pop();
  const owned = x.input.inventory.items;
  const template = { ...(await x.transport.readCatalogPage({})).entries[0], rating: 70 };
  x.transport.readCatalogPage.mockClear();
  const pageOne = Array.from({ length: 20 }, (_, index) => ({ ...template, definitionId: 2001 + index }));
  const query = { start: 0, count: 20, level: 'silver' };
  x.transport.readCatalogPage.mockImplementation(async requested => ({ status: 'observed', season: '27', source: 'ea-defid',
    query: requested, observedAt: x.now, entries: pageOne }));
  const repairSeed = vi.spyOn(procurement, 'findFc27PuzzleRepairSeedCooperatively').mockResolvedValue({
    status: 'ready', squad: [], teamFacts: { chemistry: 20, teamRating: 80 }, requiredChemistry: 22,
  });
  const route = vi.spyOn(procurement, 'planFc27PuzzleRepairQueries').mockReturnValue({ status: 'ready', queries: [query] });
  const repair = vi.spyOn(procurement, 'suggestFc27PuzzlePurchasesCooperatively').mockResolvedValue({
    status: 'suggested', reason: 'FC27_PURCHASE_SUGGESTIONS_READY', marketCandidates: 20, checks: 10,
    plans: [{ purchaseCount: 1, purchases: [{ ...pageOne[0], catalogRef: `fc27:${pageOne[0].definitionId}`, quantity: 1, slot: 10 }],
      selectedOwned: owned.map((item, slot) => ({ id: item.id, definitionId: item.definitionId, pile: item.pile, rating: item.rating, slot })),
      teamFacts: { chemistry: 22, teamRating: 80 } }],
  });
  const joint = vi.spyOn(procurement, 'suggestFc27PuzzleJointPurchasesCooperatively');
  try {
    const result = await createFc27PuzzleProcurementSession({ ...x.options,
      loadPublicPrices: publicPrices(x, () => 300) }).plan(x.input, { optimizeMaterialValue: true });
    expect(repairSeed).toHaveBeenCalledOnce(); expect(repair).toHaveBeenCalledOnce();
    expect(joint).toHaveBeenCalledOnce();
    expect(joint.mock.calls[0][2]).toMatchObject({ localOnly: true, reuseOwnedOnly: true, maxNodes: 1601 });
    expect(result, JSON.stringify(result)).toMatchObject({ status: 'suggested', plans: [{ purchaseCount: 1, estimatedCost: 300,
      inventoryValue: 3000, materialValue: 3300 }], diagnostics: { objective: 'material-value' } });
  } finally {
    repairSeed.mockRestore(); route.mockRestore(); repair.mockRestore(); joint.mockRestore();
  }
});

it('joint-searches the first priced repair page against unused safe Club cards before returning a concept plan', async () => {
  const x = fixture();
  x.input.policy.maxRating = 99; x.input.policy.goldRange = [75, 99];
  x.input.challenge.rawRequirements = [marketRow(35, 14)];
  x.input.inventory.items.forEach(item => { item.rating = 80; });
  x.input.inventory.items.at(-1).positions = [5];
  x.input.evaluateSquad = () => ({ status: 'observed', chemistry: 22, teamRating: 80 });
  const owned = x.input.inventory.items;
  const template = (await x.transport.readCatalogPage({})).entries[0];
  const market = { ...template, definitionId: 9901, rating: x.input.policy.goldRange[0] };
  const query = { start: 0, count: 20, level: 'gold' };
  x.transport.readCatalogPage.mockImplementation(async requested => ({ status: 'observed', season: '27', source: 'ea-defid',
    query: requested, observedAt: x.now, entries: [market] }));
  const repairSeed = vi.spyOn(procurement, 'findFc27PuzzleRepairSeedCooperatively').mockResolvedValue({
    status: 'ready', squad: [], teamFacts: { chemistry: 22, teamRating: 80 }, requiredChemistry: 22,
  });
  const route = vi.spyOn(procurement, 'planFc27PuzzleRepairQueries').mockReturnValue({ status: 'ready', queries: [query] });
  const repair = vi.spyOn(procurement, 'suggestFc27PuzzlePurchasesCooperatively').mockResolvedValue({
    status: 'suggested', reason: 'FC27_PURCHASE_SUGGESTIONS_READY', marketCandidates: 1, checks: 10,
    plans: [{ purchaseCount: 1, purchases: [{ ...market, slot: 10, quantity: 1 }],
      selectedOwned: owned.slice(0, 10).map((item, slot) => ({ id: item.id, definitionId: item.definitionId,
        pile: item.pile, rating: item.rating, slot })), teamFacts: { chemistry: 22, teamRating: 80 } }],
  });
  try {
    const result = await createFc27PuzzleProcurementSession({ ...x.options,
      loadPublicPrices: publicPrices(x, () => 300) }).plan(x.input);
    expect(repairSeed).toHaveBeenCalledOnce(); expect(repair).toHaveBeenCalledOnce();
    expect(result.status, JSON.stringify(result)).toBe('suggested');
    expect(result.plans[0], JSON.stringify(result)).toMatchObject({ purchaseCount: 0, estimatedCost: 0, selectedOwned: expect.any(Array) });
    expect(result.plans[0].selectedOwned).toHaveLength(11);
    expect(result.diagnostics.route).toBe('joint');
    expect(result.diagnostics.nodes).toBeLessThanOrEqual(20000);
  } finally { repairSeed.mockRestore(); route.mockRestore(); repair.mockRestore(); }
});

it('uses the third linked quality page for an explicit exact-gold count with no owned candidates', async () => {
  const x = fixture(); x.input.inventory.items = []; x.input.policy.maxRating = 82;
  x.input.challenge.rawRequirements = [
    { count: -1, scope: 0, pairs: [{ key: 3, values: [2] }] },
    { count: 6, scope: 2, pairs: [{ key: 17, values: [3] }] },
    { count: -1, scope: 0, pairs: [{ key: 35, values: [22] }] },
  ];
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now,
    entries: Array.from({ length: query.league ? 5 : 20 }, (_, i) => ({ definitionId: (query.league ? 3000 : query.level === 'gold' ? 2000 : 1000) + i,
      rating: query.level === 'gold' ? 78 : 70, rarity: 0, teamId: i + 1, nationId: query.league || query.level === 'gold' ? 1 : i + 100,
      leagueId: query.league || (query.level === 'gold' ? 99 : i + 100), positions: [query.league || query.level === 'gold' ? 5 : 6],
      groups: [], special: false, evolution: false, cosmetic: false })) }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options,
    loadPublicPrices: publicPrices(x, () => 200) }).plan(x.input, { optimizeMaterialValue: true });
  expect(result.status).toBe('suggested');
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(3);
  expect(x.transport.readCatalogPage.mock.calls[2][0]).toEqual({ start: 0, count: 20, level: 'silver', league: 99 });
  expect(result.plans[0]).toMatchObject({ purchaseCount: 11, selectedOwned: [], estimatedCost: 2200, materialValue: 2200 });
  expect(result.plans[0].teamFacts.chemistry).toBeGreaterThanOrEqual(22);
  expect(result.diagnostics.nodes).toBeLessThanOrEqual(50000);
});

it('replays the linked-club 10-bronze/1-silver shortage through public pricing and cache reuse', async () => {
  const x = fixture();
  x.input.challenge.rawRequirements = structuredClone(clubAffinity.requirements);
  x.input.challenge.formation = structuredClone(clubAffinity.formation);
  Object.assign(x.input.policy, clubAffinity.policy);
  const template = x.input.inventory.items[0];
  x.input.inventory.items = clubAffinity.owned.map((row, index) => ({ ...template, ...row,
    id: index + 1, definitionId: index + 101 }));
  x.input.clubLinks = structuredClone(clubAffinity.clubLinks);
  x.input.chemistry = { parameters: clubAffinity.parameters, links: x.input.clubLinks,
    maxChemistryPerPlayer: 3, profilesEnabled: true,
    profiles: { complete: true, entries: [clubAffinity.baseProfile] },
    identities: clubAffinity.identities, superChemRarityIds: [], rating: { floatCalculationEnabled: true } };
  const facts = squad => ({ squad, formation: x.input.challenge.formation,
    chemistry: x.input.chemistry, rating: x.input.chemistry.rating });
  x.input.evaluateSquad = squad => evaluateFc27PuzzleSquad(facts(squad));
  x.input.boundSquad = squad => boundFc27PuzzleChemistry(facts(squad));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: clubAffinity.catalog.map((row, index) => ({ ...row,
      definitionId: index + 901, groups: [], special: false, evolution: false, cosmetic: false })) }));
  const loadPublicPrices = publicPrices(x, () => 200);
  const session = createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices });
  const result = await session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 1, diagnostics: { route: 'joint' } });
  // The safe owned silver already meets the OR-club obligation through EA's
  // club link. Reserve explicit identity lanes only for genuine shortages;
  // here the useful first page is bronze chemistry support for that silver.
  expect(x.transport.readCatalogPage.mock.calls[0][0]).toEqual({ start: 0, count: 20, level: 'bronze', nation: 34 });
  const plan = result.plans[0];
  expect(plan.estimatedCost).toBeLessThanOrEqual(1000);
  expect(plan.teamFacts.chemistry).toBeGreaterThanOrEqual(14);
  expect(plan.purchases.every(row => row.rating < 65 && !row.id)).toBe(true);
  expect(plan.selectedOwned.some(row => row.definitionId === 113)).toBe(true);
  expect(plan.selectedOwned.length + plan.purchaseCount).toBe(11);
  expect(result.diagnostics.nodes).toBeLessThanOrEqual(50000);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  const reused = await session.plan(x.input);
  expect(reused.status).toBe('suggested');
  expect(x.transport.readCatalogPage).toHaveBeenCalledOnce();
  expect(x.input.policy.onlyUntradeable).toBe(true);
});

function refinementFixture(joint = false) {
  const x = fixture();
  if (joint) x.input.inventory.items.pop();
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query);
    return { ...page, entries: Array.from({ length: query.start === 0 ? 20 : 1 }, (_, index) => ({
      ...page.entries[0], definitionId: query.start === 0 ? 901 + index : 921,
      ...(query.start === 0 && index > 0 ? { special: true } : {}),
    })), pageEndObserved: query.start !== 0 };
  });
  return x;
}

it.each([false, true])('prices all eligible Puzzle candidates before solving with zero EA quotes (joint=%s)', async joint => {
  const x = fixture();
  if (joint) x.input.inventory.items.pop();
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query);
    return { ...page, entries: [page.entries[0], { ...page.entries[0], definitionId: 902 }] };
  });
  const loadPublicPrices = vi.fn(async ids => ({ policy: { source: 'futgg' }, references: Object.fromEntries(ids.map(definitionId => [definitionId,
    { definitionId, season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source,
      { schema: 2, source, definitionId, season: '27', platform: 'pc', price: definitionId === 901 ? 5000 : 200,
        fetchedAt: x.now, sourceUpdatedAt: null, expiresAt: x.now + 300000, error: null }])) }])) }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 1 });
  expect(result.diagnostics.route).toBe(joint ? 'joint' : 'repair');
  expect(result.plans[0]).toMatchObject({ estimatedCost: 200,
    purchases: [{ definitionId: 902, estimatedUnitPrice: 200, priceSource: 'futgg' }] });
  expect(result.plans[0].purchases[0].observedBuyNow).toBeUndefined();
  expect(result.plans[0].conceptPlan).toMatchObject({ status: 'prepared', estimatedCost: 200 });
  expect(loadPublicPrices.mock.calls[0][0]).toEqual([901,902]);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('never falls back to EA or another source when the selected public quote is missing', async () => {
  const x = fixture();
  const loadPublicPrices = async ids => ({ policy: { source: 'futgg' }, references: Object.fromEntries(ids.map(definitionId => [definitionId,
    { definitionId, season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source,
      { schema: 2, source, definitionId, season: '27', platform: 'pc', price: source === 'futgg' ? null : 200,
        fetchedAt: x.now, sourceUpdatedAt: null, expiresAt: x.now + 300000, error: null }])) }])) });
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).plan(x.input);
  expect(result.status).toBe('blocked'); expect(result.plans).toEqual([]);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  expect(result.diagnostics.excludedUnavailable).toBe(1);
});

it('keeps the cheaper two-card repair first through pricing and concept-plan preparation without extra requests', async () => {
  const x = fixture(); x.input.challenge.rawRequirements[1].pairs[0].values = [31];
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query), card = page.entries[0];
    return { ...page, entries: [card, ...[902, 903].map(definitionId => ({ ...card,
      definitionId, nationId: 2, leagueId: 2, teamId: 22 }))] };
  });
  const loadPublicPrices = vi.fn(async ids => ({ policy: { source: 'futgg' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId,
      season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source, definitionId,
        season: '27', platform: 'pc', price: definitionId === 901 ? 5000 : 200,
        fetchedAt: x.now, sourceUpdatedAt: null, expiresAt: x.now + 300000, error: null }])) }])) }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 1,
    plans: [{ purchaseCount: 2, estimatedCost: 400, conceptPlan: { estimatedCost: 400 } },
      { purchaseCount: 1, estimatedCost: 5000 }],
    diagnostics: { estimatedCost: 400, priceSource: 'futgg' } });
  expect(loadPublicPrices).toHaveBeenCalledOnce();
  expect(x.transport.readCatalogPage).toHaveBeenCalledOnce();
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('retains a joint evaluator failure instead of fetching extra pages and reporting no plan', async () => {
  const x = fixture(); x.input.inventory.items.pop(); x.input.evaluateSquad = null;
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_TEAM_FACTS_UNAVAILABLE', requests: 1,
    diagnostics: { route: 'joint', localReason: 'FC27_PUZZLE_TEAM_FACTS_UNAVAILABLE', nodes: 0 } });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('skips joint search with empty market pages and reuses the bounded no-plan result', async () => {
  const x = fixture();
  x.input.challenge.rawRequirements[1].scope = 2;
  x.input.inventory.items = Array.from({ length: 25 }, (_, i) => ({ ...x.input.inventory.items[0],
    id: i + 1, definitionId: 101 + i, positions: [7] }));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: [] }));
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_REPAIR_NO_PLAN',
    diagnostics: { route: 'joint', localReason: 'FC27_PURCHASE_REPAIR_NO_PLAN', nodes: 0,
      truncated: false, quoteAttempts: 0 } });
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
  const repeat = await createFc27PuzzleProcurementSession(x.options).plan(x.input);
  expect(repeat).toMatchObject({ reason: 'FC27_PURCHASE_REPAIR_NO_PLAN', requests: 0 });
}, 30000);

it('queries only proven replacement versions, preserves untradeable-only, and reuses persisted reads after restart', async () => {
  const x = fixture(); const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 2, plans: [{ purchaseCount: 1, estimatedCost: 300,
    teamFacts: { chemistry: 33 }, requiresPurchasedMaterialApproval: true }], affordabilityVerified: false });
  expect(x.transport.readQuotePage).toHaveBeenCalledExactlyOnceWith({ definitionId: 901, start: 0, count: 20, maxBuy: null });
  const again = await createFc27PuzzleProcurementSession(x.options).plan(x.input);
  expect(again).toMatchObject({ status: 'suggested', requests: 0, cacheHits: 2 });
  expect(result.diagnostics).toMatchObject({ route: 'repair', catalogCandidates: 1, usableCandidates: 1,
    catalogAttempts: 1, quoteAttempts: 1, cacheHits: 0 });
  expect(again.diagnostics).toMatchObject({ catalogAttempts: 0, quoteAttempts: 0, cacheHits: 2 });
  expect(x.input.policy.onlyUntradeable).toBe(true);
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
});

it('reports catalog, search and completed quote counters on real awaits and cached reads', async () => {
  const x = fixture(); const progress = [];
  const result = await x.session.plan(x.input, { onProgress: value => progress.push(value) });
  expect(result.status).toBe('suggested');
  expect(progress).toEqual(expect.arrayContaining([
    expect.objectContaining({ phase: 'catalog-read', catalogPages: 1, catalogCandidates: 1 }),
    expect.objectContaining({ phase: 'local-market-search', nodes: expect.any(Number), maxNodes: 20000 }),
    expect.objectContaining({ phase: 'quote-read', quoteCompleted: 1, quoteTotal: 1, requests: 2 }),
  ]));
  const cached = [];
  expect((await x.session.plan(x.input, { onProgress: value => cached.push(value) })).requests).toBe(0);
  expect(cached.at(-1)).toMatchObject({ quoteCompleted: 1, quoteTotal: 1, requests: 0, cacheHits: 2 });
});

it('focuses the next catalog page from observed clubs and reuses the complete route on another click', async () => {
  const x = fixture(); x.input.inventory.items = [];
  x.input.challenge.rawRequirements = [
    { count: -1, scope: 0, pairs: [{ key: 3, values: [1] }] },
    { count: -1, scope: 1, pairs: [{ key: 9, values: [4] }] },
    { count: -1, scope: 2, pairs: [{ key: 35, values: [33] }] },
  ];
  const cards = Array.from({ length: 11 }, (_, index) => ({ definitionId: 901 + index, rating: 60,
    rarity: 0, nationId: 1, leagueId: 1, teamId: 123, positions: [5], groups: [],
    special: false, evolution: false, cosmetic: false }));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: query.team === 123 ? cards : cards.slice(0, 3) }));
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', plans: [{ purchaseCount: 11 }],
    diagnostics: { catalogPages: 2, catalogAttempts: 2, quoteAttempts: 11 } });
  expect(x.transport.readCatalogPage.mock.calls.map(([query]) => query)).toEqual([
    { start: 0, count: 20, level: 'bronze' }, { start: 0, count: 20, level: 'bronze', team: 123 },
  ]);
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({
    status: 'suggested', requests: 0, cacheHits: 13,
  });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(11);
});

it('persists a rate limit and never automatically retries it on another click', async () => {
  const x = fixture(); x.transport.readCatalogPage.mockRejectedValue(new Error('FC27_MARKET_HTTP_429'));
  expect(await x.session.plan(x.input)).toMatchObject({ status: 'blocked', reason: 'FC27_MARKET_HTTP_429' });
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({ requests: 0, reason: 'FC27_MARKET_HTTP_429' });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
});

it.each(['FC27_MARKET_METHOD_0_CHANGED', 'FC27_MARKET_METHOD_7_MISSING'])('re-probes cached %s on the next explicit action', async reason => {
  const x = fixture();
  x.options.createTransport.mockRejectedValueOnce(new Error(reason));
  expect(await x.session.plan(x.input)).toMatchObject({ status: 'blocked', reason, requests: 0 });
  x.transport.readCatalogPage.mockImplementationOnce(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: x.now, entries: [{ definitionId: 901, rating: 60, rarity: 0, nationId: 1, leagueId: 1,
      teamId: 11, positions: [5], groups: [], special: false, evolution: false, cosmetic: false }] }));
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({ status: 'suggested', requests: 2,
    diagnostics: { failureSource: null } });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
});

it('checks a still-unknown runtime only once per explicit click without sending a request', async () => {
  const x = fixture();
  x.options.createTransport.mockRejectedValue(new Error('FC27_MARKET_METHOD_0_CHANGED'));
  for (let i = 0; i < 2; i++) {
    expect(await x.session.plan(x.input)).toMatchObject({ reason: 'FC27_MARKET_METHOD_0_CHANGED', requests: 0 });
    expect(x.options.createTransport).toHaveBeenCalledTimes(i + 1);
  }
  expect(x.transport.readCatalogPage).not.toHaveBeenCalled();
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it.each(['catalog', 'quote'])('recovers a cached %s 401 on a later action, retaining successful data', async kind => {
  const x = fixture(); let clock = x.now;
  const options = { ...x.options, now: () => clock };
  const method = kind === 'catalog' ? 'readCatalogPage' : 'readQuotePage';
  const success = x.transport[method].getMockImplementation();
  x.transport[method].mockRejectedValueOnce(Object.assign(new Error('FC27_MARKET_HTTP_401'), {
    marketFailure: { httpStatus: 401, eaCode: 1234, response: 'secret' },
  }));
  const failed = await createFc27PuzzleProcurementSession(options).plan(x.input);
  expect(failed).toMatchObject({ reason: 'FC27_MARKET_HTTP_401', diagnostics: {
    failureSource: 'request', httpStatus: 401, eaCode: 1234, retryAfterSeconds: 30, authRecoveries: 0,
  } });
  expect(JSON.stringify([...x.cache.values()])).not.toContain('secret');
  clock += 29999;
  expect(await createFc27PuzzleProcurementSession(options).plan(x.input)).toMatchObject({
    reason: 'FC27_MARKET_HTTP_401', requests: 0, diagnostics: { failureSource: 'cache', retryAfterSeconds: 1 },
  });
  expect(x.transport[method]).toHaveBeenCalledTimes(1);
  clock++;
  x.transport[method].mockImplementation(async query => ({ ...await success(query), observedAt: clock }));
  expect(await createFc27PuzzleProcurementSession(options).plan(x.input)).toMatchObject({
    status: 'suggested', diagnostics: { authRecoveries: 1, failureSource: null },
  });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(kind === 'catalog' ? 2 : 1);
  expect(x.transport[method]).toHaveBeenCalledTimes(2);
  expect(await createFc27PuzzleProcurementSession(options).plan(x.input)).toMatchObject({ requests: 0, cacheHits: 2 });
});

it('recovers legacy 401 records without clearing journals and stops after one fresh failure', async () => {
  const x = fixture(); await x.session.plan(x.input);
  const key = [...x.cache.keys()].find(key => key.includes(':quote:'));
  const old = x.cache.get(key);
  x.cache.set(key, { schema: 1, kind: old.kind, query: old.query, at: x.now - 30000,
    state: 'blocked', reason: 'FC27_MARKET_HTTP_401' });
  const journal = { phase: 'save-pending' }; x.cache.set('unrelated-journal', journal);
  x.transport.readQuotePage.mockRejectedValue(new Error('FC27_MARKET_HTTP_401'));
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({
    reason: 'FC27_MARKET_HTTP_401', requests: 1, cacheHits: 1,
    diagnostics: { authRecoveries: 1, failureSource: 'request', retryAfterSeconds: 30 },
  });
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({
    requests: 0, diagnostics: { failureSource: 'cache', authRecoveries: 0 },
  });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(2);
  expect(x.cache.get('unrelated-journal')).toEqual(journal);
});

it('retries a cached market entity failure after the reviewed factory chain changes', async () => {
  const x = fixture();
  await x.session.plan(x.input);
  const key = [...x.cache.keys()].find(value => value.includes(':catalog:'));
  const old = x.cache.get(key);
  x.cache.set(key, { schema: 1, kind: old.kind, query: old.query, at: x.now - 1000,
    state: 'blocked', reason: 'FC27_MARKET_ENTITY_UNVERIFIED' });
  const result = await createFc27PuzzleProcurementSession(x.options).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 1,
    diagnostics: { failureSource: null, catalogAttempts: 1 } });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(2);
});

it.each(['pending', 'unknown', '403', '429', '500'])('does not renew %s as an authentication failure', async state => {
  const x = fixture(); await x.session.plan(x.input);
  const key = [...x.cache.keys()].find(key => key.includes(':quote:'));
  const record = x.cache.get(key); delete record.result;
  Object.assign(record, { at: x.now - 6000000, state: /^\d+$/.test(state) ? 'blocked' : state,
    reason: `FC27_MARKET_HTTP_${/^\d+$/.test(state) ? state : '401'}` });
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({ status: 'blocked', requests: 0 });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(1);
});

it('does not overwrite an eligible 401 record if the current target changes during its read', async () => {
  const x = fixture(); await x.session.plan(x.input);
  const key = [...x.cache.keys()].find(key => key.includes(':quote:'));
  const record = { ...x.cache.get(key), state: 'blocked', reason: 'FC27_MARKET_HTTP_401', at: x.now - 30000 };
  delete record.result; x.cache.set(key, record);
  let changed = false;
  const session = createFc27PuzzleProcurementSession({ ...x.options, get: async (k, fallback) => {
    const result = await x.options.get(k, fallback); if (k === key) changed = true; return result;
  } });
  expect(await session.plan(x.input, { assertCurrent: () => {
    if (changed) throw new Error('FC27_PUZZLE_FILL_TARGET_CHANGED');
  } })).toMatchObject({ reason: 'FC27_PUZZLE_FILL_TARGET_CHANGED', requests: 0 });
  expect(x.cache.get(key)).toEqual(record);
});

it('does not query prices for candidates that cannot meet the original full-squad requirements', async () => {
  const x = fixture(); x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27',
    source: 'ea-defid', query, observedAt: x.now, entries: [] }));
  expect(await x.session.plan(x.input)).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_REPAIR_NO_PLAN',
    diagnostics: { stage: 'local-market-search', catalogCandidates: 0, usableCandidates: 0, quoteAttempts: 0,
      localReason: 'FC27_PURCHASE_REPAIR_NO_PLAN' } });
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('keeps the quote-stage failure evidence without issuing additional requests', async () => {
  const x = fixture(); x.transport.readQuotePage.mockRejectedValue(new Error('FC27_MARKET_HTTP_429'));
  expect(await x.session.plan(x.input)).toMatchObject({ status: 'blocked', reason: 'FC27_MARKET_HTTP_429',
    diagnostics: { stage: 'quote-read', catalogCandidates: 1, unpricedPlans: expect.any(Number),
      catalogAttempts: 1, quoteAttempts: 1 } });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(1);
});

it('refreshes only expired successful quotes once and reuses the renewed result', async () => {
  const x = fixture(); await x.session.plan(x.input);
  x.transport.readQuotePage.mockImplementation(async query => ({ status: 'observed', season: '27', platform: x.input.context.platform,
    source: 'ea-visible-buy-now', definitionId: query.definitionId, observedAt: x.now + 600001, eligible: 1, price: 350 }));
  const expired = createFc27PuzzleProcurementSession({ ...x.options, now: () => x.now + 600001 });
  expect(await expired.plan(x.input)).toMatchObject({ status: 'suggested', requests: 1, cacheHits: 1,
    plans: [{ estimatedCost: 350 }] });
  expect(await expired.plan(x.input)).toMatchObject({ status: 'suggested', requests: 0, cacheHits: 2 });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(2);
});

it('retains a failed renewal after expiry without falling back to the old quote or retrying', async () => {
  const x = fixture(); await x.session.plan(x.input);
  x.transport.readQuotePage.mockRejectedValue(new Error('FC27_MARKET_HTTP_429'));
  const options = { ...x.options, now: () => x.now + 600001 };
  expect(await createFc27PuzzleProcurementSession(options).plan(x.input)).toMatchObject({ reason: 'FC27_MARKET_HTTP_429', requests: 1, plans: [] });
  expect(await createFc27PuzzleProcurementSession(options).plan(x.input)).toMatchObject({ reason: 'FC27_MARKET_HTTP_429', requests: 0, plans: [] });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(2);
});

it('refuses context drift before querying', async () => {
  const x = fixture();
  expect(await x.session.plan(x.input, { assertCurrent: () => { throw new Error('FC27_PUZZLE_FILL_TARGET_CHANGED'); } }))
    .toMatchObject({ reason: 'FC27_PUZZLE_FILL_TARGET_CHANGED', requests: 0 });
});

it('stops quoting alternatives after the first complete priced repair plan', async () => {
  const x = fixture();
  const catalog = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await catalog(query);
    page.entries = Array.from({ length: 8 }, (_, index) => ({ ...page.entries[0], definitionId: 901 + index }));
    return page;
  });
  expect(await x.session.plan(x.input)).toMatchObject({ status: 'suggested', requests: 2 });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(1);
});

it.each([false, true])('refines a high-cost plan with a cheaper next page (joint=%s)', async joint => {
  const x = fixture();
  if (joint) x.input.inventory.items.pop();
  const catalog = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await catalog(query);
    const base = page.entries[0];
    const entries = Array.from({ length: query.start === 0 ? 20 : 1 }, (_, index) => ({
      ...base, definitionId: query.start === 0 ? 901 + index : 921,
      ...(query.start === 0 && index > 0 ? { special: true } : {}),
    }));
    return { ...page, entries, pageEndObserved: query.start !== 0 };
  });
  const loadPublicPrices = publicPrices(x, definitionId => definitionId === 921 ? 200 : 10000);
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices }).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', diagnostics: {
    catalogAttempts: 2, catalogCandidates: 21, estimatedCost: 200,
  } });
  expect(result.plans[0].estimatedCost).toBe(200);
  expect(result.plans[0].purchases[0]).toMatchObject({ definitionId: 921, estimatedUnitPrice: 200 });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(2);
});

it.each([false, true])('retains the incumbent when later candidates cost more, reusing pages after restart (joint=%s)', async joint => {
  const x = refinementFixture(joint);
  const loadPublicPrices = publicPrices(x, id => id === 921 ? 12000 : 10000);
  const options = { ...x.options, loadPublicPrices };
  const first = await createFc27PuzzleProcurementSession(options).plan(x.input);
  expect(first).toMatchObject({ status: 'suggested', plans: [{ estimatedCost: 10000 }], diagnostics: {
    initialEstimatedCost: 10000, estimatedCost: 10000, refinementPasses: 2,
  } });
  expect(first.diagnostics.nodes).toBeLessThanOrEqual(joint ? 50000 : 20000);
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(3);
  const second = await createFc27PuzzleProcurementSession(options).plan(x.input);
  expect(second).toMatchObject({ status: 'suggested', requests: 0, cacheHits: 3, plans: [{ estimatedCost: 10000 }] });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(3);
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('does not paginate an explicitly exhausted catalog lane', async () => {
  const x = refinementFixture();
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => ({ ...await original(query), pageEndObserved: true }));
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, () => 10000) }).plan(x.input);
  expect(result.status).toBe('suggested');
  expect(x.transport.readCatalogPage.mock.calls.every(([query]) => query.start === 0)).toBe(true);
});

it.each(['FC27_MARKET_HTTP_401', 'FC27_MARKET_HTTP_429'])('does not hide a later catalog %s behind a valid incumbent', async reason => {
  const x = refinementFixture();
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    if (query.start > 0) throw Error(reason);
    return original(query);
  });
  const result = await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, () => 10000) }).plan(x.input);
  expect(result).toMatchObject({ status: 'blocked', reason, plans: [], diagnostics: { initialEstimatedCost: 10000 } });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(2);
});

it('refuses context drift during refinement even when the first plan was valid', async () => {
  const x = refinementFixture(); let changed = false;
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query); if (query.start > 0) changed = true; return page;
  });
  expect(await createFc27PuzzleProcurementSession({ ...x.options, loadPublicPrices: publicPrices(x, () => 10000) }).plan(x.input,
    { assertCurrent: () => { if (changed) throw Error('FC27_PUZZLE_FILL_TARGET_CHANGED'); } }))
    .toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_FILL_TARGET_CHANGED', plans: [] });
});

it('keeps the valid incumbent when a new candidate lacks the selected public quote, without EA quote fallback', async () => {
  const x = refinementFixture();
  const result = await createFc27PuzzleProcurementSession({ ...x.options,
    loadPublicPrices: publicPrices(x, id => id === 921 ? null : 10000) }).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', plans: [{ estimatedCost: 10000 }], diagnostics: { excludedUnavailable: 1 } });
  expect(x.transport.readQuotePage).not.toHaveBeenCalled();
});

it('rechecks incumbent quote expiry before returning after refinement', async () => {
  const x = refinementFixture(); let clock = x.now;
  const original = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query);
    if (query.start > 0) clock += 300001;
    return { ...page, observedAt: clock };
  });
  expect(await createFc27PuzzleProcurementSession({ ...x.options, now: () => clock,
    loadPublicPrices: publicPrices(x, () => 10000) }).plan(x.input))
    .toMatchObject({ status: 'blocked', reason: 'FC27_BUY_REFERENCE_PRICE_EXPIRED', plans: [] });
});

it('retains the improved total cost when a third lane produces no cheaper result', async () => {
  const x = refinementFixture();
  const original = x.transport.readCatalogPage.getMockImplementation();
  let pageIndex = 0;
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await original(query);
    if (++pageIndex === 3) return { ...page, entries: [{ ...page.entries[0], definitionId: 922 }] };
    return page;
  });
  const result = await createFc27PuzzleProcurementSession({ ...x.options,
    loadPublicPrices: publicPrices(x, id => id === 921 ? 800 : 10000) }).plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', diagnostics: {
    initialEstimatedCost: 10000, estimatedCost: 800, refinementPasses: 2,
  } });
  expect(result.plans[0].estimatedCost).toBe(800);
});

it.each([false, true])('shares all three search slices and retains the incumbent at exhaustion (joint=%s)', async joint => {
  const x = refinementFixture(joint);
  const budget = joint ? 50000 : 20000;
  const method = joint ? 'suggestFc27PuzzleJointPurchasesCooperatively' : 'suggestFc27PuzzlePurchasesCooperatively';
  const original = procurement[method]; let pass = 0; let spent = 0;
  const spy = vi.spyOn(procurement, method).mockImplementation(async (...args) => {
    const options = args.at(-1);
    const slice = options[joint ? 'maxNodes' : 'maxChecks'];
    expect(slice).toBe(Math.floor((budget - spent) / (3 - pass)));
    spent += slice;
    if (pass++) return { status: 'blocked', reason: 'FC27_PUZZLE_SEARCH_LIMIT', plans: [], truncated: true,
      ...(joint ? { nodes: slice } : { checks: slice }) };
    const result = await original(...args);
    return { ...result, ...(joint ? { nodes: slice } : { checks: slice }) };
  });
  try {
    const result = await createFc27PuzzleProcurementSession({ ...x.options,
      loadPublicPrices: publicPrices(x, () => 10000) }).plan(x.input);
    expect(result).toMatchObject({ status: 'suggested', plans: [{ estimatedCost: 10000 }], diagnostics: {
      initialEstimatedCost: 10000, nodes: budget, optimizationBudgetExhausted: true,
      searchComplete: false, optimalWithinPool: false,
    } });
    expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(3);
  } finally { spy.mockRestore(); }
});

it('reserves joint search budget for later catalog lanes when page one has no plan', async () => {
  const x = refinementFixture(true);
  const original = procurement.suggestFc27PuzzleJointPurchasesCooperatively;
  const budgets = [];
  const spy = vi.spyOn(procurement, 'suggestFc27PuzzleJointPurchasesCooperatively').mockImplementation(async (...args) => {
    const options = args.at(-1); budgets.push(options.maxNodes);
    if (budgets.length === 1) return { status: 'blocked', reason: 'FC27_PUZZLE_SEARCH_LIMIT',
      nodes: options.maxNodes, truncated: true, searchComplete: false, plans: [] };
    return original(...args);
  });
  try {
    const result = await createFc27PuzzleProcurementSession({ ...x.options,
      loadPublicPrices: publicPrices(x, () => 200) }).plan(x.input);
    expect(result.status).toBe('suggested');
    expect(budgets[0]).toBe(16666);
    expect(x.transport.readCatalogPage.mock.calls.length).toBeGreaterThan(1);
    expect(result.diagnostics.nodes).toBeLessThanOrEqual(50000);
  } finally { spy.mockRestore(); }
});

it('continues to procurement and persists a full concept plan when an owned slot is missing', async () => {
  const x = fixture(); x.input.inventory.items.pop();
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', plans: [{ purchaseCount: 1,
    conceptPlan: { status: 'prepared', purchaseCount: 1, slots: expect.any(Array) } }] });
  expect(result.plans[0].conceptPlan.slots.filter(slot => slot.kind === 'concept')).toHaveLength(1);
  const again = await createFc27PuzzleProcurementSession(x.options).plan(x.input);
  expect(again.requests).toBe(0);
});

it('prices every missing slot in an eleven-card concept plan and reuses all reads after restart', async () => {
  const x = fixture();
  x.input.challenge.slotCount = 11;
  x.input.challenge.formation = { id: 16, positions: Array(11).fill(5) };
  x.input.challenge.rawRequirements = [{ count: -1, scope: 2, pairs: [{ key: 3, values: [1] }] }];
  x.input.inventory.items = [];
  const entries = Array.from({ length: 11 }, (_, index) => ({ definitionId: 2000 + index,
    rating: 60, nationId: 2, teamId: 10 + index, leagueId: 2, positions: [5], rarity: 0,
    groups: [], special: false, evolution: false, cosmetic: false }));
  x.transport.readCatalogPage.mockImplementation(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: x.now, entries }));
  x.transport.readQuotePage.mockImplementation(async query => ({ status: 'observed', season: '27',
    platform: x.input.context.platform, source: 'ea-visible-buy-now', definitionId: query.definitionId,
    observedAt: x.now, eligible: 1, price: 200 }));
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 12,
    plans: [{ purchaseCount: 11, estimatedCost: 2200, conceptPlan: { status: 'prepared', purchaseCount: 11 } }] });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(11);
  expect(new Set(x.transport.readQuotePage.mock.calls.map(([query]) => query.definitionId)).size).toBe(11);
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input))
    .toMatchObject({ status: 'suggested', requests: 0, cacheHits: 12 });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(11);
});

it.each([false, true])('replans without an unavailable version using the same catalog (joint=%s)', async joint => {
  const x = fixture(); if (joint) x.input.inventory.items.pop();
  const catalog = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await catalog(query); page.entries.push({ ...page.entries[0], definitionId: 902 }); return page;
  });
  const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query),
    eligible: query.definitionId === 901 ? 0 : 1, price: query.definitionId === 901 ? null : 300 }));
  const result = await x.session.plan(x.input);
  expect(result).toMatchObject({ status: 'suggested', requests: 3, diagnostics: { excludedUnavailable: 1, replans: joint ? 1 : 0 },
    plans: [{ purchases: [{ definitionId: 902 }], conceptPlan: { status: 'prepared' } }] });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(1);
  expect(x.transport.readQuotePage.mock.calls.map(([q]) => q.definitionId)).toEqual([901, 902]);
  expect(await createFc27PuzzleProcurementSession(x.options).plan(x.input)).toMatchObject({ status: 'suggested', requests: 0 });
});

it('reports unavailable quotes when the sampled candidates are exhausted, without querying a version twice', async () => {
  const x = fixture(); const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query), eligible: 0, price: null }));
  expect(await x.session.plan(x.input)).toMatchObject({ reason: 'FC27_PURCHASE_QUOTES_UNAVAILABLE',
    diagnostics: { excludedUnavailable: 1 } });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(1);
});

it.each([null, 5000])('accepts quotes above 2000 within the configured ceiling %j', async quoteCeiling => {
  const x = fixture(); const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query), price: 4500 }));
  expect(await x.session.plan(x.input, { quoteCeiling })).toMatchObject({ status: 'suggested', quoteCeiling,
    plans: [{ estimatedCost: 4500, conceptPlan: { status: 'prepared' } }] });
  expect(x.transport.readQuotePage).toHaveBeenCalledExactlyOnceWith({ definitionId: 901, start: 0, count: 20, maxBuy: quoteCeiling });
});

it('keeps quote caches separate across price settings and reuses catalog data', async () => {
  const x = fixture(); const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query),
    eligible: query.maxBuy === 2000 ? 0 : 1, price: query.maxBuy === 2000 ? null : 4500 }));
  expect(await x.session.plan(x.input, { quoteCeiling: 2000 })).toMatchObject({ reason: 'FC27_PURCHASE_QUOTES_UNAVAILABLE', quoteCeiling: 2000 });
  const count = x.transport.readCatalogPage.mock.calls.length;
  expect(await x.session.plan(x.input, { quoteCeiling: 5000 })).toMatchObject({ status: 'suggested', requests: 1 });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(count);
  expect(await x.session.plan(x.input, { quoteCeiling: 2000 })).toMatchObject({ reason: 'FC27_PURCHASE_QUOTES_UNAVAILABLE', requests: 0 });
  expect(x.transport.readQuotePage).toHaveBeenCalledTimes(2);
});

it('rejects an over-ceiling quote rather than silently increasing the setting', async () => {
  const x = fixture(); const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query), price: 4500 }));
  expect(await x.session.plan(x.input, { quoteCeiling: 3000 })).toMatchObject({ reason: 'FC27_PURCHASE_QUOTE_UNVERIFIED', plans: [] });
});

it('continues after a read budget stop using cached observations without poisoning unsent queries', async () => {
  const x = fixture(); const catalog = x.transport.readCatalogPage.getMockImplementation();
  x.transport.readCatalogPage.mockImplementation(async query => {
    const page = await catalog(query);
    page.entries = Array.from({ length: 20 }, (_, i) => ({ ...page.entries[0], definitionId: 901 + i + (query.team ? 0 : 20) }));
    return page;
  });
  const quote = x.transport.readQuotePage.getMockImplementation();
  x.transport.readQuotePage.mockImplementation(async query => ({ ...await quote(query),
    eligible: query.definitionId === 925 ? 1 : 0, price: query.definitionId === 925 ? 300 : null }));
  expect(await x.session.plan(x.input)).toMatchObject({ reason: 'FC27_PURCHASE_READ_BUDGET', requests: 25 });
  expect([...x.cache.values()].every(record => record.state === 'observed')).toBe(true);
  expect(x.options.createTransport).toHaveBeenCalledWith({ maxRequests: 25 });
  const catalogs = x.transport.readCatalogPage.mock.calls.length;
  const resumed = await createFc27PuzzleProcurementSession(x.options).plan(x.input);
  expect(resumed).toMatchObject({ status: 'suggested', requests: 2, plans: [{ purchases: [{ definitionId: 925 }] }] });
  expect(x.transport.readCatalogPage).toHaveBeenCalledTimes(catalogs);
  const ids = x.transport.readQuotePage.mock.calls.map(([query]) => query.definitionId);
  expect(new Set(ids).size).toBe(ids.length);
});
