import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { executionRuntime } from '../helpers/fc27-execution-runtime.js';
import { addStorageRuntime } from '../helpers/fc27-storage-runtime.js';
import { createFc27AcceptanceSession } from '../../src/adapters/browser/fc27-acceptance-session.js';
import { readFc27PuzzlePage, readFc27PuzzlePageSnapshot } from '../../src/adapters/ea/fc27-puzzle-page.js';
import { inspectFc27PuzzlePlan } from '../../src/adapters/ea/fc27-puzzle-read.js';
import { findFc27PuzzleRepairSeed, planFc27PuzzleRepairQueries, planFc27PuzzleShortageQueries } from '../../src/fc27/puzzle-procurement.js';
import { traditionalJournalScope } from '../../src/fc27/traditional-journal.js';
import { readFc27Context } from '../../src/adapters/ea/fc27-local-read.js';
import { contextKey } from '../../src/fc27/prelaunch-contract.js';
import { createFcatDiagnosticLog } from '../../src/diagnostics/fcat-diagnostic-log.js';
import { fc27ConceptPendingKey } from '../../src/fc27/puzzle-concept-session.js';
import { FC27_BUY_SERVICE_METHODS } from '../../src/adapters/ea/fc27-puzzle-buy.js';
import { createPurchasePriceApproval } from '../../src/fc27/purchase-price-approval.js';
import observation from '../fixtures/fc27-puzzle-plan-observation.json';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as procurement from '../../src/fc27/puzzle-procurement.js';
import * as puzzlePreview from '../../src/fc27/puzzle-preview.js';
import { evaluateFc27PuzzleRating } from '../../src/fc27/puzzle-evaluator.js';

const fsuSource = readFileSync(new URL('../../FSU_mod/【FSU】EAFC FUT WEB 增强器-26.09_mod.user.js', import.meta.url), 'utf8');
const fsuBuyStart = fsuSource.indexOf('events.buyConceptPlayer = async');
const fsuBuyBody = fsuSource.slice(fsuBuyStart, fsuSource.indexOf('events.buyPlayer = async', fsuBuyStart));

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1000000); });
afterEach(() => vi.useRealTimers());

function fixture({ bricks = [], gold = false, marquee = false, diagnosticLog, publicPrices } = {}) {
  const x = executionRuntime(); const { root, state, challenge } = x;
  state.players = state.players.slice(0, 11 - bricks.length);
  root.repositories.Item.club.items._collection = {};
  state.playerFacts = { nationId: 27, teamId: 1, basePossiblePositions: [5], groups: [] };
  for (const player of state.players) root.repositories.Item.club.items._collection[player.id] = root.factories.Item.createItem(player);
  Object.assign(root.SBCEligibilityScope, { LOWER: 1 });
  Object.assign(root.SBCEligibilityKey, { CHEMISTRY_POINTS: 35 });
  challenge.eligibilityRequirements.push({ count: -1, scope: 0, kvPairs: { _collection: { 35: [14] } } });
  if (bricks.length) {
    state.simpleBrickIndices = bricks;
    challenge.eligibilityRequirements.pop();
  }
  if (gold) {
    state.playerFacts._rating = 80;
    challenge.eligibilityRequirements[0].kvPairs._collection[3] = [3];
    for (const player of state.players) root.repositories.Item.club.items._collection[player.id] = root.factories.Item.createItem(player);
  }
  if (marquee) {
    Object.assign(root.SBCEligibilityKey, { NATION_ID: 10, CLUB_COUNT: 9, PLAYER_LEVEL: 17 });
    x.set.id = challenge.setId = observation.setId; challenge.id = observation.challengeId;
    x.set.name = challenge.name = 'Recorded Marquee requirements / synthetic inventory';
    challenge.eligibilityRequirements = observation.rawRequirements.map(rule => ({ count: rule.count, scope: rule.scope,
      kvPairs: { _collection: Object.fromEntries(rule.pairs.map(pair => [pair.key, pair.values])) } }));
    state.formation = { id: observation.layout.formation.id,
      positions: observation.layout.formation.positions.map(typeId => ({ typeId })) };
    state.playerFactsById = Object.fromEntries(state.players.map((player, index) => [player.id, {
      _rating: index < 3 ? 70 : 60, teamId: index % 3 + 1,
      basePossiblePositions: [observation.layout.formation.positions[index]],
    }]));
    root.services.SBC.repository.sets._collection = { [x.set.id]: { ...x.set, challenges: [challenge] } };
    for (const player of state.players) root.repositories.Item.club.items._collection[player.id] = root.factories.Item.createItem(player);
  }
  root.UTItemEntity = { LEGENDS_CLUB_ID: 9001, LEGENDS_LEAGUE_ID: 9002, LEAGUE_HERO_CLUB_ID: 9003, HALL_OF_FUT_CLUB_ID: 9004 };
  root.UTServerSettingsRepository = { KEY: { CHEMISTRY_PROFILES_ENABLED: 'chemistry',
    SQUAD_RATING_FLOAT_CALCULATION_ENABLED: 'rating', SUPER_CHEM_RARITY_IDS: 'super' } };
  root.services.Configuration = { checkFeatureEnabled: () => false };
  root.repositories.ServerSettings = { getStringSettingByKey: () => '' };
  root.repositories.TeamConfig = { teamLinks: new Map() };
  root.repositories.Chemistry = { parameters: [1, 2, 3].map(id => ({ id,
    thresholds: [2, 5, 8].map(requirement => ({ requirement, points: 1 })) })),
    profiles: [{ id: 1, maxChem: false, baseOverride: false, applicableRarityIds: [],
      rules: [1, 2, 3].map(parameterId => ({ parameterId, calculationType: 1, contribution: 1 })) }] };
  let operationSequence = 0;
  root.crypto.randomUUID = () => `native-test-${++operationSequence}`;
  root.document = {};
  const anchor = { isConnected: true, ownerDocument: root.document };
  root.UTSBCSquadSplitViewController = class {};
  root.UTSBCSquadDetailPanelViewController = class {};
  challenge.squad = { _formation: state.formation, simpleBrickIndices: bricks, customBrickIndices: [],
    _players: Array.from({ length: 23 }, (_, index) => ({ index, _item: { id: 0 } })) };
  Object.setPrototypeOf(challenge.squad, root.UTSquadEntity.prototype);
  root.UTSquadEntity.prototype.getPlayers = function () { return this._players; };
  challenge.squad.onDataUpdated = new root.EAObservable();
  challenge.onDataChange = new root.EAObservable();
  const detail = Object.assign(new root.UTSBCSquadDetailPanelViewController(), {
    _set: x.set, _challenge: challenge, getView: () => ({ _btnExchange: { getRootElement: () => anchor } }),
  });
  const controller = Object.assign(new root.UTSBCSquadSplitViewController(), {
    _set: x.set, _challengeId: challenge.id, _challengeDetailsController: { currentController: detail },
  });
  root.getAppMain = () => ({ getRootViewController: () => ({ currentController: {
    currentController: { currentController: controller },
  } }) });
  const data = new Map();
  const restart = () => createFc27AcceptanceSession({ root, liveEnabled: true, diagnosticLog, publicPrices,
    gmRequest: options => options.onload({ status: 200, responseText: JSON.stringify({ data:
      Array.from({ length: 32 }, (_, i) => ({ resource_id: 901 + i, ID: 101 + i, Player_Resource: 901 + i, LCPrice: 200 })) }) }),
    gmGetValue: async (key, fallback) => structuredClone(data.get(key) ?? fallback),
    gmSetValue: async (key, value) => { data.set(key, structuredClone(value)); },
    lockManager: { request: async (name, _options, task) => task({ name, mode: 'exclusive' }) } });
  const session = restart();
  const fill = async () => {
    const promise = session.solveAndFillPuzzle({ setId: x.set.id, challengeId: challenge.id }, {
      isCurrent: () => readFc27PuzzlePage(root)?.challengeId === challenge.id,
    });
    await vi.runAllTimersAsync(); return promise;
  };
  return { ...x, data, fill, session, controller, detail, restart };
}

it.each([true, false])('reports the effective FSU league restriction when enabled=%s without changing it', async enabled => {
  const x = fixture();
  x.root.info.build.league = enabled;
  x.root.info.set.shield_league = [13, 31];
  const target = { setId: x.set.id, challengeId: x.challenge.id };
  const snapshot = readFc27PuzzlePageSnapshot(x.root, target);
  let received;
  const report = await inspectFc27PuzzlePlan(x.root, { ...target, layout: snapshot.layout,
    catalog: { status: 'observed', challenges: [snapshot.challenge] } }, input => {
    received = input.policy;
    return { status: 'blocked', reason: 'FC27_PUZZLE_CONSTRAINT_SHORTAGE', selected: [] };
  });
  expect(report.policy).toMatchObject({ onlyUntradeable: true, excludedLeagueIds: enabled ? [13, 31] : [] });
  expect(report.policy.excludedLeagueIds).not.toBe(received.excludedLeagueIds);
  expect(x.root.info.build.league).toBe(enabled);
  expect(x.calls).toEqual([]);
});

it('runs the real page reader, planner, session and provider with one selected-Club query and no catalog scan', async () => {
  const x = fixture();
  expect(await x.fill()).toMatchObject({ status: 'filled', saved: true, submitted: false });
  expect(x.calls.map(call => call.kind === 'request' ? `${call.method} ${new URL(call.url).pathname.split('/').at(-1)}` : call.kind))
    .toEqual(['squad', 'POST club', 'squad', 'PUT squad', 'squad']);
  expect(x.calls.find(call => call.method === 'POST').body.defId.split(',').map(Number).sort((a, b) => a - b))
    .toEqual(Array.from({ length: 11 }, (_, i) => i + 101));
  expect([...x.data.values()].find(value => value?.kind === 'puzzle-fill')).toMatchObject({ phase: 'saved', submitted: false });
});

function moveFixtureCardToStorage(x, id = 1) {
  const player = x.state.players.find(item => item.id === id);
  const storage = addStorageRuntime(x, { payload: [{ ...player, pile: 8 }] });
  x.state.players = x.state.players.filter(item => item.id !== id);
  delete x.root.repositories.Item.club.items._collection[id];
  x.state.playerFactsById ??= {};
  x.state.playerFactsById[id] = { ...x.state.playerFactsById[id], utasPile: 8 };
  x.root.repositories.Item.storage._collection[id] = x.root.factories.Item.createItem({ ...player, pile: 8 });
  x.state.filterClubQueries = true;
  return storage;
}

// Reproduce the 296/409 cache shape, not the unknown roster or challenge rules.
function partialPuzzleClub() {
  const events = [];
  const x = fixture({ diagnosticLog: { record: event => events.push(event) } });
  const { base } = x.root.info;
  const repo = x.root.repositories.Item.club.items;
  const full = repo._collection;
  repo._collection = {};
  for (let id = 100; id < 123; id++) {
    const card = x.root.factories.Item.createItem({ id, resourceId: id + 1000 });
    repo._collection[id] = { ...card, _rating: 90 };
  }
  base.state = true;
  base.clubCache = { status: 'ready', expected: 864, verified: 864 };
  const restore = () => {
    repo._collection = full;
    base.state = true;
    base.clubCache = { status: 'ready', expected: 11, verified: 11 };
    return true;
  };
  const reload = x.root.events.reloadPlayers = vi.fn(async () => restore());
  return { ...x, events, repo, base, reload, restore };
}

it('296/409: refreshes a partial Club once before solving, checks the new total and saves only the fresh lineup', async () => {
  const x = partialPuzzleClub();
  expect(await x.fill()).toMatchObject({ status: 'filled', submitted: false, selectedCount: 11 });
  expect(x.reload).toHaveBeenCalledExactlyOnceWith({ reason: 'puzzle-inventory', showLoader: false, forceReset: true });
  expect(x.events).toContainEqual(expect.objectContaining({ event: 'inventory-reload', status: 'verified',
    inventoryRawClubCount: 23, requestedCount: 864, inventoryClubCount: 11 }));
  expect(x.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(c => /defid|transfermarket|skipUserSquadValidation/.test(c.url ?? ''))).toBe(false);
  expect((await x.fill()).reason).toBe('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
  expect(x.reload).toHaveBeenCalledTimes(1);
});

it.each(['failed', 'rejected', 'incomplete', 'unavailable', 'timeout'])('blocks incomplete Puzzle reload (%s) before procurement and allows a later retry', async mode => {
  const x = partialPuzzleClub();
  if (mode === 'failed') x.reload.mockResolvedValueOnce(false);
  if (mode === 'rejected') x.reload.mockRejectedValueOnce(Error('private detail'));
  if (mode === 'incomplete') x.reload.mockResolvedValueOnce(true);
  if (mode === 'unavailable') x.root.events.reloadPlayers = null;
  if (mode === 'timeout') x.reload.mockReturnValueOnce(new Promise(() => {}));
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_INVENTORY_RELOAD_FAILED' });
  expect(x.events).toContainEqual(expect.objectContaining({ event: 'inventory-reload', status: 'blocked' }));
  expect(x.events.some(e => e.event === 'procurement-result')).toBe(false);
  expect(x.calls).toEqual([]);
  expect(x.reload).toHaveBeenCalledTimes(mode === 'unavailable' ? 0 : 1);
  x.root.events.reloadPlayers = x.reload;
  expect((await x.fill()).status).toBe('filled');
});

it.each(['small', 'storage', 'dirty', 'startup', 'failed-validation'])('checks the full Club before filtering (%s)', async mode => {
  const x = partialPuzzleClub();
  x.restore();
  if (mode === 'storage') {
    moveFixtureCardToStorage(x);
    Object.assign(x.base.clubCache, { expected: 10, verified: 10 });
  } else if (mode === 'dirty') {
    x.state.clubTotal = 11;
    Object.assign(x.base.clubCache, { expected: 12, verified: 12, localDirty: true });
  } else if (mode === 'startup') {
    x.repo._collection = {};
    x.base.reloadPlayersPromise = new Promise(resolve => setTimeout(() => {
      x.base.reloadPlayersPromise = null;
      resolve(x.restore());
    }, 500));
  } else if (mode === 'failed-validation') {
    x.base.state = false;
    x.base.clubCache.status = 'validation-failed';
  }
  expect(await x.fill()).toMatchObject({ status: 'filled', submitted: false });
  expect(x.reload).toHaveBeenCalledTimes(mode === 'failed-validation' ? 1 : 0);
  expect(x.calls.filter(c => c.url?.endsWith('/club/stats/club'))).toHaveLength(mode === 'dirty' ? 1 : 0);
});

it('cancels while FSU is still loading, without resuming the solve on its late result', async () => {
  const x = partialPuzzleClub();
  let current = true, finish;
  x.reload.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const promise = x.session.solveAndFillPuzzle({ setId: x.set.id, challengeId: x.challenge.id }, { isCurrent: () => current });
  await vi.advanceTimersByTimeAsync(25);
  expect(x.reload).toHaveBeenCalledTimes(1);
  current = false;
  const check = Promise.race([promise, new Promise(resolve => setTimeout(() => resolve('still waiting'), 1000))]);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await check).toMatchObject({ reason: 'FC27_PUZZLE_FILL_TARGET_CHANGED' });
  finish(x.restore());
  await vi.runAllTimersAsync();
  expect(x.calls).toEqual([]);
});

