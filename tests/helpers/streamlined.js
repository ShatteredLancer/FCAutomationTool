import fixture from '../fixtures/streamlined-83-upgrade.json';
import { normalizeStreamlinedChallenge, normalizeStreamlinedItem, streamlinedProgress } from '../../src/streamlined/contract.js';
import { normalizeStreamlinedContributionReply } from '../../src/streamlined/contribution.js';
import { createStreamlinedEligibility } from '../../src/streamlined/eligibility.js';
import { planStreamlined } from '../../src/streamlined/planner.js';
import { createStreamlinedPlan } from '../../src/streamlined/plan.js';

// Synthetic safety/price fields; these are not evidence of EA write contracts.
export const safeItem = overrides => normalizeStreamlinedItem({ id: 1, definitionId: 2, points: 20,
  scoreVerified: true, rating: 55, price: 200, pile: 'club', tradeable: false, special: false,
  concept: false, evolution: false, cosmetic: false, academyEnrolled: false, activeTrade: false,
  limitedUse: false, locked: false, activeSquad: false, protected: false, loans: -1, leagueId: 13, ...overrides });
export const challenge = overrides => normalizeStreamlinedChallenge({ ...fixture.challenge, context: fixture.context, ...overrides });
export const policy = { maxRating: 90, goldRange: [75, 99], excludedLeagueIds: [], onlyUntradeable: true,
  protectFsuLockedPlayers: false, protectActiveSquad: false, storageFirst: false };
export const eligibility = createStreamlinedEligibility({ rules: [] });
export const items = fixture.items.map(safeItem);

// A separate manual selection consumes the Club copies, then moves each
// matching Transfer copy to Club. Only the first set of IDs was submitted.
export async function seedTransferContribution(journal, target, { start = 20600, points = 5500 } = {}) {
  const child = { ...target, submittedScore: start, remainingScore: target.targetScore - start };
  const donors = Array.from({ length: 5 }, (_, i) => ({ ...safeItem({ id: 301 + i, definitionId: 501 + i, points }),
    replaceWith: safeItem({ id: 401 + i, definitionId: 501 + i, points, pile: 'transfer' }) }));
  const score = points * donors.length, submittedScore = start + score;
  const plan = createStreamlinedPlan({ context: child.context, challenge: child, policy, objective: 'inventory-first',
    result: { items: donors, batches: [donors], score, status: 'partial', progress: streamlinedProgress(child, score),
      materialValue: 200 * donors.length, purchaseCost: 0 } });
  const inner = await journal.begin(plan);
  const identity = { challengeId: child.id, setId: child.setId };
  const receipt = normalizeStreamlinedContributionReply({ success: true, status: 200, response: { ...identity, submittedScore } },
    { ...identity, previousScore: start, itemIds: donors.map(item => item.id) });
  Object.assign(inner.batches[0], { state: 'confirmed', startingScore: start, receipt, progressChanged: false, replacementsConfirmed: true });
  return journal.write(child.context, { ...inner, submittedScore }, inner.revision);
}

export function testPlan(overrides = {}) {
  const target = challenge({ scoreRequirement: 40, selectionLimit: 1 });
  const input = { challenge: target, policy, eligibility,
    inventory: [safeItem(), safeItem({ id: 3, definitionId: 4 })], ...overrides };
  return createStreamlinedPlan({ context: input.challenge.context, challenge: input.challenge, policy: input.policy,
    result: planStreamlined(input) });
}
