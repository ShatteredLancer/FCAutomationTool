import { createSeasonContext } from './prelaunch-contract.js';
import { FC27_TOTW_RARITY, isFc27TotwCard } from '../domain/player-rarity.js';

const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const identity = value => integer(value, 1, Number.MAX_SAFE_INTEGER);
const qualityOf = rating => rating < 65 ? 'bronze' : rating < 75 ? 'silver' : 'gold';
const qualityCounts = items => items.reduce((counts, item) => {
  const quality = Number.isSafeInteger(item?.rating) && item.rating >= 1 && item.rating <= 99
    ? qualityOf(item.rating) : 'unknown';
  counts[quality] = (counts[quality] ?? 0) + 1;
  return counts;
}, { bronze: 0, silver: 0, gold: 0, unknown: 0 });
const stop = reason => ({ status: 'blocked', reason, liveExecutionEnabled: false, selected: [] });

// Accept normalized, complete facts only. Passive samples and screenshot facts
// cannot supply identities, safety fields, or an authorization to use real cards.
export function collectSafeTraditionalCandidates(input) {
  return collectCandidates(input);
}

// Internal Puzzle client verifies the native rarity condition before requesting
// the single allowed exception. The ordinary entry point never passes it.
export function collectPuzzleCandidatePool({ context, challenge, inventory, policy } = {}, totwRequired = false) {
  if (challenge?.mechanism !== 'traditional-puzzle') return stop('CHALLENGE_UNVERIFIED');
  const required = challenge.slotCount - (challenge.brickIndices?.length ?? NaN);
  return collectCandidates({ context, inventory, policy, challenge: { ...challenge, mechanism: 'traditional',
    requirements: [{ kind: 'player-count', count: required }] } }, totwRequired === true);
}