it.each(['cancel', 'account', 'filled', 'rules'])('abandons the original solve when the target changes during a reload (%s)', async mode => {
  const x = partialPuzzleClub();
  let current = true;
  x.reload.mockImplementationOnce(async () => {
    if (mode === 'cancel') current = false;
    if (mode === 'account') x.root.services.User.currentUserId = 0;
    if (mode === 'filled') x.challenge.squad._players[0]._item = x.root.factories.Item.createItem(x.state.players[0]);
    if (mode === 'rules') x.challenge.eligibilityRequirements[0].kvPairs._collection[3] = [3];
    return x.restore();
  });
  const promise = x.session.solveAndFillPuzzle({ setId: x.set.id, challengeId: x.challenge.id }, { isCurrent: () => current });
  await vi.runAllTimersAsync();
  expect(await promise).toMatchObject({ status: 'blocked' });
  expect(x.reload).toHaveBeenCalledTimes(1);
  expect(x.calls).toEqual([]);
  expect(x.events.some(e => e.event === 'procurement-result')).toBe(false);
});

it('carries mixed Club/Storage through the production native session, exact reads, save, page and Journal', async () => {
  const x = fixture(); moveFixtureCardToStorage(x);
  expect(await x.fill()).toMatchObject({ status: 'filled', saved: true, submitted: false });
  expect(x.calls.filter(call => call.kind === 'storage')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  const record = [...x.data.values()].find(value => value?.kind === 'puzzle-fill');
  expect(record).toMatchObject({ phase: 'saved', submitted: false });
  expect(record.itemRefs).toContainEqual(expect.objectContaining({ id: 1, definitionId: 101, pile: 'storage' }));
  expect(x.challenge.squad._players.find(slot => slot._item.id === 1)?._item.utasPile).toBe(8);
  expect(x.calls.some(call => call.url?.includes('skipUserSquadValidation'))).toBe(false);
});

function setRatingTotwChallenge(x, rarity) {
  x.controller._challengeId = x.challenge.id = 266;
  x.set.id = x.challenge.setId = 163;
  Object.assign(x.root.SBCEligibilityKey, { PLAYER_RARITY: 18, TEAM_RATING: 19 });
  x.challenge.eligibilityRequirements = [
    { count: 1, scope: 0, kvPairs: { _collection: { 18: [3] } } },
    { count: -1, scope: 0, kvPairs: { _collection: { 19: [81] } } },
  ];
  x.root.services.SBC.repository.sets._collection = { 163: { ...x.set, challenges: [x.challenge] } };
  x.state.playerFacts._rating = 81;
  x.state.playerFactsById = { 1: { _rareflag: rarity } };
  for (const card of x.state.players) x.root.repositories.Item.club.items._collection[card.id] = x.root.factories.Item.createItem(card);
}

it.each([true, false])('163/266 supports an explicit rating-81 plus a single owned TOTW (available=%s), with no market or submit', async available => {
  const publicPrices = { load: vi.fn() }, x = fixture({ gold: true, publicPrices });
  setRatingTotwChallenge(x, available ? 3 : 5);
  await x.session.setPuzzlePolicy({ objective: 'additional-coins' });
  if (available) moveFixtureCardToStorage(x);
  const result = await x.fill();
  if (available) {
    expect(result, JSON.stringify({ result, calls: x.calls })).toMatchObject({ status: 'filled', saved: true, submitted: false, selectedCount: 11 });
    expect(x.calls.filter(call => call.kind === 'storage')).toHaveLength(1);
    expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
    expect(x.challenge.squad._players.filter(slot => slot._item._rareflag > 1).map(slot => slot._item._rareflag)).toEqual([3]);
    expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED' });
    expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  } else {
    expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_BUY_INSUFFICIENT_COINS' });
    expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(0);
  }
  expect(publicPrices.load).not.toHaveBeenCalled();
  expect(x.calls.some(call => /skipUserSquadValidation|transfermarket|\/defid/.test(call.url ?? ''))).toBe(false);
});

it.each(['integer', 'float', 'equal-value', 'missing-baseline', 'expired', 'cash'])('163/266 values an already-valid owned TOTW lineup (%s)', async mode => {
  const ratings = [82, 85, 84, 84, 84, 84, 83, 82, 82, 82, 81, 79, 79, 80, 80, 80, 80, 80, 80];
  const costs = [13750, 2800, 850, 950, 950, 900, 700, 700, 700, 700, 650, 200, 200, 500, 500, 650, 650, 650, 650];
  const publicPrices = { load: vi.fn(async ids => {
    const now = Date.now();
    const result = { policy: { source: 'futgg' }, references: Object.fromEntries(ids.map(definitionId => [definitionId, {
      definitionId, season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, {
        schema: 2, source, definitionId, season: '27', platform: 'pc', price: mode === 'missing-baseline' && source === 'futgg'
          && definitionId === 102 ? null : mode === 'equal-value' && definitionId !== 101 ? 650 : costs[definitionId - 101], fetchedAt: now,
        sourceUpdatedAt: null, expiresAt: now + 300000, error: null }])) }])) };
    if (mode === 'expired') vi.setSystemTime(now + 300001);
    return result;
  }) };
  const x = fixture({ gold: true, publicPrices });
  setRatingTotwChallenge(x, 3);
  x.state.players = ratings.map((rating, i) => {
    const id = i + 1;
    x.state.playerFactsById[id] = { _rating: rating, _rareflag: id === 1 ? 3 : 0 };
    return { id, resourceId: id + 100 };
  });
  x.state.filterClubQueries = true;
  for (const player of x.state.players) x.root.repositories.Item.club.items._collection[player.id] = x.root.factories.Item.createItem(player);
  // Cheap cards 112/113 must not be quoted or selected despite being attractive.
  x.root.info.lock = [12];
  x.root.repositories.Squad.squads._collection[902]._collection[7]._players[0]._item = { id: 13 };
  if (mode === 'float') x.root.services.Configuration.checkFeatureEnabled = key => key === 'rating';
  x.root.info.set.goldenrange = 85;
  await x.session.setPuzzlePolicy({ maxRating: 85, ...(mode === 'cash' ? { objective: 'additional-coins' } : {}) });
  const result = await x.fill();
  expect(result).toMatchObject({ status: 'filled', saved: true, submitted: false });
  const saved = x.state.saved.filter(row => row.itemData?.id > 0).map(row => row.itemData.id);
  expect(saved).toHaveLength(11);
  expect(saved.filter(id => id === 1)).toHaveLength(1);
  expect(saved).not.toContain(12);
  expect(saved).not.toContain(13);
  if (['integer', 'float', 'equal-value'].includes(mode)) {
    expect(publicPrices.load).toHaveBeenCalledTimes(1);
    expect(result.materialValue).toBe(mode === 'equal-value' ? 20250 : 20100);
    expect(saved).not.toContain(2);
    expect(evaluateFc27PuzzleRating({ squad: saved.map(id => ({rating: ratings[id - 1]})),
      rating: { floatCalculationEnabled: mode === 'float' } }).teamRating).toBe(81);
  } else {
    expect(Number.isSafeInteger(result.materialValue)).toBe(false);
    expect(saved, JSON.stringify(saved)).toContain(2);
    expect(saved.reduce((sum, id) => sum + costs[id - 1], 0)).toBe(23650);
    expect(publicPrices.load).toHaveBeenCalledTimes(mode === 'cash' ? 0 : 1);
  }
  if (mode !== 'cash') for (const id of [112, 113]) expect(publicPrices.load.mock.calls[0][0]).not.toContain(id);
  // On a second click the saved squad guard still wins.
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED' });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => /skipUserSquadValidation|transfermarket|\/defid/.test(call.url ?? ''))).toBe(false);
});

it.each(['missing', 'version', 'pile', 'http'])('blocks native mixed-pile fill before saving on fresh Storage %s', async kind => {
  const x = fixture(); const storage = moveFixtureCardToStorage(x);
  if (kind === 'missing') storage.payload = [];
  if (kind === 'version') storage.payload[0].resourceId = 999;
  if (kind === 'pile') {
    storage.payload[0].pile = 7;
    x.state.playerFactsById[1].utasPile = 7;
  }
  if (kind === 'http') storage.status = 401;
  const result = await x.fill();
  expect(result.status).toBe('blocked');
  expect(x.calls.filter(call => call.kind === 'storage')).toHaveLength(1);
  expect(x.calls.some(call => call.method === 'PUT')).toBe(false);
});

it('recovers an empty-server mixed-pile save only after fresh Storage identity confirmation', async () => {
  const x = fixture(); const storage = moveFixtureCardToStorage(x);
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'PUT') x.challenge.squad._players[0]._item = { id: 999, definitionId: 1999, concept: false };
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'recovery-required', submitted: false });
  x.state.saved = Array.from({ length: 23 }, (_, index) => ({ index, itemData: { id: 0, dream: false } }));
  x.challenge.squad._players.forEach(slot => { slot._item = { id: 0 }; });
  const next = x.restart();
  storage.payload = [];
  let pending = next.inspectRecovery(); await vi.runAllTimersAsync();
  expect((await pending).status).toBe('blocked');
  storage.payload = [{ id: 1, resourceId: 101, pile: 8 }];
  pending = next.inspectRecovery(); await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ status: 'recoverable', outcome: 'empty' });
  pending = next.resolveRecovery(true); await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ status: 'resolved', saved: false, submitted: false });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('uses the material-value default through the native owned save and public-price refinement', async () => {
  const store=new Map();
  const diagnosticLog=createFcatDiagnosticLog({gmGetValue:(key,fallback)=>store.get(key)??fallback,
    gmSetValue:(key,value)=>store.set(key,value),version:'27.0.84'});
  const publicPrices = { load: vi.fn(async ids => ({ policy: { source: 'futgg' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId, season: '27', platform: 'pc',
      quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source,
        definitionId, season: '27', platform: 'pc', price: 200, fetchedAt: Date.now(),
        sourceUpdatedAt: null, expiresAt: Date.now() + 300000, error: null }])) }])) })) };
  const x = fixture({ publicPrices,diagnosticLog });
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ objective: 'material-value' });
  const result=await x.fill();
  expect(result).toMatchObject({ status: 'filled', saved: true, submitted: false,
    materialValue: 2200, inventoryValue: 2200 });
  expect(result.procurementSummary).toBeDefined();
  const payload=await diagnosticLog.exportPayload();
  expect(payload.entries).toEqual(expect.arrayContaining([expect.objectContaining({area:'puzzle',event:'procurement-result',
    status:result.procurementSummary.status,reason:result.procurementSummary.reason,requestedObjective:'material-value'})]));
  expect(publicPrices.load.mock.calls.length).toBeGreaterThanOrEqual(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => call.kind === 'bid')).toBe(false);
});

it('does not display an expired owned baseline value after a failed market comparison', async () => {
  let loads = 0;
  const publicPrices = { load: vi.fn(async ids => {
    loads++;
    const snapshot = { policy: { source: 'futgg' }, references: Object.fromEntries(ids.map(definitionId => [definitionId, {
      definitionId, season: '27', platform: 'pc', quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, {
        schema: 2, source, definitionId, season: '27', platform: 'pc', price: 200,
        fetchedAt: Date.now(), sourceUpdatedAt: null, expiresAt: Date.now() + 1, error: null }])) }])) };
    vi.setSystemTime(Date.now() + 2);
    return snapshot;
  }) };
  const x = fixture({ publicPrices });
  await x.session.setPuzzlePolicy({ objective: 'material-value' });
  const result = await x.fill();
  expect(loads).toBe(1);
  expect(result).toMatchObject({ status: 'filled', saved: true });
  expect(result.materialValue).toBeUndefined();
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('saves the cheaper exact owned squad after optional refinement expires and final quotes renew', async () => {
  const publicPrices = { load: vi.fn(async ids => ({ policy: { source: 'futgg' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId, season: '27', platform: 'pc',
      quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source,
        definitionId, season: '27', platform: 'pc', price: definitionId === 9123 ? 200 : 1000,
        fetchedAt: Date.now(), sourceUpdatedAt: null, expiresAt: Date.now() + 300000, error: null }])) }])) })) };
  const x = fixture({ publicPrices });
  const extra = { ...x.state.players[0], id: 9023, resourceId: 9123 };
  x.state.players.push(extra);
  x.root.repositories.Item.club.items._collection[extra.id] = x.root.factories.Item.createItem(extra);
  await x.session.setPuzzlePolicy({ objective: 'material-value' });
  const scope = traditionalJournalScope(readFc27Context(x.root));
  for (const filters of [{ nation: 27, league: 10 }, { nation: 27 }, { league: 10 }]) {
    const query = { start: 0, count: 20, level: 'bronze', ...filters };
    x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
      schema: 1, kind: 'catalog', query, at: Date.now(), state: 'observed', result: {
        status: 'observed', source: 'ea-defid', season: '27', query, observedAt: Date.now(), entries: [],
      },
    });
  }
  const original = procurement.suggestFc27PuzzleJointPurchasesCooperatively;
  const search = vi.spyOn(procurement, 'suggestFc27PuzzleJointPurchasesCooperatively').mockImplementation((input, entries, options) => {
    vi.setSystemTime(Date.now() + 300001);
    options.assertCurrent();
    return original(input, entries, options);
  });
  try {
    const result = await x.fill();
    expect(result, JSON.stringify({ result, loads: publicPrices.load.mock.calls.map(([ids]) => ids), calls: x.calls })).toMatchObject({ status: 'filled', saved: true, submitted: false, materialValue: 10200 });
    expect(x.state.saved.some(slot => slot.itemData?.id === extra.id)).toBe(true);
    expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
    expect(x.calls.some(call => call.kind === 'bid')).toBe(false);
    expect(publicPrices.load.mock.calls.some(([ids]) => ids.length === 12 && ids.includes(9123))).toBe(true);
  } finally { search.mockRestore(); }
});

