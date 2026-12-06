import { ownData } from '../../fc27/prelaunch-contract.js';
import { readFc27Context, snapshotFc27ClubPlayer, isFc27PlayerItem } from './fc27-local-read.js';
import { normalizeStreamlinedChallenge, normalizeStreamlinedItem, integer, fail, same } from '../../streamlined/contract.js';
import { createStreamlinedEligibility } from '../../streamlined/eligibility.js';
import { readFc27StreamlinedProtection } from './fc27-protection-read.js';

const at = (root, path) => path.split('.').reduce((v, key) => ownData(v, key), root);
function values(input, limit) {
  for (let i = 0; i < 3 && ownData(input, '_collection') !== undefined; i++) input = ownData(input, '_collection');
  if (!input || typeof input !== 'object') fail('COLLECTION_UNKNOWN');
  const keys = Object.getOwnPropertyNames(input).filter(key => key !== 'length');
  if (keys.length > limit) fail('COLLECTION_LIMIT');
  return keys.map(key => ownData(input, key));
}

export { readFc27StreamlinedProtection } from './fc27-protection-read.js';

export function assertFc27StreamlinedPolicy(root, expected, items = []) {
  const current = readFc27StreamlinedPolicy(root, expected.maxRating, expected.marketMaxRating);
  const { lockedItemIds: _locks, activeSquadId: _squad, activeSquadItemIds: _members, ...base } = current;
  const { lockedItemIds: _oldLocks, activeSquadId: _oldSquad, activeSquadItemIds: _oldMembers, ...frozen } = expected;
  // These identities are live protection evidence, not selection settings.
  // An unrelated lock/roster change must not invalidate the whole remainder;
  // every selected entity is still checked against the current lists below.
  if (!same(base, frozen)) {
    // Old journals remain frozen and readback stays available. The sole
    // migration exception adds current protection to old false/false plans;
    // it never restores their old permission to consume protected items.
    if (expected.protectFsuLockedPlayers !== false || expected.protectActiveSquad !== false
        || !same({ ...base, protectFsuLockedPlayers: false, protectActiveSquad: false }, frozen)) fail('POLICY_CHANGED');
  }
  const locked = new Set(current.lockedItemIds), active = new Set(current.activeSquadItemIds);
  if (items.some(item => item.source === 'inventory' && (locked.has(item.id) || active.has(item.id)))) fail('MATERIAL_CHANGED');
  return current;
}

// Observed One Click controller chain, independent of FSU/Futto hooks.
// No service method, navigation, selection or network call is made here.
export function locateFc27StreamlinedPage(root) {
  try {
    let controller = root.getAppMain().getRootViewController();
    for (let depth = 0; depth < 8 && controller; depth++) {
      if (typeof root.UTOneClickSBCWorkAreaSplitViewController === 'function'
          && controller instanceof root.UTOneClickSBCWorkAreaSplitViewController) {
        const work = ownData(controller, 'workAreaController'), vm = ownData(work, 'viewModel');
        const challenge = vm?.getChallenge?.(), set = vm?.getSet?.();
        if (challenge?.isOneClickChallenge?.() !== true || challenge.setId !== set?.id
            || !integer(challenge.id, 1) || !integer(set.id, 1)) return null;
        const anchor = work.getView?.()?.getRootElement?.();
        if (!anchor?.isConnected || anchor.ownerDocument !== root.document) return null;
        const page = { controller, vm, challenge, set, anchor, setId: set.id, challengeId: challenge.id };
        // A Set may contain several independent One Click challenges.  Keep
        // this metadata separate from the executable challenge contract: the
        // solver and journal must still bind to exactly one challengeId.
        try { page.setOverview = projectFc27StreamlinedSetOverview(page); } catch { page.setOverview = null; }
        return page;
      }
      controller = ownData(controller, 'currentController');
    }
  } catch { /* Native page not ready. */ }
  return null;
}

const text = value => typeof value === 'string' && value.length <= 160
  && !/[\u0000-\u001f]/.test(value) ? value : null;