function collectCandidates({ context, challenge, inventory, policy } = {}, totwRequired = false) {
  let scope;
  try { scope = createSeasonContext(context); } catch { return stop('CONTEXT_UNAVAILABLE'); }
  if (scope.season !== '27') return stop('UNSUPPORTED_SEASON');
  for (const input of [challenge, inventory, policy]) {
    let other;
    try { other = createSeasonContext(input?.context); } catch { return stop('CONTEXT_UNAVAILABLE'); }
    if (['season', 'accountScope', 'platform'].some(key => other[key] !== scope[key])) return stop('CONTEXT_MISMATCH');
  }
  if (challenge.schema !== 1 || challenge.mechanism !== 'traditional'
      || challenge.requirementsOperation !== 'AND'
      || !identity(challenge.setId) || !identity(challenge.id) || challenge.completed !== false) {
    return stop('CHALLENGE_UNVERIFIED');
  }
  if (!Array.isArray(challenge.requirements) || !challenge.requirements.length || challenge.requirements.length > 16) {
    return stop('REQUIREMENTS_UNAVAILABLE');
  }
  const countRules = challenge.requirements.filter(rule => rule?.kind === 'player-count');
  const required = countRules[0]?.count;
  if (countRules.length !== 1 || !integer(required, 1, 11)) return stop('PLAYER_COUNT_UNVERIFIED');
  let minRating = 1;
  let maxRating = 99;
  for (const rule of challenge.requirements) {
    if (!rule || !['player-count', 'player-min-overall', 'player-max-overall'].includes(rule.kind)
        || rule.count !== required || Object.keys(rule).some(key => !['kind', 'count', 'value'].includes(key))) {
      return stop('UNSUPPORTED_REQUIREMENT');
    }
    if (rule.kind === 'player-count') {
      if (rule.value !== undefined) return stop('UNSUPPORTED_REQUIREMENT');
    } else {
      if (!integer(rule.value, 1, 99)) return stop('UNSUPPORTED_REQUIREMENT');
      if (rule.kind === 'player-min-overall') minRating = Math.max(minRating, rule.value);
      else maxRating = Math.min(maxRating, rule.value);
    }
  }
  if (minRating > maxRating) return stop('CONTRADICTORY_REQUIREMENTS');
  const { slotCount, brickIndices } = challenge;
  if (!integer(slotCount, 1, 11) || !Array.isArray(brickIndices)
      || brickIndices.some(index => !integer(index, 0, slotCount - 1))
      || new Set(brickIndices).size !== brickIndices.length || slotCount - brickIndices.length !== required) {
    return stop('SLOT_LAYOUT_UNVERIFIED');
  }
  if (policy.schema !== 1 || policy.reviewed !== true || !integer(policy.maxRating, 1, 99)
      || ['onlyUntradeable', 'protectFsuLockedPlayers', 'protectActiveSquad', 'storageFirst']
        .some(key => typeof policy[key] !== 'boolean')
      || !Array.isArray(policy.goldRange) || policy.goldRange.length !== 2
      || policy.goldRange.some(value => !integer(value, 75, 99)) || policy.goldRange[0] > policy.goldRange[1]
      || !Array.isArray(policy.excludedLeagueIds) || policy.excludedLeagueIds.length > 200
      || policy.excludedLeagueIds.some(id => !identity(id))) return stop('PROTECTION_POLICY_UNVERIFIED');
  // Puzzle uses the verified native/FSU item-ID lists, not the Club cache's
  // unknown per-item flags. Traditional synthetic callers without lists keep
  // their existing explicit per-item protection contract.
  const lists = [policy.lockedItemIds, policy.activeSquadItemIds];
  if (lists.some(value => value !== undefined) && (lists.some(value => !Array.isArray(value) || value.length > 20000
      || value.some(id => !identity(id)) || new Set(value).size !== value.length)
      || policy.protectFsuLockedPlayers !== true || policy.protectActiveSquad !== true)) {
    return stop('PROTECTION_POLICY_UNVERIFIED');
  }
  const lockedIds = Array.isArray(policy.lockedItemIds) ? new Set(policy.lockedItemIds) : null;
  const activeIds = Array.isArray(policy.activeSquadItemIds) ? new Set(policy.activeSquadItemIds) : null;
  if (inventory.schema !== 1 || inventory.kind !== 'normalized-inventory'
      || !['ready', 'provisional'].includes(inventory.status)
      || !Array.isArray(inventory.items) || inventory.items.length > 20000) return stop('INVENTORY_UNVERIFIED');
  const seen = new Set();
  const candidates = [];
  let excluded = 0;
  const excludedByReason = {};
  const inventoryQualityCounts = { bronze: 0, silver: 0, gold: 0, unknown: 0 };
  const excludedQualityByReason = {};
  for (const item of inventory.items) {
    if (!item || !identity(item.id) || !identity(item.definitionId) || seen.has(item.id)) return stop('INVENTORY_IDENTITY_CONFLICT');
    seen.add(item.id);
    const itemQuality = Number.isSafeInteger(item.rating) && item.rating >= 1 && item.rating <= 99
      ? qualityOf(item.rating) : 'unknown';
    inventoryQualityCounts[itemQuality]++;
    const checks = [
      ['type-or-pile-unverified', item.type === 'player' && ['club', 'storage'].includes(item.pile)],
      ['rating-outside-range', integer(item.rating, minRating, Math.min(maxRating, policy.maxRating))],
      ['fsu-gold-range', item.rating < 75 || integer(item.rating, policy.goldRange[0], policy.goldRange[1])],
      ['special-or-unknown', totwRequired
        ? item.special === false && item.rarity !== FC27_TOTW_RARITY || isFc27TotwCard(item)
        : item.special === false],
      ['evolution-or-unknown', item.evolution === false],
      ['cosmetic-or-unknown', item.cosmetic === false],
      ['concept-or-unknown', item.concept === false],
      ['academy-or-unknown', item.academyEnrolled === false],
      ['active-trade-or-unknown', item.activeTrade === false],
      ['limited-use-or-unknown', item.limitedUse === false && item.loans === -1],
      ['protected-or-unknown', item.protected === false],
      ['tradeable-or-unknown', typeof item.tradeable === 'boolean' && (!policy.onlyUntradeable || item.tradeable === false)],
      ['league-excluded-or-unknown', identity(item.leagueId) && !policy.excludedLeagueIds.includes(item.leagueId)],
      ['locked-or-unknown', !policy.protectFsuLockedPlayers || (lockedIds
        ? !lockedIds.has(item.id) && item.locked !== true : item.locked === false)],
      ['active-squad-or-unknown', !policy.protectActiveSquad || (activeIds
        ? !activeIds.has(item.id) && item.activeSquad !== true : item.activeSquad === false)],
    ];
    // Count only the first rejection; overlapping guards must not inflate the excluded total.
    const rejection = checks.find(([, passed]) => !passed)?.[0];
    if (!rejection) candidates.push(item);
    else {
      excluded++;
      excludedByReason[rejection] = (excludedByReason[rejection] ?? 0) + 1;
      excludedQualityByReason[rejection] ??= { bronze: 0, silver: 0, gold: 0, unknown: 0 };
      excludedQualityByReason[rejection][itemQuality]++;
    }
  }
  candidates.sort((a, b) => (policy.storageFirst ? Number(b.pile === 'storage') - Number(a.pile === 'storage') : 0)
    || a.rating - b.rating || a.id - b.id);
  return { status: 'candidates', candidates, required, minRating, maxRating, excluded, excludedByReason,
    inventoryQualityCounts, excludedQualityByReason,
    qualityCounts: qualityCounts(candidates),
    qualityDefinitionCounts: Object.fromEntries(['bronze', 'silver', 'gold'].map(level => [level,
      new Set(candidates.filter(item => qualityOf(item.rating) === level).map(item => item.definitionId)).size])) };
}