it('keeps market failure evidence when a priced owned baseline is saved instead', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value), version: '27.0.78' });
  const publicPrices = { load: vi.fn(async ids => ({ policy: { source: 'futgg' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId, season: '27', platform: 'pc',
      quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source,
        definitionId, season: '27', platform: 'pc', price: 200, fetchedAt: Date.now(),
        sourceUpdatedAt: null, expiresAt: Date.now() + 300000, error: null }])) }])) })) };
  const x = fixture({ diagnosticLog, publicPrices });
  await x.session.setPuzzlePolicy({ objective: 'material-value' });
  const target = { setId: x.set.id, challengeId: x.challenge.id };
  const snapshot = readFc27PuzzlePageSnapshot(x.root, target);
  await inspectFc27PuzzlePlan(x.root, { ...target, layout: snapshot.layout,
    catalog: { status: 'observed', challenges: [snapshot.challenge] } }, input => {
    const scope = traditionalJournalScope(input.context);
    for (const query of planFc27PuzzleShortageQueries(input).queries) {
      x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
        schema: 1, kind: 'catalog', query, at: Date.now(), state: 'blocked', reason: 'FC27_MARKET_HTTP_429',
      });
    }
    return { status: 'blocked', reason: 'TEST_SETUP', selected: [] };
  });
  expect(await x.fill()).toMatchObject({ status: 'filled', saved: true, submitted: false,
    materialValue: 2200, valueReason: 'FC27_PUZZLE_VALUE_BASELINE_RETAINED' });
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toContainEqual(expect.objectContaining({ area: 'puzzle', event: 'procurement-result',
    setId: 4, challengeId: 16, localReason: 'FC27_MARKET_HTTP_429', httpStatus: 429,
    source: 'cache', requests: 0 }));
  expect(JSON.stringify(payload)).not.toMatch(/accountScope|definitionId|selectedOwned|unreviewedRequest|must not run/);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => ['buy', 'bid'].includes(call.kind))).toBe(false);
});

it('exports native Puzzle search and pre-request market failures without raw inventory or account data', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value), version: '27.0.4' });
  const x = fixture({ diagnosticLog });
  const removed = x.state.players.pop(); delete x.root.repositories.Item.club.items._collection[removed.id];
  x.root.info.lock = [x.state.players[0].id];
  x.root.UTHttpRequest = function unreviewedRequest() { throw new Error('must not run'); };
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_MARKET_METHOD_0_CHANGED',
    purchaseSuggestion: { reason: 'FC27_MARKET_METHOD_0_CHANGED', requests: 0 } });
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ area: 'puzzle', event: 'solve-result', setId: 4, challengeId: 16,
      reason: 'FC27_MARKET_METHOD_0_CHANGED', safeCandidates: 9, inventoryCount: 10, filteredInventoryCount: 1 }),
    expect.objectContaining({ area: 'puzzle', event: 'inventory-filter', source: 'locked-or-unknown', count: 1 }),
    expect.objectContaining({ area: 'puzzle', event: 'procurement-result', reason: 'FC27_MARKET_METHOD_0_CHANGED',
      source: 'transport', requests: 0, catalogAttempts: 0, quoteAttempts: 0 }),
  ]));
  expect(JSON.stringify(payload)).not.toMatch(/accountScope|definitionId|selected|unreviewedRequest|must not run/);
  expect(x.calls).toHaveLength(0);
});

it('reports aggregate cross-Challenge reservations without exposing reserved item identities', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value), version: '27.0.75' });
  const x = fixture({ diagnosticLog });
  const scope = traditionalJournalScope(readFc27Context(x.root));
  const reservationKey = `fcat-fc27-puzzle-reservations:${scope}`;
  const refs = Object.values(x.root.repositories.Item.club.items._collection)
    .map(item => ({ id: item.id, definitionId: item.definitionId }));
  x.data.set(reservationKey, { schema: 1, targets: [{ setId: 999, challengeId: 1000, itemRefs: refs }] });
  x.root.UTHttpRequest = function unreviewedRequest() { throw new Error('must not run'); };
  const result = await x.fill();
  expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_MARKET_METHOD_0_CHANGED',
    plan: { safeCandidates: 0, reservations: { excludedCachedItems: 11, activeTargets: 1, references: 11 } } });
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toEqual(expect.arrayContaining([expect.objectContaining({ area: 'puzzle', event: 'solve-result',
    reservationExcludedCount: 11, reservationTargetCount: 1, reservationReferenceCount: 11 })]));
  expect(JSON.stringify(payload)).not.toMatch(/definitionId|itemRefs|accountScope/);
  expect(x.calls).toHaveLength(0);
});

it.each(['507 references', 'reserved tail', 'invalid tail'])('handles accumulated Puzzle reservations: %s', async scenario => {
  const x = fixture();
  const scope = traditionalJournalScope(readFc27Context(x.root));
  const key = `fcat-fc27-puzzle-reservations:${scope}`;
  const targets = Array.from({ length: 69 }, (_, index) => ({
    setId: 999, challengeId: 1000 + index,
    itemRefs: Array.from({ length: index < 24 ? 8 : 7 }, (_, slot) => {
      const id = 10000 + index * 11 + slot;
      return { id, definitionId: id };
    }),
  }));
  if (scenario !== '507 references') {
    for (let i = 0; i < 31; i++) targets.push({ setId: 888, challengeId: 2000 + i, itemRefs: [] });
    const owned = Object.values(x.root.repositories.Item.club.items._collection);
    const itemRefs = owned.map(({ id, definitionId }) => ({ id, definitionId }));
    if (scenario === 'invalid tail') itemRefs.at(-1).id = 0;
    targets.push({ setId: 777, challengeId: 3000, itemRefs });
    x.root.UTHttpRequest = function unreviewedRequest() { throw new Error('must not run'); };
  }
  x.data.set(key, { schema: 1, targets: structuredClone(targets) });
  const result = await x.fill();
  if (scenario === '507 references') {
    expect(result).toMatchObject({ status: 'filled', saved: true, submitted: false });
    expect(x.data.get(key).targets.slice(0, targets.length)).toEqual(targets);
  } else {
    if (scenario === 'reserved tail') expect(result.plan).toMatchObject({
      safeCandidates: 0, reservations: { excludedCachedItems: 11, references: 518 },
    });
    else expect(result.reason).toBe('FC27_PUZZLE_RESERVATION_UNVERIFIED');
    expect(x.calls).toHaveLength(0);
    expect(x.data.get(key).targets).toEqual(targets);
  }
});

it.each(['throw', 'reject'])('keeps native fill behavior when optional diagnostics %s', async mode => {
  const diagnosticLog = { record: () => {
    if (mode === 'throw') throw new Error('log unavailable');
    return Promise.reject(new Error('log unavailable'));
  } };
  const x = fixture({ diagnosticLog });
  expect(await x.fill()).toMatchObject({ status: 'filled', saved: true, submitted: false });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('exports the exact failed traditional fill method without source or account data', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value) });
  const x = fixture({ diagnosticLog });
  x.root.events.markClubCacheDirty = function unreviewedDirty() { throw Error('must not run'); };
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED',
    methodPath: 'events.markClubCacheDirty', observedHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  expect(x.calls).toHaveLength(0);
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toContainEqual(expect.objectContaining({ area: 'puzzle', event: 'solve-result',
    methodPath: 'events.markClubCacheDirty', expectedHash: expect.stringMatching(/^[a-f0-9]{64}$/) }));
  expect(JSON.stringify(payload)).not.toMatch(/unreviewedDirty|must not run|accountScope|sourceCode/);
});

async function missingFixture(missing = 1, options = {}) {
  const x = fixture(options);
  for (let i = 0; i < missing; i++) {
    const removed = x.state.players.pop(); delete x.root.repositories.Item.club.items._collection[removed.id];
  }
  const snapshot = readFc27PuzzlePageSnapshot(x.root, { setId: 4, challengeId: 16 });
  let input;
  await inspectFc27PuzzlePlan(x.root, { setId: 4, challengeId: 16, layout: snapshot.layout,
    catalog: { status: 'observed', challenges: [snapshot.challenge] } }, inputs => {
    input = inputs; return { status: 'blocked', reason: 'SAFE_MATERIAL_SHORTAGE' };
  });
  const scope = traditionalJournalScope(input.context);
  const card = { definitionId: 901, rating: 60, rarity: 0, nationId: 27, leagueId: 10, teamId: 1,
    positions: [5], groups: [], special: false, evolution: false, cosmetic: false };
  for (const query of planFc27PuzzleShortageQueries(input).queries) {
    x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
      schema: 1, kind: 'catalog', query, at: Date.now(), state: 'observed',
      result: { status: 'observed', season: '27', source: 'ea-defid', query, observedAt: Date.now(),
        entries: Array.from({ length: missing }, (_, i) => ({ ...card, definitionId: 901 + i })) },
    });
  }
  for (let i = 0; i < missing; i++) {
  const query = { definitionId: 901 + i, start: 0, count: 20, maxBuy: null };
  x.data.set(`fcat-fc27-puzzle-market:${scope}:quote:${JSON.stringify(query)}`, {
    schema: 1, kind: 'quote', query, at: Date.now(), state: 'observed', result: {
      status: 'observed', season: '27', platform: input.context.platform, source: 'ea-visible-buy-now',
      definitionId: 901 + i, observedAt: Date.now(), eligible: 1, price: 500,
    },
  });
  }
  return x;
}

// 254/348: simulate only the missing initial solution. Use the real repair,
// joint replacement, pricing, exact-item checks and save on synthetic cards.
async function jointOwnedFixture({ objective = 'material-value', storage = false, bricks = [], fullPrices = false } = {}) {
  const events = [];
  const publicPrices = { load: vi.fn(async ids => ({ policy: { source: 'futbin' },
    references: Object.fromEntries(ids.map(definitionId => [definitionId, { definitionId, season: '27', platform: 'pc',
      quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source, definitionId,
        season: '27', platform: 'pc', price: definitionId === 901 ? 750 : !fullPrices && definitionId === 102 ? null : 200,
        fetchedAt: Date.now(), sourceUpdatedAt: null, expiresAt: Date.now() + 300000, error: null }])) }])) })) };
  const x = fixture({ bricks, publicPrices, diagnosticLog: { record: event => events.push(event) } });
  if (storage) moveFixtureCardToStorage(x);
  await x.session.setPuzzlePolicy({ objective });
  const target = { setId: x.set.id, challengeId: x.challenge.id };
  const snapshot = readFc27PuzzlePageSnapshot(x.root, target);
  await inspectFc27PuzzlePlan(x.root, { ...target, layout: snapshot.layout,
    catalog: { status: 'observed', challenges: [snapshot.challenge] } }, input => {
    const scope = traditionalJournalScope(input.context);
    const seed = findFc27PuzzleRepairSeed(input);
    const route = seed.status === 'ready' ? planFc27PuzzleRepairQueries(input, seed) : planFc27PuzzleShortageQueries(input);
    for (const query of route.queries) {
      x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
        schema: 1, kind: 'catalog', query, at: Date.now(), state: 'observed',
        result: { status: 'observed', season: '27', source: 'ea-defid', query, observedAt: Date.now(),
          entries: [{ definitionId: 901, rating: 60, rarity: 0, nationId: 27, leagueId: 10, teamId: 1,
            positions: [5], groups: [], special: false, evolution: false, cosmetic: false }] },
      });
    }
    return { status: 'blocked', reason: 'TEST_SETUP' };
  });
  const attempt = async () => {
    const initial = vi.spyOn(puzzlePreview, 'previewFc27PuzzleSquadCooperatively').mockResolvedValueOnce({
      status: 'blocked', reason: 'FC27_PUZZLE_SEARCH_LIMIT', selected: [], nodes: 50000 });
    try { return await x.fill(); } finally { initial.mockRestore(); }
  };
  return { ...x, events, attempt };
}

