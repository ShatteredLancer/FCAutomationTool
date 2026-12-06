import { expect, it, vi } from 'vitest';
import { puzzleFillFixture } from '../helpers/fc27-puzzle-fill-fixture.js';
import { marketRow } from '../helpers/fc27-market-fixture.js';
import { createFc27PuzzleProcurementSession } from '../../src/fc27/puzzle-procurement-session.js';
import { parseFc27SbcRequirements, matchFc27SbcRequirements } from '../../src/fc27/sbc-requirements.js';
import { formatFc27PuzzleNativeResult } from '../../src/adapters/browser/fc27-puzzle-native-button.js';

// Public 242/329 rules and screenshot formation. All cards, club links and prices are synthetic.
it.each([true, false])('targets the same-club shortage with the last page (club supplies the cards: %s)', async supplied => {
  const input = puzzleFillFixture();
  const positions = [0, 3, 5, 5, 7, 14, 14, 14, 18, 25, 25];
  Object.assign(input.challenge, { setId: 242, id: 329, formation: { id: 1, positions },
    rawRequirements: [marketRow(6, 4), marketRow(8, 3), marketRow(17, 2, 1), marketRow(3, 1), marketRow(35, 16)] });
  input.policy.maxRating = 82;
  input.clubLinks.links = [[91, 90]];
  const card = (i, teamId, leagueId, rating) => ({ ...input.catalog.entries[0], definitionId: 1000 + i,
    nationId: 155, leagueId, teamId, rating, positions: [positions[i]] });
  const bronze = [card(0, 90, 1, 60), ...[4, 5, 6, 7, 8, 9].map(i => card(i, i, 2 + i % 2, 60))];
  const silver = [card(1, 91, 2, 70), ...[31, 32].map(teamId => ({ ...card(4, teamId, 3, 70), definitionId: 2000 + teamId }))];
  const gold = { ...input.inventory.items[0], ...card(10, 10, 3, 75) };
  input.inventory.items = [gold];
  const fill = [card(2, 90, 1, 60), card(3, 90, 1, 60)];
  const readCatalogPage = vi.fn(async query => ({ status: 'observed', season: '27', source: 'ea-defid',
    query, observedAt: input.now, entries: query.team === 90 ? [bronze[0], ...(supplied ? fill : [])]
      : query.team || query.nation || query.league ? [] : query.level === 'bronze' ? bronze : silver }));
  const memory = new Map();
  const session = createFc27PuzzleProcurementSession({
    createTransport: async () => ({ readCatalogPage }), now: () => input.now,
    get: async (key, fallback) => memory.get(key) ?? fallback, set: async (key, value) => memory.set(key, value),
    loadPublicPrices: async ids => ({ policy: { source: 'futbin' }, references: Object.fromEntries(ids.map(definitionId =>
      [definitionId, { definitionId, season: '27', platform: 'pc', quotes: Object.fromEntries(['futbin', 'futgg'].map(source =>
        [source, { schema: 2, source, definitionId, season: '27', platform: 'pc', price: definitionId === gold.definitionId ? 150 : 200,
          fetchedAt: input.now, expiresAt: input.now + 300000, sourceUpdatedAt: null, error: null }])) }])) }),
  });
  const result = await session.plan(input, { adaptiveSearch: true, optimizeMaterialValue: true });
  expect(readCatalogPage.mock.calls.map(([query]) => query), result.reason).toEqual([
    { start: 0, count: 20, level: 'bronze' }, { start: 0, count: 20, level: 'silver' },
    { start: 0, count: 20, level: 'bronze', team: 90 },
  ]);
  if (!supplied) {
    expect(result.status).toBe('blocked');
    expect(result.diagnostics.clubShortage).toEqual({ required: 4, available: 2 });
    expect(formatFc27PuzzleNativeResult({ reason: 'SAFE_MATERIAL_SHORTAGE', purchaseSuggestion: result }))
      .toContain('同一俱乐部最多凑齐 2 人，题目要求 4 人');
    return;
  }
  expect(result.status, result.reason).toBe('suggested');
  const plan = result.plans[0], squad = Array(11).fill(null);
  expect(plan.selectedOwned.map(ref => ref.id)).toEqual([gold.id]);
  for (const ref of plan.selectedOwned) squad[ref.slot] = gold;
  for (const ref of plan.purchases) squad[ref.slot] = ref;
  expect(new Set(squad.map(row => row.definitionId)).size).toBe(11);
  expect(plan.purchaseCount).toBe(10);
  const facts = input.evaluateSquad(squad);
  expect(matchFc27SbcRequirements({ requirements: parseFc27SbcRequirements(input.challenge.rawRequirements, 11).rules,
    squad, chemistry: facts.chemistry, teamRating: facts.teamRating, clubLinks: input.clubLinks }).status).toBe('satisfied');
});