function projectStreamlinedChild(challenge, setId, currentId) {
  const id = ownData(challenge, 'id');
  // Nested EA challenge VMs may omit setId; the parent collection establishes
  // scope. A present setId must still match the parent.
  const childSetId = ownData(challenge, 'setId');
  if (!integer(id, 1) || childSetId != null && childSetId !== setId) return null;
  const target = ownData(challenge, 'scoreRequirement');
  const submitted = ownData(challenge, 'submittedScore');
  const status = text(ownData(challenge, 'status')) ?? text(ownData(challenge, 'state'));
  const name = text(ownData(challenge, 'name')) ?? `Challenge ${id}`;
  const completed = status === 'COMPLETED' || status === 'COMPLETE'
    || integer(target, 1) && integer(submitted) && submitted >= target;
  return { id, setId, name, status, targetScore: integer(target, 1, 1e9) ? target : null,
    submittedScore: integer(submitted, 0, 1e9) ? submitted : null,
    remainingScore: integer(target, 1, 1e9) && integer(submitted, 0, 1e9)
      ? Math.max(0, target - submitted) : null,
    completed, current: id === currentId };
}

/**
 * Read-only parent Set projection for Streamlined SBC.
 *
 * This deliberately does not normalize children into executable challenges:
 * only the currently opened child has a verified One Click work area and
 * selection limit.  A missing/partial child collection is surfaced to the UI
 * instead of being guessed or merged into a parent score.
 */
export function projectFc27StreamlinedSetOverview(page) {
  const { set, challenge, setId } = page ?? {};
  if (!set || !challenge || !integer(setId, 1) || challenge.setId !== setId) return null;
  const declaredCount = ownData(set, 'challengesCount');
  const completedCount = ownData(set, 'challengesCompletedCount');
  const totalScore = ownData(set, 'totalSubmittedScore');
  let raw = [];
  const source = ownData(set, 'challenges') ?? ownData(set, '_challenges');
  if (source != null) {
    try { raw = values(source, 100); } catch { raw = []; }
  }
  const children = raw.map(row => projectStreamlinedChild(row, setId, challenge.id)).filter(Boolean);
  if (!children.some(row => row.id === challenge.id)) {
    const current = projectStreamlinedChild(challenge, setId, challenge.id);
    if (current) children.push(current);
  }
  children.sort((a, b) => a.id - b.id);
  const count = integer(declaredCount, 1, 100) ? declaredCount : children.length;
  return Object.freeze({ schema: 1, setId, name: text(ownData(set, 'name')) ?? `Set ${setId}`,
    challengesCount: count,
    challengesCompletedCount: integer(completedCount, 0, count) ? completedCount : null,
    totalSubmittedScore: integer(totalScore, 0, 1e9) ? totalScore : null,
    currentChallengeId: challenge.id, children,
    complete: integer(completedCount, 0, count) ? completedCount >= count : children.length > 0 && children.every(row => row.completed),
    completeList: children.length === count && children.length > 0 });
}

export function projectFc27StreamlinedChallenge(page, context) {
  const { challenge, set, vm } = page;
  if (challenge?.isOneClickChallenge?.() !== true || challenge.setId !== set?.id) fail('CONTRACT_UNVERIFIED');
  const eligibility = values(ownData(challenge, 'eligibilityRequirements'), 32).map(rule => {
    const pairs = ownData(ownData(rule, 'kvPairs'), '_collection');
    if (!pairs || typeof pairs !== 'object') fail('ELIGIBILITY_UNVERIFIED');
    return { count: ownData(rule, 'count'), scope: ownData(rule, 'scope'),
      pairs: Object.keys(pairs).map(key => ({ key: Number(key), values: ownData(pairs, key) })) };
  });
  return normalizeStreamlinedChallenge({ context, id: challenge.id, setId: set.id, isOneClick: true,
    name: challenge.name ?? set.name, status: challenge.status, scoreRequirement: challenge.scoreRequirement,
    submittedScore: challenge.submittedScore, selectionLimit: vm.getSelectionLimit(),
    eligibility, eligibilityOperation: challenge.eligibilityOperation,
    repeats: set.repeats, repeatabilityMode: set.repeatabilityMode, endTime: set.endTime });
}