it.each(['material-value', 'additional-coins'])('254/348: saves the final joint 11-owned winner once (%s)', async objective => {
  const storage = objective === 'additional-coins';
  const x = await jointOwnedFixture({ objective, storage });
  const result = await x.attempt();
  expect(result.procurementSummary).toMatchObject({ status: 'suggested', ownedCount: 11, purchaseCount: 0,
    estimatedCost: 0, diagnostics: { route: 'joint', initialEstimatedCost: 750, incumbentProvided: false,
      requestedObjective: objective, objective: 'additional-coins' } });
  expect(result).toMatchObject({ status: 'filled', reason: 'FC27_PUZZLE_SAVED_VERIFIED',
    saved: true, submitted: false, selectedCount: 11 });
  if (objective === 'material-value') {
    expect(result.valueReason).toBe('FC27_PUZZLE_VALUE_INCOMPLETE');
    expect(result.materialValue).toBeNull();
  }
  expect(x.events).toContainEqual(expect.objectContaining({ event: 'solve-result', status: 'filled', selectedBronzeCount: 11 }));
  const record = [...x.data.values()].find(value => value?.kind === 'puzzle-fill');
  expect(record).toMatchObject({ phase: 'saved', submitted: false });
  expect(record.itemRefs).toHaveLength(11);
  expect(x.calls.filter(call => call.kind === 'storage')).toHaveLength(storage ? 1 : 0);
  for (const ref of record.itemRefs) {
    expect(x.challenge.squad._players[ref.slot]._item).toMatchObject({ id: ref.id, definitionId: ref.definitionId });
  }
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED' });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => ['buy', 'bid', 'move'].includes(call.kind))).toBe(false);
  expect([...x.data.keys()].some(key => key.startsWith('fcat-fc27-concept-draft:'))).toBe(false);
});

it('254/348: keeps a complete owned valuation and uses only the playable slots on a joint-only solution', async () => {
  const x = await jointOwnedFixture({ fullPrices: true, bricks: [2, 5] });
  const result = await x.attempt();
  expect(result).toMatchObject({ status: 'filled', selectedCount: 9, materialValue: 1800, inventoryValue: 1800,
    procurementSummary: { purchaseCount: 0, estimatedCost: 0, diagnostics: { objective: 'material-value' } } });
  const saved = x.calls.find(call => call.method === 'PUT').body.players;
  expect(saved.filter(slot => slot.itemData.id > 0)).toHaveLength(9);
  for (const slot of [2, 5]) expect(saved[slot].itemData.id).toBe(0);
});

it('254/348: recovers the joint winner after page sync fails without a second write', async () => {
  const x = await jointOwnedFixture();
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'PUT') x.challenge.squad.update = () => {};
    return push(call);
  });
  expect(await x.attempt()).toMatchObject({ status: 'recovery-required', reason: 'FC27_PUZZLE_PAGE_SYNC_UNCONFIRMED' });
  delete x.challenge.squad.update;
  expect(await x.fill()).toMatchObject({ status: 'filled', restored: true, submitted: false });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('254/348: rechecks the final owned cards before save, then permits a fresh click after inventory recovery', async () => {
  const x = await jointOwnedFixture();
  const removed = x.state.players.pop();
  expect(await x.attempt()).toMatchObject({ status: 'blocked', reason: 'FC27_EXACT_ITEMS_CHANGED' });
  expect(x.calls.some(call => call.method === 'PUT' || ['buy', 'bid', 'move'].includes(call.kind))).toBe(false);
  expect([...x.data.values()].some(value => value?.phase === 'save-pending')).toBe(false);
  x.state.players.push(removed);
  expect(await x.attempt()).toMatchObject({ status: 'filled', saved: true, submitted: false });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('continues from filtered internal routes into cached procurement on repeated native clicks without writes', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value), version: '27.0.51' });
  const x = fixture({ diagnosticLog });
  x.challenge.eligibilityRequirements[1].kvPairs._collection[35] = [33];
  x.challenge.eligibilityRequirements[1].scope = 2;
  x.state.players = Array.from({ length: 70 }, (_, i) => ({ id: i + 1, resourceId: i + 101 }));
  x.state.playerFactsById = Object.fromEntries(x.state.players.map((player, i) => [player.id, {
    _rating: i < 40 ? 70 : 60, nationId: i < 40 ? 1 : 2, leagueId: i < 40 ? 1 : 2,
    basePossiblePositions: [9],
  }]));
  x.root.repositories.Item.club.items._collection = Object.fromEntries(x.state.players.map(player =>
    [player.id, x.root.factories.Item.createItem(player)]));
  const target = { setId: x.set.id, challengeId: x.challenge.id };
  const snapshot = readFc27PuzzlePageSnapshot(x.root, target);
  await inspectFc27PuzzlePlan(x.root, { ...target, layout: snapshot.layout,
    catalog: { status: 'observed', challenges: [snapshot.challenge] } }, input => {
    const scope = traditionalJournalScope(input.context);
    for (const query of planFc27PuzzleShortageQueries(input).queries) {
      x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
        schema: 1, kind: 'catalog', query, at: Date.now(), state: 'observed', result: {
          status: 'observed', season: '27', source: 'ea-defid', query, observedAt: Date.now(), entries: [],
        },
      });
    }
    return { status: 'blocked', reason: 'SAFE_MATERIAL_SHORTAGE', selected: [] };
  });
  for (let click = 0; click < 2; click++) {
    const result = await x.fill();
    expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_NO_PLAN_FOUND',
      purchaseSuggestion: { reason: 'FC27_PURCHASE_REPAIR_NO_PLAN', requests: 0,
        diagnostics: { usableCandidates: 0, nodes: 0, truncated: false } } });
    expect(result.purchaseSuggestion.cacheHits).toBeGreaterThan(0);
  }
  expect(x.calls).toEqual([]);
  expect(x.state.saved).toBeNull();
  expect([...x.data.values()].some(value => value?.phase === 'save-pending')).toBe(false);
  const payload = await diagnosticLog.exportPayload();
  const lastSolve = payload.entries.filter(entry => entry.area === 'puzzle' && entry.event === 'solve-result').at(-1);
  expect(lastSolve).toMatchObject({ reason: 'FC27_PUZZLE_NO_PLAN_FOUND',
    evaluations: expect.any(Number),
    combinationNodes: expect.any(Number), placementNodes: expect.any(Number),
    evaluationNodes: expect.any(Number), boundNodes: expect.any(Number), strategyAttempts: expect.any(Number) });
  expect(lastSolve.combinationNodes + lastSolve.placementNodes + lastSolve.evaluationNodes + lastSolve.boundNodes)
    .toBe(lastSolve.evaluations);
  expect(lastSolve.evaluations).toBeLessThan(50000);
}, 30000);

async function buyingFixture(count = 1, options = {}) {
  const x = await missingFixture(count, options);
  expect((await x.fill()).status).toBe('concept-filled');
  return addBuyingRuntime(x, count);
}

function addBuyingRuntime(x, count = 1, { buyNow = 200, balance = 10000, rarity = 0 } = {}) {
  const { root, state } = x; state.filterClubQueries = true;
  Object.assign(root.ItemPile, { PURCHASED: 6 }); root.GameCurrency = { COINS: 'COINS' }; root.MAX_NEW_ITEMS = 100;
  root.SearchType = { PLAYER: 'player' }; root.SearchCategory = { ANY: 'any' }; root.UTSearchCriteriaDTO = class {};
  root.UTBucketedItemSearchViewModel = class {
    defaultSearchCriteria = {};
    updateSearchCriteria(criteria) { this.searchCriteria = { ...criteria }; }
  };
  root.ItemSearchFeature = { MARKET: 1 };
  root.UTCurrencyInputControl = { getIncrementAboveVal: n => n + 50, getIncrementBelowVal: n => n - 50 };
  root.PINEventType = { PAGE_VIEW: 'view' }; root.PIN_PAGEVIEW_EVT_TYPE = 'page';
  root.services.PIN = { sendData: (_type, data) => x.calls.push({ kind: 'pin', page: data.pgid }) };
  root.UtasErrorCode = { PERMISSION_DENIED: 461 };
  const user = { getCurrency: () => ({ amount: state.coinBalance ?? balance }) }; root.services.User.getUser = () => user;
  const observable = reply => ({ observe(owner, cb) { cb(this, reply); }, unobserve() {} });
  const purchases = Array.from({ length: count }, (_, i) => Object.assign(root.factories.Item.createItem({ id: 801 + i, resourceId: 901 + i }),
    { _rareflag: typeof rarity === 'function' ? rarity(i) : rarity, tradable: true, isPlayer: () => true, isDuplicate: () => false, pile: 6,
      getAuctionData: () => ({ tradeId: String(9901 + i), tradeState: 'active', buyNowPrice: state.offerPrices?.[801 + i] ?? buyNow, getSecondsRemaining: () => 60, canBuy: () => true }) }));
  const purchased = purchases[0];
  class ItemService {
    bid(item, price) { x.calls.push({ kind: 'buy', id: item.id, price }); return observable(state.bidReplies?.[item.id]
      ?? { success: true, status: 200, data: { itemIds: [item.id] } }); }
    move(item, pile) {
      x.calls.push({ kind: 'move', id: item.id, pile });
      if (state.moveReplies?.[item.id]) return observable(state.moveReplies[item.id]);
      item.pile = pile;
      state.players.push({ id: item.id, resourceId: item.definitionId });
      state.playerFactsById = { ...state.playerFactsById, [item.id]: { tradable: true,
        _rating: item._rating, _rareflag: state.deliveredRarity ?? item._rareflag } };
      const index = x.challenge.squad._players.findIndex(slot => slot._item.concept && slot._item.definitionId === item.definitionId);
      if (index >= 0 && !state.deferConceptReplacement) {
        x.challenge.squad._players[index]._item = item;
        if (state.saved[index]) state.saved[index].itemData = { id: item.id, dream: false };
      }
      return observable({ success: true, status: 200, data: { itemIds: [item.id] } });
    }
    searchTransferMarket(criteria) { x.calls.push({ kind: 'search', criteria }); return observable({ success: true, status: 200,
      data: { items: purchases.filter(item => criteria.defId.includes(item.definitionId)
        && (!criteria.maxBuy || item.getAuctionData().buyNowPrice <= criteria.maxBuy)) } }); }
    clearTransferMarketCache() {}
    requestUnassignedItems() { return observable({ success: true, status: 200,
      response: { items: state.unassignedPurchaseIds ? purchases.filter(item => state.unassignedPurchaseIds.includes(item.id)) : [purchased] } }); }
  }
  root.services.Item = new ItemService();
  root.repositories.Item.numItemsInCache = () => 0; root.repositories.Item.setDirty = () => {};
  const digest = root.crypto.subtle.digest;
  root.crypto.subtle.digest = async (algorithm, bytes) => {
    const source = new TextDecoder().decode(bytes).replace(/\r\n/g, '\n');
    const method = FC27_BUY_SERVICE_METHODS.find(([name]) => String(ItemService.prototype[name]).replace(/\r\n/g, '\n') === source);
    return method ? Uint8Array.from(Buffer.from(state.buyMethodHashes?.[method[0]] ?? method[1], 'hex')).buffer : digest(algorithm, bytes);
  };
  const buy = async budget => {
    const target = { setId: x.set.id, challengeId: x.challenge.id };
    const summary = await x.session.inspectPuzzlePurchases(target);
    const promise = x.session.buyPuzzlePlayers(target, { approved: true, budget, expectedOperationId: summary.operationId }, { isCurrent: () => true });
    await vi.runAllTimersAsync(); return promise;
  };
  return { ...x, buy, purchased, purchases };
}