// A partial daily roster is a reservation, not a squad or a permit. A real
// layout is required independently by the transaction before any save.
export function reserveDailyTiers({ context, inventory, policy, setId, id, bronze, silver }) {
  const required = bronze + silver;
  if (!integer(bronze,0,11) || !integer(silver,0,11) || !integer(required,1,11)) return stop('UNSUPPORTED_REQUIREMENT');
  const pool = collectSafeTraditionalCandidates({ context, inventory, policy, challenge:{
    schema:1, context, mechanism:'traditional', requirementsOperation:'AND', completed:false, setId, id,
    slotCount:required, brickIndices:[], requirements:[{kind:'player-count',count:required}]
  } });
  if (pool.status !== 'candidates') return pool;
  const selected = [], seen = new Set();
  // Prefer untradeables; preserve low rating / stable ID order within each group.
  for (const item of pool.candidates.sort((a,b)=>Number(a.tradeable)-Number(b.tradeable))) {
    if (item.pile !== 'club' || item.state !== 'free' || ![0,1].includes(item.rarity) || seen.has(item.definitionId)) continue;
    if (item.rating < 65 && bronze) bronze--;
    else if (item.rating >= 65 && item.rating < 75 && silver) silver--;
    else continue;
    seen.add(item.definitionId);
    selected.push(item);
    if (selected.length === required) return { status:'reserved', selected };
  }
  return { ...stop('SAFE_MATERIAL_SHORTAGE'), missing:{bronze,silver} };
}

export function previewTraditionalSquad(input = {}, { daily = false } = {}) {
  const { challenge: requested } = input;
  const rule = requested?.requirements?.[1];
  if (daily && rule?.kind === 'daily-tiers' && requested.requirements.length === 2) {
    if (rule.bronze + rule.silver !== requested.requirements[0]?.count) return stop('UNSUPPORTED_REQUIREMENT');
    const reserve = reserveDailyTiers({...input, setId:requested.setId, id:requested.id, bronze:rule.bronze, silver:rule.silver});
    if (reserve.status !== 'reserved') return reserve;
    input = { ...input, challenge:{...requested, requirements:requested.requirements.slice(0,1)},
      inventory:{...input.inventory,items:reserve.selected} };
  }
  const pool = collectSafeTraditionalCandidates(input);
  if (pool.status !== 'candidates') return pool;
  const { candidates, required, minRating, maxRating, excluded, excludedByReason } = pool;
  const { challenge, inventory } = input;
  const { slotCount, brickIndices } = challenge;
  const definitions = new Set();
  const selected = [];
  for (const item of candidates) {
    if (definitions.has(item.definitionId)) continue;
    definitions.add(item.definitionId);
    selected.push({ id: item.id, definitionId: item.definitionId, pile: item.pile, rating: item.rating });
    if (selected.length === required) break;
  }
  if (selected.length !== required) return { ...stop('SAFE_MATERIAL_SHORTAGE'), required,
    safeCandidates: candidates.length, uniqueDefinitions: definitions.size, excluded, excludedByReason,
    qualityCounts: pool.qualityCounts, qualityDefinitionCounts: pool.qualityDefinitionCounts };
  const slots = Array.from({ length: slotCount }, (_, index) => index).filter(index => !brickIndices.includes(index));
  return { status: 'preview', reason: 'READ_ONLY_PLAN', liveExecutionEnabled: false,
    setId: challenge.setId, challengeId: challenge.id, required, minRating, maxRating,
    selected: selected.map((item, index) => ({ ...item, slot: slots[index] })),
    safeCandidates: candidates.length, excluded, excludedByReason, inventoryStatus: inventory.status,
    qualityCounts: pool.qualityCounts, qualityDefinitionCounts: pool.qualityDefinitionCounts,
    selectedQualityCounts: qualityCounts(selected.map(item => inventory.items.find(candidate => candidate.id === item.id) ?? item)),
    pending: ['FC27_RUNTIME_CONTRACT', 'EXACT_ITEM_REVALIDATION', 'REWARD_IDENTITY', 'EXPLICIT_TRANSACTION_APPROVAL'] };
}