// Fodder rO observation: pairs 41=attribute, 40=targets, 42=extra targets.
// Delegate semantics to EA's VO, including OR. Unknown structures stop.
export function createFc27StreamlinedMatcher(root, contract, entities) {
  const rules = contract.eligibility.map(rule => {
    const pairs = new Map(rule.pairs.map(p => [p.key, p.values]));
    if (rule.count !== -1 || rule.scope === -1 || pairs.get(41)?.length !== 1 || !pairs.has(40)
        || [...pairs.keys()].some(key => ![40, 41, 42].includes(key))
        || typeof root.UTEvolutionEligibilityVO !== 'function') fail('ELIGIBILITY_UNVERIFIED');
    const vo = new root.UTEvolutionEligibilityVO({ attribute: pairs.get(41)[0], scope: rule.scope,
      targets: [...pairs.get(40), ...(pairs.get(42) ?? [])] });
    if (vo.isValid !== true || typeof vo.meetsRequirements !== 'function') fail('ELIGIBILITY_UNVERIFIED');
    return vo;
  });
  return createStreamlinedEligibility({ rules, matcher: item => {
    const entity = entities.get(item.source === 'market' ? `market:${item.definitionId}` : item.id);
    if (!entity || entity.definitionId !== item.definitionId) return null;
    const matched = rules.map(vo => vo.meetsRequirements(entity));
    if (matched.some(v => typeof v !== 'boolean')) return null;
    return contract.eligibilityOperation === 'OR' ? matched.some(Boolean) : matched.every(Boolean);
  } });
}

export function projectFc27StreamlinedItem(item, root, pile, protection = readFc27StreamlinedProtection(root)) {
  const base = snapshotFc27ClubPlayer(item, root);
  // EA's UNSOLD Transfer section includes EXPIRED auctions; the shared Club
  // snapshot deliberately accepts only INACTIVE/free. Recognize only an owned,
  // bid-free, explicitly expired Transfer entity here, including the identical
  // projection used by materialization immediately before moving it to Club.
  const auction = ownData(item, '_auction'), expired = at(root, 'AuctionTradeStateEnum.EXPIRED');
  const expiredUnsold = pile === 'transfer' && base.state === 'free' && expired === 'expired'
    && ownData(auction, '_tradeState') === expired && ownData(auction, 'tradeOwner') === true
    && ownData(auction, 'currentBid') === 0;
  const staticData = ownData(item, '_staticData');
  const ownString = (object, key) => {
    const value = ownData(object, key);
    const text = typeof value === 'string' ? value.trim() : '';
    // EA uses `---` when a card has no known-as alias. It is a display
    // placeholder, not a player name; continue to the loaded full-name fields.
    return text && text !== '---' ? text : null;
  };
  // FC27 stores the display name on the static card payload. Keep this
  // projection read-only: no model getters or EA calls are invoked here.
  const name = ownString(item, 'displayName')
    ?? ownString(item, 'name')
    ?? ownString(staticData, 'knownAs')
    ?? ([ownString(staticData, 'firstName'), ownString(staticData, 'lastName')].filter(Boolean).join(' ') || null)
    ?? ownString(staticData, 'name')
    ?? ownString(item, 'lastName');
  // sbsScore is the native preview accessor, intentionally read (no rating formula).
  let points = null; try { points = item.sbsScore; } catch { /* Unknown remains null. */ }
  return normalizeStreamlinedItem({ ...base, activeTrade: expiredUnsold ? false : base.activeTrade,
    pile, points, scoreVerified: integer(points, 1),
    locked: protection.lockedItemIds.includes(base.id), activeSquad: protection.activeSquadItemIds.includes(base.id),
    protected: base.special !== false || base.evolution !== false || base.cosmetic !== false,
    duplicateId: ownData(item, 'duplicateId'), name, price: null, source: 'inventory' });
}