async function totwBuyingFixture({ quote = 10000, listing = 9800, quoteCeiling = 10300, balance = 15000, auctionRarity = 3,
  heldTotw = false, heldNormalRating = 81, mixed = false } = {}) {
  const priceRef = (definitionId, price) => ({ definitionId, season: '27', platform: 'pc',
    quotes: Object.fromEntries(['futgg', 'futbin'].map(source => [source, { schema: 2, source, definitionId, season: '27',
      platform: 'pc', price, fetchedAt: Date.now(), sourceUpdatedAt: null, expiresAt: Date.now() + 300000, error: null }])) });
  const publicPrices = {
    load: vi.fn(async ids => ({ policy: { source: 'futgg' },
      references: Object.fromEntries(ids.map(id => [id, priceRef(id, mixed && id !== 901 ? 500 : heldTotw || id === 901 ? quote : 14500)])) })),
    remember() {},
    preparePurchase: vi.fn(async record => createPurchasePriceApproval({
      scope: record.scope, definitionIds: record.entries.filter(entry => entry.state === 'waiting').map(entry => entry.definitionId),
      references: Object.fromEntries(record.plan.map(card => [card.definitionId, card.priceReference])),
      policy: record.plan[0].pricePolicy, season: '27', platform: 'pc',
    })),
  };
  const x = fixture({ gold: true, publicPrices });
  setRatingTotwChallenge(x, heldTotw ? 3 : 5);
  if (mixed) {
    x.state.players = x.state.players.slice(1, 3);
    x.root.repositories.Item.club.items._collection = Object.fromEntries(x.state.players.map(card => [card.id, x.root.factories.Item.createItem(card)]));
    x.state.offerPrices = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [802 + i, 450]));
  }
  if (heldTotw) {
    // 7 safe physical cards but only 6 definitions (including the TOTW).
    x.state.players = x.state.players.slice(0, 7);
    x.state.players[6].resourceId = x.state.players[5].resourceId;
    for (const card of x.state.players.slice(1)) x.state.playerFactsById[card.id] = { _rating: heldNormalRating };
    x.root.repositories.Item.club.items._collection = Object.fromEntries(x.state.players.map(card => [card.id, x.root.factories.Item.createItem(card)]));
  }
  const count = mixed ? 11 : heldTotw ? 7 : 1;
  for (let i = 0; i < count; i++) {
    x.state.playerFactsById[901 + i] = x.state.playerFactsById[801 + i] = { _rareflag: heldTotw || mixed && i > 0 ? 0 : 3, _rating: heldTotw ? 82 : 81 };
  }
  const market = addBuyingRuntime(x, count, { buyNow: listing, balance, rarity: mixed ? i => i === 0 ? auctionRarity : 0 : auctionRarity });
  market.root.UTCurrencyInputControl = { PRICE_TIERS: [{ min: 50000, inc: 500 }, { min: 10000, inc: 250 },
    { min: 1000, inc: 100 }, { min: 0, inc: 50 }],
    getIncrementAboveVal: n => n + 100, getIncrementBelowVal: n => n - 100 };
  const card = { definitionId: 901, rating: heldTotw ? 82 : 81, rarity: heldTotw ? 0 : 3, nationId: 27, leagueId: 10, teamId: 1,
    positions: [5], groups: [], special: !heldTotw, evolution: false, cosmetic: false };
  const definitionIds = Array.from({ length: count }, (_, i) => 901 + i);
  const query = heldTotw ? { start: 0, count: 20, level: 'gold', definitionIds } : { start: 0, count: 20, level: 'totw' };
  if (heldTotw || mixed) {
    publicPrices.puzzleRatedFodder = vi.fn(async () => [mixed ? definitionIds.slice(1) : definitionIds, [mixed ? 102 : 101], []]);
    // The session captures the optional reader at creation time.
    market.session = x.restart();
    market.fill = async () => {
      const pending = market.session.solveAndFillPuzzle({ setId: 163, challengeId: 266 }, { isCurrent: () => true });
      await vi.runAllTimersAsync(); return pending;
    };
    market.buy = async budget => {
      const target = { setId: 163, challengeId: 266 }, summary = await market.session.inspectPuzzlePurchases(target);
      const pending = market.session.buyPuzzlePlayers(target, { approved: true, budget, expectedOperationId: summary.operationId }, { isCurrent: () => true });
      await vi.runAllTimersAsync(); return pending;
    };
  }
  const scope = traditionalJournalScope(readFc27Context(x.root));
  x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(query)}`, {
    schema: 1, kind: 'catalog', query, at: Date.now(), state: 'observed',
    result: { status: 'observed', season: '27', source: 'ea-defid', query, observedAt: Date.now(), pageEndObserved: true,
      entries: heldTotw ? definitionIds.map(definitionId => ({ ...card, definitionId })) : mixed ? [card] : [card, { ...card, definitionId: 902, rarity: 5 }, { ...card, definitionId: 905, rating: 83 },
        { ...card, definitionId: 906, cosmetic: true }, { ...card, definitionId: 907 }] },
  });
  if (mixed) {
    const gold = { start: 0, count: 20, level: 'gold', definitionIds: definitionIds.slice(1) };
    x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(gold)}`, {
      schema: 1, kind: 'catalog', query: gold, at: Date.now(), state: 'observed',
      result: { status: 'observed', season: '27', source: 'ea-defid', query: gold, observedAt: Date.now(),
        pageEndObserved: true, entries: gold.definitionIds.map(definitionId => ({ ...card, definitionId, rarity: 0, special: false })) },
    });
  }
  if (heldTotw) {
    const fallback = { start: 0, count: 20, level: 'gold' };
    x.data.set(`fcat-fc27-puzzle-market:${scope}:catalog:${JSON.stringify(fallback)}`, {
      schema: 1, kind: 'catalog', query: fallback, at: Date.now(), state: 'observed',
      result: { status: 'observed', season: '27', source: 'ea-defid', query: fallback, observedAt: Date.now(),
        pageEndObserved: true, entries: [] },
    });
  }
  await market.session.setPuzzlePolicy({ quoteCeiling });
  return { ...market, publicPrices, target: { setId: 163, challengeId: 266 } };
}

it('163/266 reuses two safe normals, plans exactly one TOTW and eight normal purchases, and resumes without buying twice', async () => {
  const x = await totwBuyingFixture({ mixed: true });
  const result = await x.fill();
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'concept-filled', saved: true, needsTotwPurchase: true,
    purchaseCount: 9, estimatedCost: 14000, teamRating: 81, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy' || call.kind === 'search')).toEqual([]);
  const summary = await x.session.inspectPuzzlePurchases(x.target);
  expect(summary).toMatchObject({ status: 'ready', remaining: 9, totwMaxBuy: 10000, approvedMaterialsBudget: 14000 });
  expect(await x.session.buyPuzzlePlayers(x.target, { approved: false, expectedOperationId: summary.operationId }, { isCurrent: () => true }))
    .toMatchObject({ status: 'blocked', reason: 'FC27_BUY_APPROVAL_REQUIRED' });
  x.state.deferConceptReplacement = true;
  x.state.saveResponseLost = true;
  expect(await x.buy(14000)).toMatchObject({ status: 'recovery-required', purchased: 9, spent: 13400 });
  x.state.saveResponseLost = false;
  expect(await x.buy(14000)).toMatchObject({ status: 'purchased', purchased: 9, saved: true, submitted: false });
  const bought = x.calls.filter(call => call.kind === 'buy');
  expect(bought).toContainEqual({ kind: 'buy', id: 801, price: 9800 });
  expect(new Set(bought.map(call => call.id)).size).toBe(9);
  expect(bought).toHaveLength(9);
  expect(x.calls.filter(call => call.kind === 'search').every(call =>
    call.criteria.maxBuy <= (call.criteria.defId[0] === 901 ? 10000 : 500))).toBe(true);
  expect(x.challenge.squad._players.filter(slot => slot._item._rareflag === 3)).toHaveLength(1);
  expect(x.calls.some(call => call.url?.includes('skipUserSquadValidation'))).toBe(false);
});

it.each([{ balance: 13999 }, { quoteCeiling: 9999 }])('163/266 does not save an unaffordable mixed plan: %j', async limit => {
  const x = await totwBuyingFixture({ mixed: true, ...limit });
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_MIXED_TOTW_UNAVAILABLE' });
  expect(x.calls.filter(call => call.kind === 'buy' || call.method === 'PUT')).toEqual([]);
});

it('163/266 retains the held TOTW with only six unique safe versions and buys exactly five normal fillers after approval', async () => {
  const x = await totwBuyingFixture({ heldTotw: true, auctionRarity: 0, quote: 500, listing: 450, quoteCeiling: 600 });
  const result = await x.fill();
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'concept-filled', keptOwnedTotw: true, needsTotwPurchase: false,
    purchaseCount: 5, estimatedCost: 2500, submitted: false });
  expect(x.publicPrices.puzzleRatedFodder.mock.calls[0][0]).toEqual([82, 81, 80, 79, 78, 77, 76]);
  expect(x.challenge.squad._players.filter(slot => slot._item._rareflag === 3).map(slot => slot._item.id)).toEqual([1]);
  expect(x.calls.filter(call => call.kind === 'buy' || call.kind === 'search')).toEqual([]);
  expect(await x.session.inspectPuzzlePurchases(x.target)).toMatchObject({ keptOwnedTotw: true, approvedMaterialsBudget: 2500 });
  expect(await x.buy(2500)).toMatchObject({ status: 'purchased', purchased: 5, spent: 2250, saved: true, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy').every(call => call.price <= 500)).toBe(true);
  expect(x.calls.filter(call => call.method === 'POST').at(-1).body.defId.split(',')).toHaveLength(11);
  expect(await x.buy(2500)).toMatchObject({ status: 'purchased', purchased: 5, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(5);
  expect(x.calls.some(call => call.url?.includes('skipUserSquadValidation'))).toBe(false);
});

it('163/266 keeps its TOTW plan unwritten when the total normal-card cost exceeds the wallet', async () => {
  const x = await totwBuyingFixture({ heldTotw: true, quote: 500, quoteCeiling: 600, balance: 2499 });
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_TOTW_FODDER_UNAVAILABLE' });
  expect(x.calls.filter(call => call.method === 'PUT' || call.kind === 'buy')).toEqual([]);
});

it('163/266 increases the gap by one normal replacement only when five additions still fail the native rating', async () => {
  const x = await totwBuyingFixture({ heldTotw: true, heldNormalRating: 75, quote: 500, quoteCeiling: 600 });
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', keptOwnedTotw: true, purchaseCount: 6, estimatedCost: 3000 });
  const record = [...x.data.values()].find(value => value?.phase === 'saved' && value.plan?.kind === 'puzzle-concept-draft');
  expect(record.plan.validation.teamFacts.teamRating).toBe(81);
  expect(record.plan.owned.filter(card => card.rarity === 3).map(card => card.id)).toEqual([1]);
  expect(x.calls.filter(call => call.kind === 'buy')).toEqual([]);
});

it('163/266 preserves the held TOTW and all normal-card receipts when the replacement save response is lost', async () => {
  const x = await totwBuyingFixture({ heldTotw: true, auctionRarity: 0, quote: 500, listing: 450, quoteCeiling: 600 });
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', purchaseCount: 5 });
  x.state.deferConceptReplacement = true;
  x.state.saveResponseLost = true;
  expect(await x.buy(2500)).toMatchObject({ status: 'recovery-required', purchased: 5, spent: 2250 });
  x.state.saveResponseLost = false;
  expect(await x.buy(2500)).toMatchObject({ status: 'purchased', purchased: 5, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(5);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(2);
  expect(x.challenge.squad._players.filter(slot => slot._item._rareflag === 3).map(slot => slot._item.id)).toEqual([1]);
});

it('163/266 reconciles an unknown bid mid-batch and resumes only unsettled normal cards', async () => {
  const x = await totwBuyingFixture({ heldTotw: true, auctionRarity: 0, quote: 500, listing: 450, quoteCeiling: 600 });
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', purchaseCount: 5 });
  const [first, second] = x.challenge.squad._players.filter(slot => slot._item.concept).map(slot => slot._item.definitionId - 100);
  x.state.bidReplies = { [second]: { success: false, status: 500 } };
  x.state.unassignedPurchaseIds = [second];
  expect(await x.buy(2500)).toMatchObject({ status: 'recovery-required', purchased: 1 });
  expect(x.calls.filter(call => call.kind === 'buy').map(call => call.id)).toEqual([first, second]);
  expect(await x.buy(2500)).toMatchObject({ status: 'purchased', purchased: 5, spent: 2250, saved: true, submitted: false });
  expect(new Set(x.calls.filter(call => call.kind === 'buy').map(call => call.id)).size).toBe(5);
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(5);
});

it('163/266 saves a single TOTW concept, buys only after approval, then checks all eleven exact materials and never rebuys or submits', async () => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true, needsTotwPurchase: true,
    purchaseCount: 1, estimatedCost: 10000, submitted: false });
  expect(x.publicPrices.load.mock.calls[0][0]).toEqual([901, 907]);
  expect(x.calls.filter(call => call.kind === 'buy' || call.kind === 'search')).toEqual([]);
  const summary = await x.session.inspectPuzzlePurchases(x.target);
  expect(summary).toMatchObject({ status: 'ready', remaining: 1, budget: 10000, totwMaxBuy: 10000 });
  expect(await x.session.buyPuzzlePlayers(x.target, { approved: false, expectedOperationId: summary.operationId }, { isCurrent: () => true }))
    .toMatchObject({ status: 'blocked', reason: 'FC27_BUY_APPROVAL_REQUIRED' });
  const result = await x.buy(10000);
  expect(result, JSON.stringify({ result, calls: x.calls })).toMatchObject({ status: 'purchased', saved: true, submitted: false, purchased: 1, spent: 9800 });
  expect(x.calls.filter(call => call.kind === 'buy')).toEqual([{ kind: 'buy', id: 801, price: 9800 }]);
  expect(x.calls.filter(call => call.kind === 'search').every(call => call.criteria.maxBuy <= 10000)).toBe(true);
  expect(x.calls.filter(call => call.method === 'POST').at(-1).body.defId.split(',').map(Number).sort((a, b) => a - b))
    .toEqual([102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 901]);
  expect(await x.buy(10000)).toMatchObject({ status: 'purchased', purchased: 1, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.some(call => call.url?.includes('skipUserSquadValidation'))).toBe(false);
});

it.each([{ quoteCeiling: 9900 }, { balance: 9900 }])('blocks the one-TOTW plan before saving when its quote exceeds %j', async limits => {
  const x = await totwBuyingFixture(limits);
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_TOTW_UNAVAILABLE' });
  expect(x.calls.filter(call => call.kind === 'buy' || call.method === 'PUT')).toEqual([]);
});

it.each([{ listing: 10100 }, { auctionRarity: 5 }])('never dispatches a bid with an invalid TOTW offer %j', async options => {
  const x = await totwBuyingFixture(options);
  expect(await x.fill()).toMatchObject({ status: 'concept-filled' });
  expect(await x.buy(12000)).toMatchObject({ purchased: 0, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy' || call.kind === 'move')).toEqual([]);
  expect(x.calls.filter(call => call.kind === 'search').length).toBeGreaterThan(0);
});

it('refreshes an expired TOTW quote before approval without raising the original confirmation limit', async () => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', estimatedCost: 10000 });
  vi.setSystemTime(Date.now() + 300001);
  expect(await x.buy(12000)).toMatchObject({ status: 'purchased', purchased: 1, spent: 9800, submitted: false });
  expect(x.publicPrices.load).toHaveBeenCalledWith([901], expect.objectContaining({ purpose: 'purchase', policy: expect.objectContaining({ source: 'futgg' }) }));
  expect(x.calls.filter(call => call.kind === 'search').every(call => call.criteria.maxBuy <= 10000)).toBe(true);
});

it('recovers the one-TOTW replacement when its save response is lost, without a repeat purchase or PUT', async () => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled' });
  x.state.deferConceptReplacement = true;
  x.state.saveResponseLost = true;
  expect(await x.buy(10000)).toMatchObject({ status: 'recovery-required', purchased: 1, spent: 9800 });
  x.state.saveResponseLost = false;
  expect(await x.buy(10000)).toMatchObject({ status: 'purchased', saved: true, purchased: 1, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(2);
});

it('resolves an unknown TOTW bid by exact Unassigned identity, rather than bidding twice', async () => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled' });
  x.state.bidReplies = { 801: { success: false, status: 500 } };
  expect(await x.buy(10000)).toMatchObject({ status: 'recovery-required', reason: 'FC27_BUY_RECEIPT_UNCONFIRMED' });
  expect(x.calls.filter(call => call.kind === 'move')).toHaveLength(0);
  expect(await x.buy(10000)).toMatchObject({ status: 'purchased', purchased: 1, spent: 9800, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.kind === 'move')).toHaveLength(1);
});

it('does not save a purchased TOTW whose fresh Club evidence disagrees with the auction, and never rebuys it', async () => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled' });
  x.state.deferConceptReplacement = true;
  x.state.deliveredRarity = 5;
  for (let i = 0; i < 2; i++) {
    expect(await x.buy(10000)).toMatchObject({ status: 'blocked', reason: 'FC27_BUY_MATERIAL_UNVERIFIED', purchased: 1, spent: 9800 });
  }
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
});

it.each(['lock', 'active roster'])('honors a changed %s after the TOTW draft, before searching or spending', async protection => {
  const x = await totwBuyingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled' });
  if (protection === 'lock') x.root.info.lock = [2];
  else x.root.repositories.Squad.squads._collection[902]._collection[7]._players[0]._item = { id: 2 };
  expect(await x.buy(10000)).toMatchObject({ status: 'blocked', reason: 'FC27_BUY_PLAN_CHANGED', purchased: 0 });
  expect(x.calls.filter(call => call.kind === 'search' || call.kind === 'buy')).toEqual([]);
});

it('exports procurement cost and selected public versions after a successful concept save', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value), version: '27.0.10' });
  const x = await missingFixture(1, { diagnosticLog });
  const result = await x.fill();
  expect(result).toMatchObject({ status: 'concept-filled', saved: true, purchaseCount: 1, estimatedCost: 500 });
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ area: 'puzzle', event: 'procurement-result', setId: 4, challengeId: 16,
      estimatedCost: 500, initialEstimatedCost: 500, refinementPasses: 0, optimizationBudgetExhausted: false,
      purchaseCount: 1, ownedCount: 10, route: 'joint', searchComplete: true, optimalWithinPool: true }),
    expect.objectContaining({ area: 'puzzle', event: 'procurement-card', definitionId: 901, referencePrice: 500 }),
    expect.objectContaining({ area: 'puzzle', event: 'catalog-query', phase: 'bronze', attempt: 1,
      requestedCount: 20, responseCount: 1, cached: true }),
  ]));
  expect(JSON.stringify(payload)).not.toMatch(/accountScope|selectedOwned|catalogRef|operationId/);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => call.kind === 'buy')).toBe(false);
});

it.each([
  ['October 3', { bid: '3d2e79b2534121b761fec1924de8b129270b8cd41243f4a368db49a9857ff98a',
    move: '5ab5e0676e5323587ff68b71815fbe031a1e26742defe782c4f2b00a7f1889ef' }],
  ['October 9', { bid: '36696d61ae035bee3b31c5dbe1b38ad53726bfd56824af110e1f0dc17c0e4dd2',
    move: '92a1c1ef0090044843b20b186abf2f8bc9fb1ad7e2b3dd17cdd33948aa038c93' }],
])('buys with the independently reviewed %s bid/move fingerprints', async (_date, hashes) => {
  const x = await buyingFixture(3);
  x.state.buyMethodHashes = hashes;
  expect(await x.buy()).toMatchObject({ purchased: 3, spent: 600 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(3);
  expect(x.calls.filter(call => call.kind === 'move')).toHaveLength(3);
});

it.each(['bid', 'move'])('rejects an unknown %s fingerprint before searching or writing a buy journal', async name => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value) });
  const x = await buyingFixture(1, { diagnosticLog });
  x.state.buyMethodHashes = { [name]: '0'.repeat(64) };
  expect(await x.buy()).toMatchObject({ reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED', purchased: 0, spent: 0 });
  expect(x.calls.filter(call => ['search', 'buy', 'move'].includes(call.kind))).toEqual([]);
  expect([...x.data.keys()].filter(key => /^fcat-fc27-puzzle-buy(?:-pending)?:/.test(key))).toEqual([]);
  const trace = [...x.data.entries()].find(([key]) => key.startsWith('fcat-fc27-buy-trace:'))?.[1];
  expect(trace.events).toContainEqual(expect.objectContaining({ stage: 'method-check', method: `service.${name}`,
    status: 'blocked', reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED', observedHash: '0'.repeat(64) }));
  const exported = await diagnosticLog.exportPayload();
  expect(exported.entries).toContainEqual(expect.objectContaining({ event: 'buy-method-check', method: `service.${name}`,
    observedHash: '0'.repeat(64), reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED' }));
  expect(exported.entries).toContainEqual(expect.objectContaining({ event: 'buy-result', count: 0, spent: 0 }));
});

it.each(['throws', 'rejects'])('keeps purchasing unchanged when optional diagnostics %s', async mode => {
  const x = await buyingFixture(1, { diagnosticLog: { record: () => {
    if (mode === 'throws') throw Error('diagnostic unavailable');
    return Promise.reject(Error('diagnostic unavailable'));
  } } });
  expect(await x.buy()).toMatchObject({ purchased: 1, spent: 200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
});


it.each(['normal', 'expired-cheapest', 'same-price', 'permission-denied', 'explicit-rejection', 'move-rejected', 'cannot-buy'])
('matches the original FSU buyConceptPlayer buy/move selection and continuation: %s', async scenario => {
  const x = await buyingFixture(6);
  const makeAuction = (item, changes) => {
    const data = { ...item.getAuctionData(), ...changes };
    item._auction = data; item.getAuctionData = () => data;
  };
  for (const item of x.purchases) makeAuction(item, {});
  if (scenario === 'expired-cheapest') {
    makeAuction(x.purchased, { buyNowPrice: 150, getSecondsRemaining: () => 0 });
    const extra = { ...x.purchased, id: 888 };
    makeAuction(extra, { tradeId: '9999', buyNowPrice: 200, getSecondsRemaining: () => 60 }); x.purchases.push(extra);
  }
  if (scenario === 'same-price') {
    const extra = { ...x.purchased, id: 888 }; makeAuction(extra, { tradeId: '9999' }); x.purchases.push(extra);
  }
  if (scenario === 'cannot-buy') makeAuction(x.purchased, { canBuy: () => false });
  if (scenario === 'permission-denied') x.state.bidReplies = { 801: { success: false, status: 403, error: { code: 461 } } };
  if (scenario === 'explicit-rejection') x.state.bidReplies = { 801: { success: false, status: 401, error: { code: 999 } } };
  if (scenario === 'move-rejected') x.state.moveReplies = { 801: { success: false, status: 409, error: { code: 999 } } };
  const trace = []; const failures = [];
  const observable = reply => ({ observe(_owner, cb) { cb(this, reply); }, unobserve() {} });
  const sandbox = { console: { log() {} }, info: { run: {} }, MAX_NEW_ITEMS: 100,
    repositories: { Item: { numItemsInCache: () => 0 } }, ItemPile: x.root.ItemPile,
    GameCurrency: x.root.GameCurrency, UtasErrorCode: x.root.UtasErrorCode, isPhone: () => false, fy: key => key,
    services: { User: x.root.services.User, Item: {
      bid(item, price) { trace.push({ kind: 'buy', id: item.id, price }); return observable(x.state.bidReplies?.[item.id] ?? { success: true }); },
      move(item, pile) { trace.push({ kind: 'move', id: item.id, pile }); return observable(x.state.moveReplies?.[item.id] ?? { success: true }); },
    } }, events: { showLoader() {}, hideLoader() {}, notice() {}, changeLoadingText() {}, wait: async () => {},
      cardAddBuyErrorTips: id => failures.push(id), sendPinEvents: page => trace.push({ kind: 'pin', page }),
      readAuctionPrices: async player => x.purchases.filter(item => item.definitionId === player.definitionId),
    } };
  vm.runInNewContext(fsuBuyBody, sandbox);
  await sandbox.events.buyConceptPlayer(x.challenge.squad.getPlayers().filter(slot => slot._item.concept)
    .map(slot => ({ definitionId: slot._item.definitionId, isPlayer: () => true,
      getStaticData: () => ({ name: `Player ${slot._item.definitionId}` }) })));
  const result = await x.buy(10000);
  // Search PIN events have their own original-code differential suite.
  expect(x.calls.filter(call => ['buy', 'move'].includes(call.kind) || call.kind === 'pin' && call.page === 'Item - Detail View')).toEqual(trace);
  expect(result.failures.map(failure => failure.definitionId)).toEqual(failures);
  expect(x.calls.filter(call => call.kind === 'search').every(call => call.criteria.maxBuy === 200)).toBe(true);
});

it('buys concept cards in the work area without solver layout gates or FSU', async () => {
  const x = await buyingFixture();
  const index = x.challenge.squad._players.findIndex(slot => slot._item.concept);
  x.challenge.squad._players[15]._item = x.challenge.squad._players[index]._item;
  x.challenge.squad._players[index]._item = { id: 0 };
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1 });
  expect(x.challenge.squad._players[15]._item.id).toBe(801);
});

it('buys an eleven-card native squad serially without a fixed batch-size stop', async () => {
  const x = await buyingFixture(11);
  expect(await x.buy(10000)).toMatchObject({ status: 'purchased', purchased: 11, spent: 2200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(11);
});

it('retains receipts without an extra PUT or repeat buy while native replacement is delayed', async () => {
  const x = await buyingFixture(); x.state.deferConceptReplacement = true;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1, saved: false, replacementPending: true });
  expect(await x.buy(500)).toMatchObject({ purchased: 1, saved: false, replacementPending: true });
  const slot = x.challenge.squad._players.find(slot => slot._item.concept);
  slot._item = x.purchased;
  expect(await x.buy(500)).toMatchObject({ purchased: 1, saved: true, replacementPending: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('buys six concepts without FSU while EA replaces each card independently', async () => {
  const x = await buyingFixture(6);
  delete x.root.info; delete x.root.events; delete x.root.call;
  const move = x.root.services.Item.move.bind(x.root.services.Item);
  const prototype = Object.getPrototypeOf(x.root.services.Item);
  prototype.move = (item, pile) => {
    const reply = move(item, pile);
    if (item.id === 801) {
      const index = x.challenge.squad._players.findIndex(slot => slot._item.definitionId === item.definitionId);
      x.challenge.squad._players[index]._item = item;
      x.state.saved[index].itemData = { id: item.id, dream: false };
    }
    return reply;
  };
  expect(await x.buy(3000)).toMatchObject({ status: 'purchased', purchased: 6, spent: 1200, saved: true });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(6);
  expect(x.challenge.squad._players.slice(0, 11).some(slot => slot._item.concept)).toBe(false);
  expect(await x.buy(3000)).toMatchObject({ status: 'purchased', purchased: 6 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(6);
});

it('resumes a legacy two-of-six journal whose Club receipts are known but replacements were not marked applied', async () => {
  const x = await buyingFixture(6);
  expect(await x.buy(400)).toMatchObject({ status: 'partial', purchased: 2 });
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-buy:'));
  const record = x.data.get(key); record.phase = 'ready'; record.applied = [];
  // Actual pre-parity journals used the eleven-player solver draft schema.
  delete record.base.kind; record.base.slots = record.base.slots.slice(0, 11);
  record.base.challenge.formation = { id: x.state.formation.id, positions: x.state.formation.positions.map(p => p.typeId) };
  record.base.challenge.brickIndices = [];
  x.data.set(`fcat-fc27-puzzle-buy-pending:${record.scope}`, { key, operationId: record.operationId });
  expect(await x.buy(3000)).toMatchObject({ status: 'purchased', purchased: 6, spent: 1200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(6);
  expect(x.data.get(`fcat-fc27-puzzle-buy-pending:${record.scope}`)).toBeNull();
});

it('does not insert a Club search or auto-reuse a different owned copy before FSU-style buying', async () => {
  const x = await buyingFixture();
  x.state.players.push({ id: 777, resourceId: 901 });
  const before = x.calls.length;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1, reused: 0, spent: 200 });
  expect(x.calls.slice(before).some(call => call.kind === 'request' || call.kind === 'squad')).toBe(false);
  expect(x.challenge.squad._players.some(slot => slot._item.id === 801)).toBe(true);
});

it('purchases in a partially filled saved squad without solving or filling an empty slot', async () => {
  const x = await buyingFixture();
  const index = x.challenge.squad._players.findIndex(slot => slot._item.id > 0 && slot._item.concept === false);
  x.challenge.squad._players[index]._item = { id: 0 };
  x.state.saved[index].itemData = { id: 0, dream: false };
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1, saved: true });
  expect(x.challenge.squad._players[index]._item.id).toBe(0);
  expect(x.state.saved[index].itemData.id).toBe(0);
});

it('runs the native FSU-style search/bid/move chain without an extra squad GET or PUT', async () => {
  const x = await buyingFixture(); const result = await x.buy(500);
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'purchased', purchased: 1, spent: 200, saved: true, submitted: false });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1); // initial concept only
  expect(x.state.saved.filter(slot => slot.itemData.dream)).toHaveLength(0);
  expect(x.challenge.squad._players.some(slot => slot._item.id === 801 && slot._item.concept === false)).toBe(true);
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('does not apply solver rating filters to an exact-version FSU-style purchase', async () => {
  const x = await buyingFixture(); x.purchased._rating = 83;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', spent: 200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
});

it('recovers a real legacy replacement PUT with a lost response without buying or saving twice', async () => {
  const x = await buyingFixture(); x.state.deferConceptReplacement = true;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1, replacementPending: true });
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-buy:'));
  const record = x.data.get(key);
  delete record.base.kind; record.base.slots = record.base.slots.slice(0, 11);
  record.base.challenge.formation = { id: x.state.formation.id, positions: x.state.formation.positions.map(p => p.typeId) };
  record.base.challenge.brickIndices = [];
  x.state.saveResponseLost = true;
  expect(await x.buy(500)).toMatchObject({ status: 'recovery-required', purchased: 1 });
  x.state.saveResponseLost = false;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', spent: 200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(2);
});

it('uses the current page after a manual edit made before the purchase click', async () => {
  const x = await buyingFixture(); x.challenge.squad._players[0]._item = { id: 0 };
  const result = await x.buy(500);
  expect(result.status).toBe('purchased'); expect(x.challenge.squad._players[0]._item.id).toBe(0);
});

it('buys a native saved concept squad without FSU, its cache or any FCAT solve record', async () => {
  const x = await buyingFixture();
  x.data.clear(); delete x.root.info; delete x.root.events; delete x.root.call;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1, spent: 200 });
  expect(x.calls.filter(call => call.kind === 'buy')).toHaveLength(1);
  expect(x.challenge.squad._players.some(slot => slot._item.id === 801 && slot._item.concept === false)).toBe(true);
});

it('accepts the native replacement of a confirmed purchase on both page and server without an extra save', async () => {
  const x = await buyingFixture();
  const move = x.root.services.Item.move.bind(x.root.services.Item);
  x.root.services.Item.move = (item, pile) => {
    const result = move(item, pile);
    const index = x.challenge.squad._players.findIndex(slot => slot._item.definitionId === item.definitionId);
    x.challenge.squad._players[index]._item = item;
    x.state.saved[index].itemData = { id: item.id, dream: false };
    return result;
  };
  // Method identity must remain the inspected prototype implementation.
  Object.getPrototypeOf(x.root.services.Item).move = x.root.services.Item.move;
  expect(await x.buy(500)).toMatchObject({ status: 'purchased', purchased: 1 });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it.each([false, true])('ignores other Challenge pending saves on native click (concept=%s)', async concept => {
  const x = concept ? await missingFixture() : fixture();
  const context = readFc27Context(x.root); const scope = traditionalJournalScope(context);
  const old = { setId: 19, challengeId: 43, operationId: 'old' };
  const base = `fcat-fc27-puzzle-fill:${contextKey(context, 'puzzle-fill')}`;
  const record = { schema: 1, kind: 'puzzle-fill', scope, ...old, phase: 'save-pending', submitted: false, updatedAt: 1,
    account: { accountScope: context.accountScope, platform: context.platform },
    itemRefs: Array.from({ length: 11 }, (_, slot) => ({ id: slot + 1, definitionId: slot + 101, pile: 'club', slot })) };
  x.data.set(`${base}:19:43`, record);
  x.data.set(`${base}:index`, [{ setId: 19, challengeId: 43 }]);
  x.data.set(fc27ConceptPendingKey(scope), old);
  expect(await x.session.inspectRecovery()).toMatchObject({ status: 'idle' });
  expect(await x.fill()).toMatchObject({ status: concept ? 'concept-filled' : 'filled', saved: true, submitted: false });
  expect(x.data.get(`${base}:19:43`)).toEqual(record);
  expect(x.data.get(fc27ConceptPendingKey(scope))).toEqual(old);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('fills ten owned cards plus one concept on the native pitch and restores without another PUT', async () => {
  const x = await missingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true, submitted: false, purchaseCount: 1 });
  expect(x.challenge.squad._players.slice(0, 11).filter(slot => slot._item.concept)).toHaveLength(1);
  expect(x.challenge.squad._players.slice(0, 11).every(slot => slot._item.id > 0)).toBe(true);
  expect(x.calls.map(call => call.kind === 'request' ? `${call.method} ${new URL(call.url).pathname.split('/').at(-1)}` : call.kind))
    .toEqual(['squad', 'POST club', 'squad', 'PUT squad', 'squad']);
  const again = x.restart().solveAndFillPuzzle({ setId: 4, challengeId: 16 }, { isCurrent: () => true });
  await vi.runAllTimersAsync();
  expect(await again).toMatchObject({ status: 'concept-filled', restored: true });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('saves and restores a concept draft with Club and Storage without rebuying or resaving', async () => {
  const x = await missingFixture(); moveFixtureCardToStorage(x);
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true, submitted: false, purchaseCount: 1 });
  expect(x.challenge.squad._players.find(slot => slot._item.id === 1)?._item.utasPile).toBe(8);
  expect(x.calls.filter(call => call.kind === 'storage')).toHaveLength(1);
  const again = x.restart().solveAndFillPuzzle({ setId: 4, challengeId: 16 }, { isCurrent: () => true });
  await vi.runAllTimersAsync();
  expect(await again).toMatchObject({ status: 'concept-filled', restored: true });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.some(call => ['buy', 'bid', 'move'].includes(call.kind))).toBe(false);
});

it('preserves procurement diagnostics in the native result and existing local attempt log with no extra requests', async () => {
  const x = await missingFixture();
  for (const [key, value] of x.data) if (key.includes(':catalog:')) value.result.entries = [];
  const result = await x.fill();
  expect(result.purchaseSuggestion).toMatchObject({ status: 'blocked', reason: 'FC27_PURCHASE_REPAIR_NO_PLAN', requests: 0,
    diagnostics: { route: 'joint', stage: 'local-market-search', catalogCandidates: 0, usableCandidates: 0,
      catalogAttempts: 0, quoteAttempts: 0 } });
  const log = [...x.data.entries()].find(([key]) => key.startsWith('fcat-fc27-puzzle-last:'))[1];
  expect(log.result.purchaseSuggestion.diagnostics).toEqual(result.purchaseSuggestion.diagnostics);
  expect(x.calls).toHaveLength(0);
});

it('recovers a concept save after page synchronization fails without overwriting a user edit', async () => {
  const x = await missingFixture(); const push = x.calls.push.bind(x.calls);
  x.calls.push = call => {
    if (call.method === 'PUT') x.challenge.squad._players[0]._item = { id: 999, definitionId: 1999, concept: false };
    return push(call);
  };
  expect(await x.fill()).toMatchObject({ status: 'recovery-required', saved: null });
  expect(x.challenge.squad._players[0]._item.id).toBe(999);
  expect([...x.data.entries()].some(([key, value]) => key.startsWith('fcat-fc27-concept-pending:') && value)).toBe(true);
  const beforeInspect = x.calls.length;
  expect(await x.session.inspectRecovery()).toMatchObject({ status: 'blocked', kind: 'puzzle-concept',
    reason: 'FC27_CONCEPT_RECOVERY_REQUIRED', recoverySetId: 4, recoveryChallengeId: 16 });
  expect(x.calls).toHaveLength(beforeInspect);
  x.challenge.squad._players[0]._item = { id: 0 };
  const again = x.restart().solveAndFillPuzzle({ setId: 4, challengeId: 16 }, { isCurrent: () => true });
  await vi.runAllTimersAsync();
  expect(await again).toMatchObject({ status: 'concept-filled', restored: true });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('fills a managerless native squad even when EA update skips player slots', async () => {
  const x = await missingFixture(); x.state.skipSquadUpdate = true;
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true, purchaseCount: 1 });
  expect(x.challenge.squad._players.slice(0, 11).filter(slot => slot._item.concept)).toHaveLength(1);
  expect(x.challenge.squad._players.slice(0, 11).every(slot => slot._item.id > 0)).toBe(true);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('uses the verified original setPlayers without invoking the FSU history wrapper', async () => {
  const x = await missingFixture(); x.state.skipSquadUpdate = true;
  const original = x.root.UTSquadEntity.prototype.setPlayers;
  x.root.call = { squad: { setPlayers: original } };
  x.root.UTSquadEntity.prototype.setPlayers = vi.fn(() => { throw new Error('do not invoke wrapper'); });
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', purchaseCount: 1 });
  expect(x.root.UTSquadEntity.prototype.setPlayers).not.toHaveBeenCalled();
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('keeps pending recovery when the retained player-update method is unknown', async () => {
  const store = new Map();
  const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: (key, fallback) => store.get(key) ?? fallback,
    gmSetValue: (key, value) => store.set(key, value) });
  const x = await missingFixture(1, { diagnosticLog }); x.state.skipSquadUpdate = true;
  const unknown = vi.fn(); x.root.call = { squad: { setPlayers: unknown } };
  expect(await x.fill()).toMatchObject({ status: 'recovery-required', reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED',
    methodPath: 'call.squad.setPlayers' });
  expect(unknown).not.toHaveBeenCalled();
  expect(x.challenge.squad._players.slice(0, 11).every(slot => slot._item.id === 0)).toBe(true);
  const payload = await diagnosticLog.exportPayload();
  expect(payload.entries).toContainEqual(expect.objectContaining({ event: 'solve-result',
    methodPath: 'call.squad.setPlayers', reason: 'FC27_TRANSACTION_METHOD_UNREVIEWED' }));
});

it('synchronizes the separate native squad after saving and blocks a second click without new requests or pending state', async () => {
  const x = fixture({ marquee: true });
  expect((await x.fill()).status).toBe('filled');
  expect(x.challenge.squad._players.filter(slot => slot._item.id > 0)).toHaveLength(11);
  expect(x.challenge.squad.onDataUpdated.notifications).toBe(1);
  expect(x.challenge.onDataChange.notifications).toBe(1);
  const before = x.calls.length;
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED' });
  expect(x.calls).toHaveLength(before);
  expect([...x.data.values()].find(v => v?.kind === 'puzzle-fill').phase).toBe('saved');
});

it('replaces an unchanged old server squad when the native editor is empty', async () => {
  const x = fixture({ marquee: true });
  x.state.saved = Array.from({ length: 23 }, (_, index) => ({ index, itemData: { id: index < 11 ? index + 1 : 0 } }));
  expect(await x.fill()).toMatchObject({ status: 'filled', saved: true });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
  expect([...x.data.values()].find(v => v?.kind === 'puzzle-fill').phase).toBe('saved');
});

const clearLocalSquad = x => {
  x.challenge.squad._players = x.challenge.squad._players.map(slot => ({ index: slot.index, _item: { id: 0 } }));
};

it.each([false, true])('re-solves a locally cleared squad without restoring the terminal draft (concept=%s)', async concept => {
  const x = concept ? await missingFixture() : fixture();
  const status = concept ? 'concept-filled' : 'filled';
  expect(await x.fill()).toMatchObject({ status, saved: true });
  clearLocalSquad(x);
  const before = x.calls.length;
  const second = await x.fill();
  expect(second, JSON.stringify(second)).toMatchObject({ status, saved: true });
  const writes = x.calls.slice(before).filter(call => call.method === 'PUT');
  expect(writes).toHaveLength(1);
  expect(writes[0].body.players.filter(slot => slot.itemData.id > 0)).toHaveLength(11);
  expect(x.calls.some(call => ['buy', 'move'].includes(call.kind))).toBe(false);
});

it('keeps five confirmed purchase receipts when the user clears the local squad and re-solves', async () => {
  const x = await buyingFixture(6);
  expect(await x.buy(1000)).toMatchObject({ status: 'partial', purchased: 5 });
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-buy:'));
  const record = structuredClone(x.data.get(key));
  clearLocalSquad(x);
  const before = x.calls.length;
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true });
  expect(x.data.get(key)).toEqual(record);
  expect(x.calls.slice(before).filter(call => call.method === 'PUT')).toHaveLength(1);
  expect(x.calls.slice(before).some(call => ['buy', 'move'].includes(call.kind))).toBe(false);
});

it.each([false, true])('preserves the terminal record if re-solving fails after local clear (concept=%s)', async concept => {
  const x = concept ? await missingFixture() : fixture();
  await x.fill(); clearLocalSquad(x);
  const key = [...x.data.keys()].find(key => concept ? key.startsWith('fcat-fc27-concept-draft:')
    : x.data.get(key)?.kind === 'puzzle-fill');
  const record = structuredClone(x.data.get(key));
  const before = x.calls.length;
  x.root.info.set.goldenrange = 1;
  expect((await x.fill()).saved).not.toBe(true);
  if (concept) {
    const { invalidation, ...retained } = x.data.get(key);
    expect(retained).toEqual(record);
    expect(invalidation).toMatchObject({ schema: 1, reason: 'local-squad-cleared' });
  } else expect(x.data.get(key)).toEqual(record);
  expect(x.calls.slice(before).some(call => call.method === 'PUT')).toBe(false);
});

it('does not restore an invalidated concept plan when the native editor reopens an old server pitch', async () => {
  const x = await missingFixture();
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true });
  const oldSlots = x.challenge.squad._players.map(slot => ({ ...slot }));
  clearLocalSquad(x);
  x.root.crypto.randomUUID = () => 'invalid operation';
  expect((await x.fill()).saved).not.toBe(true);
  const before = x.calls.length;
  x.challenge.squad._players = oldSlots;
  const session = x.restart();
  const result = session.solveAndFillPuzzle({ setId: x.set.id, challengeId: x.challenge.id }, { isCurrent: () => true });
  await vi.runAllTimersAsync();
  expect(await result).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED', saved: false });
  expect(x.calls.slice(before).some(call => call.method === 'PUT' || ['buy', 'move'].includes(call.kind))).toBe(false);
});

it('does not resurrect released cards from a retained concept draft on a sibling Challenge', async () => {
  const x = await missingFixture(); await x.fill();
  const oldTarget = { setId: x.challenge.setId, challengeId: x.challenge.id };
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-concept-draft:'));
  const oldDraft = structuredClone(x.data.get(key));
  clearLocalSquad(x); x.root.crypto.randomUUID = () => 'invalid operation';
  expect((await x.fill()).saved).not.toBe(true);
  const reservationKey = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-reservations:'));
  expect(x.data.get(reservationKey).targets).toContainEqual({ ...oldTarget, itemRefs: [] });
  x.challenge.id++;
  x.root.services.SBC.repository.sets._collection = { [oldTarget.setId]: { id: oldTarget.setId,
    challenges: [{ id: oldTarget.challengeId }, { id: x.challenge.id }] } };
  expect((await x.fill()).saved).not.toBe(true);
  expect(x.data.get(reservationKey).targets.find(row => row.challengeId === oldTarget.challengeId).itemRefs).toEqual([]);
  const { invalidation, ...retained } = x.data.get(key);
  expect(retained).toEqual(oldDraft);
  expect(invalidation).toMatchObject({ schema: 1, reason: 'local-squad-cleared' });
});

it.each([false, true])('blocks server changes between the baseline and save (concept=%s)', async concept => {
  const x = concept ? await missingFixture() : fixture();
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'POST') x.state.saved = Array.from({ length: 23 }, (_, index) =>
      ({ index, itemData: { id: index === 0 ? 1 : 0, dream: false } }));
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_SERVER_SQUAD_CHANGED', saved: false });
  expect(x.calls.some(call => call.method === 'PUT')).toBe(false);
  expect([...x.data.values()].some(value => value?.phase === 'save-pending')).toBe(false);
});

it.each([false, true])('blocks a partial local edit during pre-save validation (concept=%s)', async concept => {
  const x = concept ? await missingFixture() : fixture();
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'POST') x.challenge.squad._players[0]._item = { id: 999, definitionId: 1999, concept: false };
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'blocked', saved: false });
  expect(x.calls.some(call => call.method === 'PUT')).toBe(false);
  expect(x.challenge.squad._players[0]._item.id).toBe(999);
});