export async function reloadFc27StreamlinedInventory(root, check) {
  check();
  const events = root.events, base = root.info?.base;
  if (typeof events?.reloadPlayers !== 'function' || base?.initialized !== true) fail('INVENTORY_RELOAD_FAILED');
  // FSU coalesces concurrent loads. Let startup finish before requesting a
  // forced refresh, or a provisional startup result could stand in for it.
  try {
    if (base.reloadPlayersPromise) await base.reloadPlayersPromise;
    check();
    if (root.events !== events || root.info?.base !== base) fail('INVENTORY_RELOAD_FAILED');
    const ok = await events.reloadPlayers({ reason: 'streamlined-identity-conflict', forceReset: true, showLoader: false });
    if (ok !== true) fail('INVENTORY_RELOAD_FAILED');
  } catch {
    check();
    fail('INVENTORY_RELOAD_FAILED');
  }
  check();
}

export function readFc27StreamlinedInputs(root, settings = {}, freshClub) {
  const page = locateFc27StreamlinedPage(root);
  if (!page) fail('PAGE_UNAVAILABLE');
  const context = readFc27Context(root);
  const challenge = projectFc27StreamlinedChallenge(page, context);
  // Streamlined has no Puzzle 82 ceiling. Read the FSU protection state, then
  // apply the explicit Streamlined ceiling; FSU's range still protects stock.
  const policy = readFc27StreamlinedPolicy(root, settings.maxRating ?? 99, settings.marketMaxRating ?? 99);
  const entities = new Map(), inventory = [];
  const sources = settings.sources ?? ['club', 'storage'];
  const allowedPiles = ['club', 'storage', 'unassigned', 'transfer'];
  const inventoryByPile = Object.fromEntries(allowedPiles.map(pile => [pile, 0]));
  const rawByPile = Object.fromEntries(allowedPiles.map(pile => [pile, 0]));
  const skippedNonPlayerByPile = Object.fromEntries(allowedPiles.map(pile => [pile, 0]));
  const inventoryTradeability = { tradeable: 0, untradeable: 0, unknown: 0 };
  for (const pile of sources) {
    if (!allowedPiles.includes(pile)) fail('PILE_UNVERIFIED');
    const repository = at(root, 'repositories.Item');
    const repo = at(root, `repositories.Item.${pile}`);
    let raw;
    try {
      const getter = pile === 'unassigned' ? repository?.getUnassignedItems
        : pile === 'transfer' ? repository?.getTransferItems : null;
      raw = pile === 'club' && freshClub !== undefined ? freshClub
        : typeof getter === 'function' ? getter.call(repository) : ownData(repo, 'items') ?? repo;
    } catch { fail('PILE_UNAVAILABLE'); }
    if (raw == null) { if (pile === 'storage') continue; fail('PILE_UNAVAILABLE'); }
    for (const item of values(raw, 20000)) {
      rawByPile[pile]++;
      if (!isFc27PlayerItem(item)) { skippedNonPlayerByPile[pile]++; continue; }
      const duplicate = entities.has(item.id);
      if (duplicate || !integer(ownData(item, 'id'), 1) || !integer(ownData(item, 'definitionId'), 1)) {
        const previous = duplicate ? inventory.find(row => row.id === item.id)?.pile : undefined;
        throw Object.assign(Error('FC27_STREAMLINED_IDENTITY_CONFLICT'), { inventoryConflict: {
          source: pile, phase: previous ?? pile, mismatch: duplicate ? 'duplicate-item' : 'invalid-identity' } });
      }
      const projected = projectFc27StreamlinedItem(item, root, pile, policy);
      if (!projected) fail('IDENTITY_CONFLICT');
      entities.set(item.id, item);
      inventory.push(projected);
      inventoryByPile[pile]++;
      if (projected.tradeable === true) inventoryTradeability.tradeable++;
      else if (projected.tradeable === false) inventoryTradeability.untradeable++;
      else inventoryTradeability.unknown++;
    }
  }
  const eligibility = createFc27StreamlinedMatcher(root, challenge, entities);
  const assertCurrent = () => {
    const current = locateFc27StreamlinedPage(root);
    if (!current || current.controller !== page.controller || !same(readFc27Context(root), context)
        || !same(projectFc27StreamlinedChallenge(current, context), challenge)
        || !same(readFc27StreamlinedPolicy(root, settings.maxRating ?? 99, settings.marketMaxRating ?? 99), policy)) fail('CONTEXT_CHANGED');
  };
  assertCurrent();
  return { context, challenge, policy, inventory, inventoryStats: {
      count: inventory.length, rawByPile, skippedNonPlayerByPile, byPile: inventoryByPile, tradeability: inventoryTradeability,
      sources: [...sources], transferSupported: sources.includes('transfer'), unassignedSupported: sources.includes('unassigned'),
    }, eligibility, assertCurrent,
    registerMarketEntity(item, entity) {
      assertCurrent();
      if (item?.source !== 'market' || entity?.definitionId !== item.definitionId || entity.concept !== true) fail('MARKET_IDENTITY_INVALID');
      entities.set(`market:${item.definitionId}`, entity);
    },
    // UI-only reference, never included in a plan/Journal or diagnostic export.
    resolveDisplayItem(ref) {
      assertCurrent();
      const key = ref?.source === 'market' ? `market:${ref.definitionId}` : ref?.id;
      const raw = entities.get(key);
      if (raw?.definitionId !== ref?.definitionId) return null;
      if (ref?.source === 'market') return raw?.concept === true ? raw : null;
      return raw?.concept === false ? raw : null;
    },
    // Repository presence is provisional, never proof of a fresh full inventory.
    inventoryComplete: false, priceRows: inventory.map(item => {
      const raw = entities.get(item.id);
      return { definitionId: item.definitionId, rating: item.rating, nationId: raw.nationId,
        leagueId: raw.leagueId, teamId: raw.teamId, preferredPosition: raw.preferredPosition };
    }) };
}