it.each(['local-edit', 'method-changed'])('keeps a saved-server recovery record for %s and never overwrites a different local squad', async kind => {
  const x = fixture({ marquee: true });
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'PUT') {
      if (kind === 'local-edit') x.challenge.squad._players[0]._item = { id: 9999, definitionId: 9999 };
      else x.challenge.squad.update = () => { throw new Error('must not invoke unknown method'); };
    }
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'recovery-required', reason: 'FC27_PUZZLE_PAGE_SYNC_UNCONFIRMED' });
  expect([...x.data.values()].find(v => v?.kind === 'puzzle-fill').phase).toBe('save-pending');
  expect(x.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
  if (kind === 'local-edit') expect(x.challenge.squad._players[0]._item.id).toBe(9999);
  const failureKey = [...x.data.keys()].find(k => k.startsWith('fcat-fc27-puzzle-write-failure:'));
  const failure = structuredClone(x.data.get(failureKey));
  expect((await x.fill()).reason).toBe('FC27_PUZZLE_PAGE_SYNC_UNCONFIRMED');
  expect(x.data.get(failureKey)).toEqual(failure);
});

it('restores an exact pending save from the same native button with one read and no second save', async () => {
  const x = fixture({ marquee: true });
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'PUT') x.challenge.squad.update = () => {};
    return push(call);
  });
  expect((await x.fill()).status).toBe('recovery-required');
  delete x.challenge.squad.update;
  const before = x.calls.length;
  expect(await x.fill()).toMatchObject({ status: 'filled', restored: true, submitted: false });
  expect(x.calls.slice(before).map(c => c.kind)).toEqual(['squad']);
  expect(x.calls.filter(c => c.method === 'PUT')).toHaveLength(1);
  expect(x.challenge.squad._players.filter(s => s._item.id > 0)).toHaveLength(11);
  expect([...x.data.values()].find(v => v?.kind === 'puzzle-fill').phase).toBe('saved');
});