export function readFc27StreamlinedPolicy(root, maxRating = 99, marketMaxRating = undefined) {
  if (!integer(maxRating, 1, 99) || marketMaxRating !== undefined && !integer(marketMaxRating, 1, 99)) fail('POLICY_INVALID');
  const context = readFc27Context(root), base = at(root, 'info.base');
  const flags = ['untradeable', 'academy', 'league', 'firststorage'].map(key => at(root, `info.build.${key}`));
  const goldenMax = at(root, 'info.set.goldenrange'), leagues = at(root, 'info.set.shield_league');
  if (![27, '27'].includes(ownData(base, 'year')) || ownData(base, 'initialized') !== true
      || !['ready', 'finalizing', 'trusted-provisional', 'validating', 'validation-failed'].includes(at(base, 'clubCache.status'))) fail('FSU_NOT_READY');
  if (flags.some(v => typeof v !== 'boolean') || !integer(goldenMax, 75, 99)
      || !Array.isArray(leagues) || leagues.length > 200 || leagues.some(v => !integer(v, 1))) fail('POLICY_UNVERIFIED');
  return { schema: 1, context, reviewed: true,
    // Market demand uses the explicit Streamlined ceiling. Keep the FSU
    // range separately so expanding procurement never exposes protected stock.
    maxRating, ...(marketMaxRating !== undefined ? { marketMaxRating } : {}), onlyUntradeable: flags[0],
    protectFsuLockedPlayers: true, protectActiveSquad: true,
    storageFirst: flags[3], goldRange: [75, goldenMax], excludedLeagueIds: flags[2] ? [...leagues] : [],
    // Snapshot relevant upstream settings even where FCAT is stricter.
    fsuOnlyUntradeable: flags[0], fsuExcludeEvolution: flags[1], ...readFc27StreamlinedProtection(root) };
}

export function inspectFc27Streamlined(root) {
  try {
    const page = locateFc27StreamlinedPage(root);
    if (!page) fail('PAGE_UNAVAILABLE');
    const challenge = projectFc27StreamlinedChallenge(page, readFc27Context(root));
    const { context: _context, ...safe } = challenge;
    return { status: 'observed', challenge: safe, setOverview: page.setOverview ?? null, liveExecutionEnabled: false,
      pending: ['SUBMIT_RESPONSE', 'ALLOWED_PILES', 'OVERFLOW', 'REWARD', 'CROSS_BATCH'] };
  } catch (error) {
    return { status: 'blocked', reason: /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_READ_UNAVAILABLE', liveExecutionEnabled: false };
  }
}