it.each([{ bricks: [0] }, { bricks: [0, 2, 3, 5, 6, 7, 8, 9, 10] },
  { bricks: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }])('saves only playable slots with bricks $bricks and records them for recovery', async ({ bricks }) => {
  const x = fixture({ bricks });
  const result = await x.fill();
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'filled', selectedCount: 11 - bricks.length });
  const saved = x.calls.find(call => call.method === 'PUT').body.players;
  expect(saved.filter(slot => slot.itemData.id > 0)).toHaveLength(11 - bricks.length);
  for (const slot of bricks) expect(saved[slot].itemData.id).toBe(0);
  expect([...x.data.values()].find(value => value?.kind === 'puzzle-fill')).toMatchObject({
    schema: 2, phase: 'saved', brickIndices: bricks,
  });
  expect(x.calls.map(call => call.kind === 'request' ? call.method : call.kind)).toEqual(['squad', 'POST', 'squad', 'PUT', 'squad']);
});

it('defaults Puzzle to 82, preserves an explicit lower cap and persists manual changes', async () => {
  const x = fixture({ gold: true });
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ maxRating: 82 });
  await x.session.setPuzzleMaxRating(74);
  expect((await x.fill()).status).toBe('blocked'); expect(x.calls).toHaveLength(0);
  expect(await x.session.setPuzzleMaxRating(83)).toMatchObject({ status: 'observed', maxRating: 83 });
  expect(await x.restart().inspectPuzzlePolicy()).toMatchObject({ status: 'observed', maxRating: 83 });
  expect(await x.fill()).toMatchObject({ status: 'filled', selectedCount: 11 });
  const log = [...x.data.entries()].find(([key]) => key.startsWith('fcat-fc27-puzzle-last:'))[1];
  expect(log.preview.policy.maxRating).toBe(83);
});

it('persists an optional account-scoped quote ceiling while retaining rating-only settings', async () => {
  const x = fixture(); await x.session.setPuzzleMaxRating(74);
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ maxRating: 74, quoteCeiling: null });
  expect(await x.session.setPuzzlePolicy({ maxRating: 74, quoteCeiling: 7500 })).toMatchObject({ status: 'observed', quoteCeiling: 7500 });
  expect(await x.restart().inspectPuzzlePolicy()).toMatchObject({ maxRating: 74, quoteCeiling: 7500 });
  await x.session.setPuzzleMaxRating(80);
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ maxRating: 80, quoteCeiling: 7500 });
  expect(await x.session.setPuzzlePolicy({ maxRating: 80, quoteCeiling: 100 })).toMatchObject({ status: 'blocked' });
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ quoteCeiling: 7500 });
  expect(await x.session.setPuzzlePolicy({ maxRating: 80, quoteCeiling: null })).toMatchObject({ status: 'observed', quoteCeiling: null });
  expect(x.calls).toHaveLength(0);
});

it('uses the configured ceiling for native procurement and validates a higher-price concept plan', async () => {
  const x = await missingFixture();
  const oldKey = [...x.data.keys()].find(key => key.includes(':quote:'));
  const record = x.data.get(oldKey); x.data.delete(oldKey);
  record.query.maxBuy = 5000; record.result.price = 4500;
  x.data.set(oldKey.replace('"maxBuy":null', '"maxBuy":5000'), record);
  await x.session.setPuzzlePolicy({ maxRating: 82, quoteCeiling: 5000 });
  expect(await x.fill()).toMatchObject({ status: 'concept-filled', saved: true, estimatedCost: 4500 });
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it.each([82, 83])('allows default-cap gold at %i only when at most 82', async rating => {
  const x = fixture({ gold: true }); x.state.playerFacts._rating = rating;
  for (const player of x.state.players) x.root.repositories.Item.club.items._collection[player.id] = x.root.factories.Item.createItem(player);
  expect((await x.fill()).status).toBe(rating === 82 ? 'filled' : 'blocked');
  if (rating === 83) expect(x.calls).toHaveLength(0);
});

it('solves recorded Marquee conditions and formation using synthetic inventory through the complete native save path', async () => {
  const x = fixture({ marquee: true });
  const result = await x.fill();
  expect(result, JSON.stringify(result)).toMatchObject({ status: 'filled', setId: 19, challengeId: 43, submitted: false });
  const log = [...x.data.entries()].find(([key]) => key.startsWith('fcat-fc27-puzzle-last:'))[1];
  expect(log.plan.validation.requirementCount).toBe(5);
  expect(log.plan.validation.teamFacts.chemistry).toBeGreaterThanOrEqual(14);
  expect(x.calls.map(call => call.kind === 'request' ? call.method : call.kind)).toEqual(['squad', 'POST', 'squad', 'PUT', 'squad']);
});

it('clamps the saved Puzzle cap to the current FSU ceiling', async () => {
  const x = fixture({ gold: true });
  await x.session.setPuzzleMaxRating(90);
  x.root.info.set.goldenrange = 79;
  expect((await x.fill()).status).toBe('blocked'); expect(x.calls).toHaveLength(0);
  x.root.info.set.goldenrange = 83;
  expect((await x.fill()).status).toBe('filled');
  const log = [...x.data.entries()].find(([key]) => key.startsWith('fcat-fc27-puzzle-last:'))[1];
  expect(log.preview.policy.maxRating).toBe(83);
});

it('refuses corrupt saved settings without requesting inventory or silently defaulting', async () => {
  const x = fixture(); await x.session.setPuzzleMaxRating(74);
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-policy:'));
  x.data.set(key, { schema: 1, maxRating: '99' });
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_POLICY_INVALID' });
  expect(x.calls).toHaveLength(0);
});

it.each(['setting', 'fsu'])('stops before save when %s policy changes during exact validation', async source => {
  const x = fixture(); await x.session.setPuzzleMaxRating(74);
  const key = [...x.data.keys()].find(key => key.startsWith('fcat-fc27-puzzle-policy:'));
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'POST') {
      if (source === 'setting') x.data.set(key, { schema: 1, maxRating: 83 });
      else x.root.info.set.goldenrange = 82;
    }
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'blocked', reason: 'FC27_PUZZLE_FILL_INPUTS_CHANGED' });
  expect(x.calls.some(call => call.method === 'PUT')).toBe(false);
});

it.each(['layout', 'brick-item'])('refuses %s corruption in the pre-save server layout', async kind => {
  const x = fixture({ bricks: [0] });
  if (kind === 'layout') x.state.simpleBrickIndices = [1];
  else x.state.saved = Array.from({ length: 23 }, (_, index) => ({ index, itemData: { id: index === 0 ? 1 : 0 } }));
  expect((await x.fill()).status).toBe('blocked');
  expect(x.calls.some(call => call.method === 'PUT')).toBe(false);
});

it('retains recovery after a changed post-save brick layout and resolves only an exact readback', async () => {
  const x = fixture({ bricks: [0] });
  const push = x.calls.push.bind(x.calls);
  vi.spyOn(x.calls, 'push').mockImplementation(call => {
    if (call.method === 'PUT') x.state.simpleBrickIndices = [1];
    return push(call);
  });
  expect(await x.fill()).toMatchObject({ status: 'recovery-required', submitted: false });
  const next = x.restart();
  let pending = next.inspectRecovery(); await vi.runAllTimersAsync();
  expect((await pending).status).toBe('blocked');
  x.state.simpleBrickIndices = [0];
  pending = next.inspectRecovery(); await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ status: 'recoverable', outcome: 'saved' });
  pending = next.resolveRecovery(true); await vi.runAllTimersAsync();
  expect(await pending).toMatchObject({ status: 'resolved', saved: true, submitted: false });
  expect(x.challenge.squad._players.filter(slot => slot._item.id > 0)).toHaveLength(10);
  expect(x.challenge.onDataChange.notifications).toBe(1);
  expect(x.calls.filter(call => call.method === 'PUT')).toHaveLength(1);
});

it('does not request Club data or overwrite the occupied native squad on another click', async () => {
  const x = fixture(); x.challenge.squad._players[0]._item.id = 1;
  expect(await x.fill()).toMatchObject({ reason: 'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED', saved: false });
  expect(x.calls).toHaveLength(0);
});

it('persists both Puzzle optimization targets and rejects unknown targets', async () => {
  const x = fixture();
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ objective: 'material-value' });
  expect(await x.session.setPuzzlePolicy({ objective: 'material-value' })).toMatchObject({ status: 'observed', objective: 'material-value' });
  expect(await x.restart().inspectPuzzlePolicy()).toMatchObject({ objective: 'material-value', maxRating: 82 });
  expect(await x.session.setPuzzlePolicy({ objective: 'unknown' })).toMatchObject({ status: 'blocked' });
  expect(await x.session.inspectPuzzlePolicy()).toMatchObject({ objective: 'material-value' });
  expect(await x.session.setPuzzlePolicy({ objective: 'additional-coins' })).toMatchObject({ status: 'observed' });
});

it('fills a feasible zero-cash squad without market or valuation reads in minimum-purchase mode', async () => {
  const publicPrices = { load: vi.fn(async () => { throw Error('must not query'); }) };
  const x = fixture({ publicPrices });
  await x.session.setPuzzlePolicy({ objective: 'additional-coins' });
  const result = await x.fill();
  expect(result).toMatchObject({ status: 'filled', saved: true, objective: 'additional-coins' });
  expect(publicPrices.load).not.toHaveBeenCalled();
  expect(x.calls.some(call => ['buy', 'bid'].includes(call.kind))).toBe(false);
});

it('preserves explicitly saved cash-first settings and all limits on upgrade/restart', async () => {
  const x = fixture(), key = 'fcat-fc27-puzzle-policy:' + traditionalJournalScope(readFc27Context(x.root));
  const saved = { schema: 1, maxRating: 85, quoteCeiling: 750, queriesNumber: 3, objective: 'additional-coins' };
  x.data.set(key, structuredClone(saved));
  expect(await x.restart().inspectPuzzlePolicy()).toMatchObject({ maxRating: 85, quoteCeiling: 750, queriesNumber: 3, objective: 'additional-coins' });
  expect(x.data.get(key)).toEqual(saved); expect(x.calls).toHaveLength(0);
});
it('uses the new objective for legacy settings without an objective and preserves their limits', async () => {
  const x = fixture(), key = 'fcat-fc27-puzzle-policy:' + traditionalJournalScope(readFc27Context(x.root));
  const saved = { schema: 1, maxRating: 80, quoteCeiling: 500, queriesNumber: 4 }; x.data.set(key, structuredClone(saved));
  expect(await x.restart().inspectPuzzlePolicy()).toMatchObject({ maxRating: 80, quoteCeiling: 500, queriesNumber: 4, objective: 'material-value' });
  expect(x.data.get(key)).toEqual(saved); expect(x.calls).toHaveLength(0);
});
