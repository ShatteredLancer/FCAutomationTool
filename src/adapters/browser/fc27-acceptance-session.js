import { puzzleReservationKey, readPuzzleReservations } from '../../fc27/puzzle-reservations.js';
import { readFc27Context } from '../ea/fc27-local-read.js';
import { ownData } from '../../fc27/prelaunch-contract.js';
import { inspectFc27ChallengeCatalog } from '../ea/fc27-challenge-catalog.js';
import { createFc27TraditionalProvider } from '../ea/fc27-traditional-provider.js';
import { executeDailySubmission } from './fc27-routine-submit.js';
import { openDailyReward } from '../ea/fc27-routine-reward.js';
import { createFc27TransactionPersistence } from './fc27-transaction-persistence.js';
import { createTraditionalTransaction } from '../../fc27/traditional-transaction.js';
import { traditionalJournalScope, isTerminalTraditionalJournal, assessTraditionalRecovery } from '../../fc27/traditional-journal.js';
import { inspectFc27VerifiedPuzzlePlan } from '../ea/fc27-puzzle-verify.js';
import { ensureFc27PuzzleInventory } from '../ea/fc27-puzzle-inventory.js';
import { inspectFc27PuzzlePlan, readFc27PuzzleClubLinks, readFc27PuzzleChemistry } from '../ea/fc27-puzzle-read.js';
import { readFc27PuzzlePage, readFc27PuzzlePageSnapshot, readFc27CurrentPuzzleChallenge } from '../ea/fc27-puzzle-page.js';
import { previewFc27PuzzleSquadCooperatively, selectedQualityCounts as countSelectedQualities } from '../../fc27/puzzle-preview.js';
import { DEFAULT_PUZZLE_MAX_RATING } from '../../fc27/puzzle-material-policy.js';
import { isFc27TotwRatingOnly, parseFc27SbcRequirements, requiresFc27SingleTotw } from '../../fc27/sbc-requirements.js';
import { readFc27PuzzlePolicy } from '../ea/fc27-fsu-read.js';
import { createFc27PuzzleFillPersistence } from '../../fc27/puzzle-fill-journal.js';
import { createFc27PuzzleFillTransaction } from '../../fc27/puzzle-fill-transaction.js';
import { createFc27PuzzleProcurementSession } from '../../fc27/puzzle-procurement-session.js';
import { DEFAULT_PUZZLE_QUOTE_CEILING, isPuzzleQuoteCeiling, DEFAULT_PUZZLE_OBJECTIVE, isPuzzleObjective } from '../../fc27/puzzle-procurement-policy.js';
import { createFc27MarketReadTransport, readFc27MarketPlayerName } from '../ea/fc27-market-read.js';
import { createFc27PuzzleConceptSession, fc27ConceptDraftKey, readFc27ConceptPending, readFc27ConceptReservation } from '../../fc27/puzzle-concept-session.js';
import { isFc27TotwConceptDraft } from '../../fc27/puzzle-concept-draft.js';
import { isFc27TotwCard } from '../../domain/player-rarity.js';
import { createFc27PuzzleBuySession, puzzleBuyKey, puzzleBuyPendingKey } from '../../fc27/puzzle-buy-session.js';
import { assertPuzzleBuyTargetAvailable } from '../../fc27/puzzle-buy-lifecycle.js';
import { maintainFc27PuzzlePurchases } from './fc27-puzzle-buy-lifecycle.js';
import { createFc27PuzzleBuyAdapter, readFc27PuzzleBuyPlan } from '../ea/fc27-puzzle-buy.js';
import { puzzleBuyMatchesSlots, puzzleBuyReplacementOnly } from '../../fc27/puzzle-buy-slots.js';
import { readFc27PurchasePageSlots } from '../ea/fc27-puzzle-page.js';
import { createFsuReferencePrice } from '../../fc27/fsu-reference-price.js';
import { createFc27FutbinHttp } from './fc27-futbin-http.js';
import { galleryPurchasePendingKey } from '../../gallery/purchase-session.js';
import { assertNoGalleryListingPending } from '../../gallery/bulk-list-session.js';
import { purchaseAttemptResults, purchaseRetryContext, validatePurchaseAttempts } from '../../fc27/purchase-attempts.js';
import { validatePurchasePriceApproval } from '../../fc27/purchase-price-approval.js';
import { transactionMethodEvidence } from '../../fc27/transaction-method-evidence.js';
import { comparePuzzlePlans } from '../../fc27/puzzle-plan-ranking.js';

const blocked = reason => ({ status: 'blocked', reason });
const safeReason = error => /^FC27_[A-Z0-9_]{1,100}$/.test(error?.message) ? error.message : 'FC27_ACCEPTANCE_UNCONFIRMED';
const puzzleInput = input => ({ context: input.context, challenge: input.challenge,
  inventory: input.inventory, policy: input.policy, clubLinks: input.clubLinks, chemistry: input.chemistry,
  squadEmpty: input.squadEmpty });

// Catalog reads are deliberately single shot per account/Set. The stored value
// contains only the reviewed, serializable challenge projection; it never
// contains EA entities, Club items, or request/response objects.
const puzzleCatalogCacheKey = (scope, setId, challengeId = 'all') => `fcat-fc27-puzzle-catalog:${scope}:${setId}:${challengeId}`;
const validReservationId = value => Number.isSafeInteger(value) && value > 0;
const writePuzzleReservations = async (get, set, scope, value) => {
  await set(puzzleReservationKey(scope), structuredClone(value));
  if (JSON.stringify(await get(puzzleReservationKey(scope), null)) !== JSON.stringify(value)) {
    throw new Error('FC27_PUZZLE_RESERVATION_UNVERIFIED');
  }
};
const cacheCatalogProjection = (catalog, scope, setId, reasonOverride = undefined) => ({
  schema: 1, scope, setId, challengeId: null, attemptedAt: Date.now(),
  result: structuredClone({
    status: catalog?.status, reason: reasonOverride ?? catalog?.reason, httpStatus: catalog?.httpStatus,
    liveExecutionEnabled: false, setId: catalog?.setId ?? setId, setName: catalog?.setName,
    setRewards: catalog?.setRewards, challengeRewardsSource: catalog?.challengeRewardsSource,
    rewardIdentityVerified: catalog?.rewardIdentityVerified,
    challenges: Array.isArray(catalog?.challenges) ? catalog.challenges
      .map(challenge => ({ id: challenge.id, setId: challenge.setId, name: challenge.name,
        status: challenge.status, type: challenge.type, eligibilityOperation: challenge.eligibilityOperation,
        requirements: challenge.requirements, rewards: challenge.rewards })) : [],
  }),
});
const readCachedCatalog = async (gmGetValue, scope, setId, challengeId = undefined) => {
  try {
    // Challenge id is intentionally ignored for storage. EA returns a complete
    // Set catalog and the one durable record is shared by every Challenge.
    const cached = await gmGetValue(puzzleCatalogCacheKey(scope, setId), null);
    if (!cached) return null;
    if (cached.schema !== 1 || cached.scope !== scope || cached.setId !== setId
        || cached.challengeId !== null
        || !cached.result || cached.result.setId !== setId || !Number.isSafeInteger(cached.attemptedAt)
        || !['observed', 'blocked'].includes(cached.result.status)
        || !Array.isArray(cached.result.challenges)) {
      return { status: 'blocked', reason: 'FC27_CATALOG_CACHE_UNVERIFIED', liveExecutionEnabled: false, setId };
    }
    return structuredClone(cached.result);
  } catch {
    // A storage read failure must not turn a recorded/unknown attempt into a
    // fresh EA request. Fail closed until the user explicitly clears the
    // scoped record.
    return { status: 'blocked', reason: 'FC27_CATALOG_CACHE_UNVERIFIED', liveExecutionEnabled: false, setId };
  }
};

// Kept in the userscript sandbox. No page-global command, permit or GM bridge.
export function createFc27AcceptanceSession({ root, gmGetValue, gmSetValue, gmListValues = null, gmRequest, lockManager, diagnosticLog, publicPrices = null, liveEnabled = false }) {
  const context = readFc27Context(root);
  const scope = traditionalJournalScope(context);
  const referencePrice = createFsuReferencePrice({ season: context.season, platform: context.platform,
    get: gmGetValue, set: gmSetValue, request: createFc27FutbinHttp(gmRequest) });
  const persistence = createFc27TransactionPersistence({ context, gmGetValue, gmSetValue, lockManager });
  const puzzlePersistence = createFc27PuzzleFillPersistence({ context, gmGetValue, gmSetValue,
    lock: persistence.lock, lockScope: scope });
  let prepared = null;
  let preparedPuzzle = null;
  let recovery = null;
  let armed = false;
  let busy = false;
  const catalogMemo = new Map();
  const puzzlePolicyKey = `fcat-fc27-puzzle-policy:${scope}`;
  const procurement = createFc27PuzzleProcurementSession({ createTransport: options => createFc27MarketReadTransport(root, options),
    loadPublicPrices: publicPrices ? (ids, options) => publicPrices.load(ids, options) : null,
    loadRatedFodder: typeof publicPrices?.puzzleRatedFodder === 'function' ? (ratings, options) => publicPrices.puzzleRatedFodder(ratings, options) : null,
    loadCachedPrices: typeof publicPrices?.cachedEstimates === 'function' ? (ids, options) => publicPrices.cachedEstimates(ids, options) : null,
    list: gmListValues, get: gmGetValue, set: gmSetValue });
  const readPuzzleSettings = async () => {
    const value = await gmGetValue(puzzlePolicyKey, null);
    if (value === null) return { maxRating: DEFAULT_PUZZLE_MAX_RATING, quoteCeiling: DEFAULT_PUZZLE_QUOTE_CEILING, queriesNumber: 5, objective: DEFAULT_PUZZLE_OBJECTIVE };
    if (value?.schema !== 1 || !Number.isSafeInteger(value.maxRating) || value.maxRating < 1 || value.maxRating > 99) {
      throw new Error('FC27_PUZZLE_POLICY_INVALID');
    }
    const quoteCeiling = Object.hasOwn(value, 'quoteCeiling') ? value.quoteCeiling : DEFAULT_PUZZLE_QUOTE_CEILING;
    if (!isPuzzleQuoteCeiling(quoteCeiling)) throw new Error('FC27_PUZZLE_POLICY_INVALID');
    const queriesNumber = value.queriesNumber ?? 5;
    if (!Number.isSafeInteger(queriesNumber) || queriesNumber < 1) throw new Error('FC27_PUZZLE_POLICY_INVALID');
    const objective = value.objective ?? DEFAULT_PUZZLE_OBJECTIVE;
    if (!isPuzzleObjective(objective)) throw new Error('FC27_PUZZLE_POLICY_INVALID');
    return { maxRating: value.maxRating, quoteCeiling, queriesNumber, objective };
  };
  const readPuzzleMaxRating = async () => (await readPuzzleSettings()).maxRating;
  const reservationSnapshot = async () => {
    const value = await readPuzzleReservations(gmGetValue, scope);
    const itemIds = new Set(); const definitionIds = new Set();
    for (const target of value.targets) for (const ref of target.itemRefs) {
      itemIds.add(ref.id); definitionIds.add(ref.definitionId);
    }
    return { value, itemIds, definitionIds };
  };
  const readCachedChallengeIds = setId => {
    try {
      const repository = ownData(ownData(root, 'services'), 'SBC')?.repository;
      const sets = ownData(repository, 'sets');
      const collection = ownData(sets, '_collection') ?? sets;
      const set = ownData(collection, String(setId));
      const challenges = ownData(set, 'challenges') ?? ownData(set, '_challenges');
      const entries = ownData(challenges, '_collection') ?? challenges;
      if (!entries || typeof entries !== 'object') return [];
      const keys = Object.getOwnPropertyNames(entries).filter(key => key !== 'length');
      if (keys.length > 50) return [];
      const ids = keys.map(key => ownData(entries, key)?.id).filter(id => Number.isSafeInteger(id) && id > 0);
      return [...new Set(ids)];
    } catch { return []; }
  };
  const migratePuzzleReservations = async (setId, challengeId) => {
    const current = await readPuzzleReservations(gmGetValue, scope);
    const targets = [...current.targets]; let changed = false;
    for (const candidate of readCachedChallengeIds(setId)) {
      if (candidate === challengeId || targets.some(entry => entry.setId === setId && entry.challengeId === candidate)) continue;
      const refs = await readFc27ConceptReservation(gmGetValue, scope, { setId, challengeId: candidate }, context);
      if (!refs?.length) continue;
      targets.push({ setId, challengeId: candidate, itemRefs: refs }); changed = true;
    }
    if (changed) await writePuzzleReservations(gmGetValue, gmSetValue, scope, { schema: 1, targets });
    return reservationSnapshot();
  };
  const rememberPuzzleReservations = async (target, refs) => {
    const current = await readPuzzleReservations(gmGetValue, scope);
    const safeRefs = (Array.isArray(refs) ? refs : []).filter(ref => validReservationId(ref?.id)
      && validReservationId(ref?.definitionId)).map(ref => ({ id: ref.id, definitionId: ref.definitionId }));
    if (!safeRefs.length) return;
    const targets = current.targets.filter(entry => entry.setId !== target.setId || entry.challengeId !== target.challengeId);
    targets.push({ setId: target.setId, challengeId: target.challengeId, itemRefs: safeRefs.slice(0, 11) });
    await writePuzzleReservations(gmGetValue, gmSetValue, scope, { schema: 1, targets });
  };
  const releasePuzzleReservations = async target => {
    const current = await readPuzzleReservations(gmGetValue, scope);
    const previous = current.targets.find(entry => entry.setId === target.setId && entry.challengeId === target.challengeId);
    if (previous?.itemRefs.length === 0) return;
    if (!previous && !await readFc27ConceptReservation(gmGetValue, scope, target, context)) return;
    const targets = current.targets.filter(entry => entry.setId !== target.setId || entry.challengeId !== target.challengeId);
    // Empty refs are a durable release marker, not a new reservation. Deleting
    // the target let legacy-draft backfill resurrect its old cards on the next
    // sibling Challenge. A later confirmed save replaces this marker normally.
    targets.push({ ...target, itemRefs: [] });
    await writePuzzleReservations(gmGetValue, gmSetValue, scope, { schema: 1, targets });
  };
  const invalidate = () => {
    prepared?.adapter.cancel(); prepared = null;
    preparedPuzzle?.adapter.cancel(); preparedPuzzle = null;
  };
  const traditionalExclusive = (requestedScope, task) => persistence.exclusive(requestedScope, async () => {
    await assertNoGalleryListingPending(gmGetValue, scope);
    if (await gmGetValue(galleryPurchasePendingKey(scope), null) !== null) throw new Error('FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED');
    return task();
  });
  // Capability is minted only on a reconciled submission. It cannot be
  // reconstructed from history, reused after a timeout or carried across reloads.
  const dailyPacks = new WeakMap();
  const unchanged = () => {
    if (JSON.stringify(context) !== JSON.stringify(readFc27Context(root))) throw new Error('FC27_TRANSACTION_CONTEXT_CHANGED');
  };
  const assertNoPuzzlePending = async target => {
    await assertNoGalleryListingPending(gmGetValue, scope);
    if (await gmGetValue(galleryPurchasePendingKey(scope), null) !== null) throw new Error('FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED');
    await assertPuzzleBuyTargetAvailable(gmGetValue, scope, target, context);
    if ((await puzzlePersistence.journal.read(scope, target))?.phase === 'save-pending') throw new Error('FC27_PUZZLE_FILL_RECOVERY_REQUIRED');
    if (await readFc27ConceptPending(gmGetValue, scope, target) !== null) throw new Error('FC27_CONCEPT_RECOVERY_REQUIRED');
  };
  const conceptSession = (assertTarget, expectedSettings = null) => createFc27PuzzleConceptSession({ scope, context,
    get: gmGetValue, set: gmSetValue, exclusive: persistence.exclusive, operationId: () => root.crypto.randomUUID(),
    assertCurrent: () => { unchanged(); assertTarget(); },
    checkOtherTransactions: async () => {
      if (await gmGetValue(galleryPurchasePendingKey(scope), null) !== null) return false;
      const other = await persistence.journal.read(scope);
      // Puzzle journals are isolated by Set/Challenge. A pending save for a
      // different target is deferred until that target is revisited; it must
      // not block a clearly separate current Challenge.
      return !other || isTerminalTraditionalJournal(other);
    },
    createProvider: () => createFc27TraditionalProvider(root, { canWrite: () => {
      unchanged(); assertTarget(); return liveEnabled === true && armed && persistence.inspect().active;
    } }),
    readCurrent: async (plan, { layoutOnly = false } = {}) => {
      unchanged(); assertTarget();
      if (expectedSettings && JSON.stringify(await readPuzzleSettings()) !== JSON.stringify(expectedSettings)) {
        throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
      }
      const target = { setId: plan.challenge.setId, challengeId: plan.challenge.id };
      const snapshot = readFc27PuzzlePageSnapshot(root, target);
      if (!snapshot || snapshot.challenge.status !== 'IN_PROGRESS' || snapshot.challenge.eligibilityOperation !== 'AND') {
        throw new Error('FC27_CONCEPT_INPUTS_CHANGED');
      }
      // Invalidating an old plan needs the exact current layout, not a valid
      // new material policy. A broken new policy must not revive the old plan.
      if (layoutOnly) return { squadEmpty: snapshot.layout.squadEmpty };
      const links = readFc27PuzzleClubLinks(root);
      return { context, challenge: { ...plan.challenge, rawRequirements: snapshot.challenge.requirements,
        formation: snapshot.layout.formation, brickIndices: snapshot.layout.simpleBrickIndices },
        policy: readFc27PuzzlePolicy(root, await readPuzzleMaxRating()), clubLinks: links,
        chemistry: plan.chemistry ? readFc27PuzzleChemistry(root, links) : plan.chemistry,
        squadEmpty: snapshot.layout.squadEmpty };
    },
  });
  const readPuzzleCatalog = async (setId, challengeId = undefined) => {
    if (!Number.isSafeInteger(setId) || setId <= 0) return { result: blocked('FC27_CATALOG_SET_UNVERIFIED'), source: 'none' };
    const memoKey = `${setId}:${challengeId ?? 'all'}`;
    if (catalogMemo.has(memoKey)) return { ...catalogMemo.get(memoKey), source: 'memoized' };
    // Every catalog request is keyed by Set. A Set response contains all
    // Challenges, so a later native click must reuse that same projection.
    let cached = await readCachedCatalog(gmGetValue, scope, setId);
    if (cached) {
      const value = { result: cached, source: 'cached' };
      catalogMemo.set(memoKey, value);
      return value;
    }
    // Serialize the marker, request, and final projection under the existing
    // account lock. A second tab therefore observes the marker/cache instead
    // of issuing a concurrent GET. Storage failure is fail-closed: without a
    // durable marker we cannot promise that the next click will be single-shot.
    const value = await persistence.exclusive(scope, async () => {
      const again = await readCachedCatalog(gmGetValue, scope, setId);
      if (again) return { result: again, source: 'cached' };
      try {
        await gmSetValue(puzzleCatalogCacheKey(scope, setId), cacheCatalogProjection(
          { status: 'blocked', reason: 'FC27_CATALOG_READ_IN_PROGRESS', setId }, scope, setId));
      } catch { throw new Error('FC27_CATALOG_CACHE_UNAVAILABLE'); }
      const observed = await inspectFc27ChallengeCatalog(root, { setId });
      try { await gmSetValue(puzzleCatalogCacheKey(scope, setId), cacheCatalogProjection(observed, scope, setId)); }
      catch { throw new Error('FC27_CATALOG_CACHE_UNAVAILABLE'); }
      return { result: observed, source: 'single-read' };
    });
    catalogMemo.set(memoKey, value);
    return value;
  };
  const provider = () => createFc27TraditionalProvider(root, { canWrite: () => {
    unchanged(); return liveEnabled === true && armed && persistence.inspect().active;
  } });
  const run = async (task, requestedTarget = null) => {
    if (busy) return blocked('FC27_ATTEMPT_BUSY');
    busy = true;
    try {
      unchanged();
      await maintainFc27PuzzlePurchases(root, { get: gmGetValue, set: gmSetValue, diagnosticLog, requestedTarget });
      unchanged(); return await task();
    }
    catch (error) { return blocked(safeReason(error)); }
    finally { busy = false; armed = false; }
  };
  const inspect = async () => persistence.exclusive(scope, async () => {
    recovery = null;
    const activePuzzle = readFc27PuzzlePage(root);
    const conceptPending = await readFc27ConceptPending(gmGetValue, scope, activePuzzle);
    if (conceptPending !== null) {
      const valid = [conceptPending?.setId, conceptPending?.challengeId].every(id => Number.isSafeInteger(id) && id > 0);
      return { status: 'blocked', kind: 'puzzle-concept', reason: 'FC27_CONCEPT_RECOVERY_REQUIRED',
        ...(valid ? { recoverySetId: conceptPending.setId, recoveryChallengeId: conceptPending.challengeId } : {}),
        submitted: false };
    }
    const puzzleRecords = activePuzzle ? [await puzzlePersistence.journal.read(scope, activePuzzle)].filter(Boolean)
      : await puzzlePersistence.journal.list(scope);
    const puzzleRecord = puzzleRecords.find(record => record.phase === 'save-pending') ?? null;
    if (puzzleRecord?.phase === 'save-pending') {
      const evidence = await observePuzzleRecovery(puzzleRecord);
      if (evidence) recovery = { kind: 'puzzle-fill', record: puzzleRecord, outcome: evidence };
      return { kind: 'puzzle-fill', status: recovery ? 'recoverable' : 'blocked',
        reason: recovery ? 'FC27_PUZZLE_RECOVERY_CONFIRMATION_REQUIRED' : 'FC27_PUZZLE_FILL_RECOVERY_REQUIRED',
        phase: puzzleRecord.phase, outcome: evidence, setId: puzzleRecord.setId,
        challengeId: puzzleRecord.challengeId, selectedCount: puzzleRecord.itemRefs.length, submitted: false };
    }
    const record = await persistence.journal.read(scope);
    recovery = null;
    if (!record || isTerminalTraditionalJournal(record)) return { status: 'idle', phase: record?.phase ?? null };
    const adapter = await provider();
    try {
      const evidence = await adapter.observeRecovery(record);
      const outcome = assessTraditionalRecovery(scope, record, evidence);
      if (['abandoned', 'completed'].includes(outcome)) recovery = { record, outcome };
      return { status: recovery ? 'recoverable' : 'blocked', reason: recovery ? 'FC27_RECOVERY_CONFIRMATION_REQUIRED' : 'FC27_RECOVERY_REQUIRED',
        phase: record.phase, outcome, submitted: record.submitted, setId: record.setId, challengeId: record.challengeId,
        selectedCount: record.itemRefs.length, presentCount: evidence.present.length, packCount: evidence.packCount };
    } finally { adapter.cancel(); }
  });
  const observePuzzleRecovery = async (record, { synchronize = false } = {}) => {
    const current = readFc27CurrentPuzzleChallenge(root, record);
    if (!current || current.status !== 'IN_PROGRESS') return null;
    const adapter = await provider();
    const plan = { kind: 'puzzle-fill-recovery', set: { id: record.setId }, challenge: { id: record.challengeId, setId: record.setId,
      brickIndices: record.schema === 2 ? record.brickIndices : [] },
      selected: record.itemRefs };
    try {
      const saved = await adapter.readSavedSquad(plan);
      if (saved.squadEmpty === true) {
        const current = await adapter.validateItems(plan);
        return current.items.length === record.itemRefs.length && record.itemRefs.every(ref => current.items.some(item =>
          item.id === ref.id && item.definitionId === ref.definitionId && item.pile === ref.pile)) ? 'empty' : null;
      }
      if (saved.items.length === record.itemRefs.length && record.itemRefs.every(ref => saved.items.some(item =>
        item.id === ref.id && item.definitionId === ref.definitionId && item.pile === ref.pile && item.slot === ref.slot))) {
        if (synchronize && (await adapter.syncSavedSquad(plan))?.status !== 'synchronized') return null;
        return 'saved';
      }
      return null;
    } finally { adapter.cancel(); }
  };
  const preparePuzzle = async ({ setId, challengeId } = {}, assertTarget = () => true, progress = () => {}, nativeOnly = false, inventoryEvidence = {}) => {
      invalidate();
      assertTarget();
      let expectedClubCount;
      const available = await persistence.exclusive(scope, async () => {
        const record = await persistence.journal.read(scope);
        if (record && !isTerminalTraditionalJournal(record)) throw new Error('FC27_RECOVERY_REQUIRED');
        if ((await puzzlePersistence.journal.read(scope, { setId, challengeId }))?.phase === 'save-pending') throw new Error('FC27_PUZZLE_FILL_RECOVERY_REQUIRED');
        if (Number.isSafeInteger(challengeId) && await readFc27ConceptPending(gmGetValue, scope, { setId, challengeId }) !== null) throw new Error('FC27_CONCEPT_RECOVERY_REQUIRED');
        if (nativeOnly) {
          const target = { setId, challengeId };
          const before = readFc27PuzzlePageSnapshot(root, target);
          if (before?.challenge.status === 'IN_PROGRESS' && before.layout.squadEmpty === true) {
            const check = () => {
              assertTarget(); unchanged();
              const latest = readFc27PuzzlePageSnapshot(root, target);
              if (!latest || latest.challenge.status !== 'IN_PROGRESS') throw Error('FC27_PUZZLE_FILL_TARGET_CHANGED');
              if (!latest.layout.squadEmpty) throw Error('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
              if (JSON.stringify(latest.challenge.requirements) !== JSON.stringify(before.challenge.requirements)
                  || JSON.stringify(latest.layout) !== JSON.stringify(before.layout)) throw Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
            };
            expectedClubCount = await ensureFc27PuzzleInventory(root, { check, progress, evidence: inventoryEvidence });
          }
        }
        return true;
      });
      if (available !== true) return blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
      assertTarget(); unchanged();
      // The native SBC detail panel already owns the exact Challenge and its
      // current squad. Reuse that local projection for the one-click action;
      // a second Set catalog GET is both redundant and prone to EA 429.
      const pageSnapshot = nativeOnly ? readFc27PuzzlePageSnapshot(root, { setId, challengeId }) : null;
      if (nativeOnly && !pageSnapshot) return blocked('FC27_PUZZLE_FILL_TARGET_CHANGED');
      if (nativeOnly && pageSnapshot.challenge.status === 'IN_PROGRESS' && pageSnapshot.layout.squadEmpty !== true) {
        return { ...blocked('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED'), saved: false, submitted: false };
      }
      // Backfill reservations from terminal concept drafts written before the
      // reservation index existed. This is local GM storage only; malformed or
      // account-mismatched drafts are ignored and no EA request is added.
      const reservations = await migratePuzzleReservations(setId, challengeId);
      // An explicitly empty current Challenge means the user cleared that
      // target. Release only its own reservation; other saved Challenges stay
      // protected across the continuous run.
      if (nativeOnly && pageSnapshot?.layout?.squadEmpty === true) {
        await releasePuzzleReservations({ setId, challengeId });
        reservations.value.targets = reservations.value.targets.filter(entry =>
          entry.setId !== setId || entry.challengeId !== challengeId);
        reservations.itemIds.clear(); reservations.definitionIds.clear();
        for (const entry of reservations.value.targets) for (const ref of entry.itemRefs) {
          reservations.itemIds.add(ref.id); reservations.definitionIds.add(ref.definitionId);
        }
      }
      const catalogRead = pageSnapshot
        ? { source: 'native-page', result: { status: 'observed', reason: 'FC27_NATIVE_PUZZLE_READ',
          liveExecutionEnabled: false, setId, challenges: [pageSnapshot.challenge] } }
        : await readPuzzleCatalog(setId, challengeId);
      const catalog = catalogRead.result;
      if (catalog.status !== 'observed') return { ...catalog, catalogSource: catalogRead.source };
      // A native click is bound to the Challenge visible beside the button.
      // A completed page stays bound to that target; do not pick another
      // IN_PROGRESS Challenge from the catalog.
      if (nativeOnly && pageSnapshot.challenge.status !== 'IN_PROGRESS') {
        return blocked(pageSnapshot.challenge.status === 'COMPLETED'
          ? 'FC27_PUZZLE_CHALLENGE_COMPLETED' : 'FC27_PUZZLE_CHALLENGE_NOT_IN_PROGRESS');
      }
      const candidates = catalog.challenges.filter(challenge => challenge.status === 'IN_PROGRESS'
        && challenge.eligibilityOperation === 'AND' && (challengeId === undefined || challenge.id === challengeId));
      if (candidates.length !== 1) return blocked('FC27_PUZZLE_CHALLENGE_AMBIGUOUS');
      let privateData = null;
      const purchaseSettings = await readPuzzleSettings();
      const requestedMaxRating = purchaseSettings.maxRating;
      const excludedItemIds = pageSnapshot?.layout?.squadEmpty === true ? [...reservations.itemIds] : [];
      const excludedDefinitionIds = pageSnapshot?.layout?.squadEmpty === true ? [...reservations.definitionIds] : [];
      const puzzleOptions = { setId, challengeId: candidates[0].id, maxRating: requestedMaxRating,
        catalog, layout: pageSnapshot?.layout, excludedItemIds, excludedDefinitionIds, expectedClubCount };
      const report = nativeOnly ? await inspectFc27PuzzlePlan(root, puzzleOptions, async inputs => {
        let preview = await previewFc27PuzzleSquadCooperatively({ ...inputs,
          onProgress: value => progress({ ...value, stage: 'planning' }) }, { assertCurrent: () => { assertTarget(); unchanged(); } });
        privateData = { inputs, preview };
        // Keep an eligible owned TOTW first. Only an explicit missing-TOTW
        // result can add a replacement TOTW, with normal fillers if needed.
        const rules = parseFc27SbcRequirements(inputs.challenge.rawRequirements,
          inputs.challenge.slotCount - inputs.challenge.brickIndices.length).rules;
        const totw = requiresFc27SingleTotw(rules);
        const keepOwnedTotw = totw && ['SAFE_MATERIAL_SHORTAGE', 'FC27_PUZZLE_NO_PLAN_FOUND', 'FC27_PUZZLE_CONSTRAINT_SHORTAGE'].includes(preview.reason);
        const assertPlanningCurrent = () => {
          assertTarget(); unchanged();
          const latest = readFc27PuzzlePageSnapshot(root, { setId, challengeId: candidates[0].id });
          if (!latest?.layout?.squadEmpty || JSON.stringify(latest.challenge.requirements) !== JSON.stringify(inputs.challenge.rawRequirements)
              || JSON.stringify(readFc27PuzzlePolicy(root, requestedMaxRating)) !== JSON.stringify(inputs.policy)) {
            throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
          }
        };
        if (totw && preview.status === 'preview' && inputs.squadEmpty === true && purchaseSettings.objective === 'material-value'
            && typeof publicPrices?.load === 'function' && isFc27TotwRatingOnly(rules)
            && rules.every(rule => ['totw', 'min-team-rating'].includes(rule.kind))) {
          progress('procurement');
          const optimized = await persistence.exclusive(scope, () => procurement.optimizeOwned(inputs, preview, {
            assertCurrent: assertPlanningCurrent, onProgress: value => progress({ ...value, stage: 'procurement' }),
          }));
          privateData.preview = optimized ?? { ...preview, valueReason: 'FC27_EXCLUSIVE_ACCESS_UNAVAILABLE' };
          return privateData.preview;
        }
        if (totw && !keepOwnedTotw && preview.reason !== 'FC27_PUZZLE_TOTW_REQUIRED') return preview;
        // Without a valuation source, an already legal owned lineup cannot
        // be cost-compared. Do not add catalogue reads just for that attempt.
        // The result keeps its explicit incomplete-value notice.
        const compareOwnedCost = purchaseSettings.objective === 'material-value'
          && preview.status === 'preview' && typeof publicPrices?.load === 'function';
        if (inputs.squadEmpty === true && (totw || compareOwnedCost || ['SAFE_MATERIAL_SHORTAGE', 'FC27_PUZZLE_CONSTRAINT_SHORTAGE',
          'FC27_PUZZLE_SEARCH_LIMIT', 'FC27_PUZZLE_NO_PLAN_FOUND'].includes(preview.reason))) {
          progress('procurement');
          const purchaseSuggestion = await persistence.exclusive(scope, () => procurement.plan(inputs, { quoteCeiling: purchaseSettings.quoteCeiling, adaptiveSearch: true,
            ...(totw ? { keepOwnedTotw, totwBudget: root.services.User.getUser?.()?.getCurrency?.(root.GameCurrency?.COINS)?.amount,
              excludedTotwDefinitions: excludedDefinitionIds } : {}),
            optimizeMaterialValue: purchaseSettings.objective === 'material-value',
            materialCeiling: Number.isSafeInteger(preview.materialValue) ? preview.materialValue : null,
            ownedIncumbent: compareOwnedCost ? preview : null,
            onProgress: value => progress({ ...value, stage: 'procurement' }), assertCurrent: assertPlanningCurrent,
          })) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
          // Keep market-search evidence even when the owned baseline wins.
          // Previously this early return hid all catalog queries and failures.
          privateData.procurementSummary = { status: purchaseSuggestion.status, reason: purchaseSuggestion.reason,
            requests: purchaseSuggestion.requests, cacheHits: purchaseSuggestion.cacheHits,
            diagnostics: { ...purchaseSuggestion.diagnostics } };
          const best = purchaseSuggestion.plans?.[0];
          try {
            if (best) Object.assign(privateData.procurementSummary, {
              purchaseCount: best.purchaseCount, ownedCount: best.selectedOwned?.length,
              estimatedCost: best.estimatedCost, materialValue: best.materialValue ?? null,
              inventoryValue: best.inventoryValue ?? null, valueReason: best.valueReason });
          } catch { /* Optional diagnostics cannot change the selected squad. */ }
          const valueScope = {
            valueCoverageComplete: purchaseSuggestion.diagnostics?.scopeTruncated !== true,
            ...(purchaseSuggestion.diagnostics?.scopeTruncated === true
              ? { unpricedOwnedCount: purchaseSuggestion.diagnostics?.unknownCount ?? null,
                valueReason: 'FC27_PUZZLE_VALUE_SCOPE_TRUNCATED' } : {}),
          };
          if (compareOwnedCost) {
            const baseline = purchaseSuggestion.ownedBaseline ?? {
              materialValue: preview.materialValue, priceSource: preview.priceSource, valueExpiresAt: preview.valueExpiresAt,
            };
            const baselineCurrent = Number.isSafeInteger(baseline.materialValue)
              && baseline.valueExpiresAt > Date.now();
            const baselineValue = baselineCurrent ? baseline.materialValue : null;
            // A material-value plan can be equal in total value while still
            // being the required lower-quality composition (for example a
            // silver card replacing a gold card at the same reference value).
            // Strictly requiring `best.materialValue < baselineValue` threw
            // that plan away and restored the all-gold preview, making the
            // two Settings objectives appear identical. Compare the complete
            // plan so the material objective's quality tie-break is honored.
            const baselinePlan = Number.isSafeInteger(baselineValue) ? {
              selectedOwned: preview.selected,
              purchases: [], purchaseCount: 0, estimatedCost: 0,
              materialValue: baselineValue, inventoryValue: baselineValue,
            } : null;
            const improves = purchaseSuggestion.status === 'suggested' && baselinePlan
              && Number.isSafeInteger(best?.materialValue)
              && purchaseSuggestion.diagnostics?.priceSource === baseline.priceSource
              && purchaseSuggestion.valueExpiresAt > Date.now()
              && comparePuzzlePlans(best, baselinePlan, 'material-value') < 0;
            if (!improves) {
              // The native preview has already passed the exact EA read/verify
              // path. A bounded market refinement may be blocked because its
              // detached incumbent cannot be rehydrated (for example a
              // missing team evaluator); keep that safe baseline visible while
              // preserving the procurement diagnostic instead of clearing it.
              const retained = ['suggested', 'blocked'].includes(purchaseSuggestion.status)
                && Number.isSafeInteger(baselineValue);
              preview = retained ? { ...preview, materialValue: baselineValue, inventoryValue: baselineValue,
                ...valueScope,
                valueReason: valueScope.valueReason ?? 'FC27_PUZZLE_VALUE_BASELINE_RETAINED',
                priceSource: baseline.priceSource, valueExpiresAt: baseline.valueExpiresAt }
                : { ...preview, materialValue: null, inventoryValue: null,
                  ...valueScope,
                  valueReason: baseline.valueExpiresAt <= Date.now() ? 'FC27_BUY_REFERENCE_PRICE_EXPIRED'
                    : purchaseSuggestion.plans?.[0]?.valueReason ?? purchaseSuggestion.reason ?? 'FC27_PUZZLE_VALUE_INCOMPLETE' };
              privateData.preview = preview;
              return preview;
            }
          }
          // Joint refinement can replace the last concept even when the initial
          // inventory search failed. Rebuild the preview for the ordinary fill
          // transaction; it must verify every slot and fresh item before saving.
          if (purchaseSuggestion.status === 'suggested' && best?.purchaseCount === 0) {
            const required = inputs.challenge.slotCount - inputs.challenge.brickIndices.length;
            if (!Array.isArray(best.purchases) || best.purchases.length !== 0
                || !Array.isArray(best.selectedOwned) || best.selectedOwned.length !== required) {
              return blocked('FC27_PUZZLE_FILL_PLAN_UNVERIFIED');
            }
            privateData.preview = { ...preview, status: 'preview', reason: 'READ_ONLY_PLAN', liveExecutionEnabled: false,
              setId: inputs.challenge.setId, challengeId: inputs.challenge.id, required, deficits: [],
              selected: best.selectedOwned, selectedQualityCounts: countSelectedQualities(best.selectedOwned),
              teamFacts: best.teamFacts, materialValue: best.materialValue ?? null, inventoryValue: best.inventoryValue ?? null,
              ...valueScope, valueReason: best.valueReason ?? valueScope.valueReason,
              priceSource: purchaseSuggestion.diagnostics?.priceSource,
              valueExpiresAt: best.valueExpiresAt ?? purchaseSuggestion.valueExpiresAt ?? null };
            return privateData.preview;
          }
          for (const plan of purchaseSuggestion.plans ?? []) for (const item of plan.purchases) {
            const name = readFc27MarketPlayerName(root, item.definitionId);
            if (name) item.displayName = name;
          }
          if (purchaseSuggestion.status === 'suggested' && best) {
            // Preserve bounded public/aggregate evidence across concept save;
            // the transaction result intentionally omits the private plan.
            try {
              if (totw) privateData.procurementSummary.teamRating = best.teamFacts?.teamRating;
              privateData.procurementSummary.cards = best.purchases.slice(0, 11).map(item => ({
                definitionId: item.definitionId, rating: item.rating, referencePrice: item.estimatedUnitPrice ?? item.observedBuyNow,
                source: item.priceSource ?? 'ea-visible-buy-now' }));
            } catch { /* Optional diagnostics cannot block a fill. */ }
            assertTarget(); progress('validating');
            armed = true;
            try {
              const result = await conceptSession(assertTarget, purchaseSettings).save(inputs, best);
              privateData.conceptResult = totw && result.status === 'concept-filled'
                ? { ...result, needsTotwPurchase: !keepOwnedTotw, keptOwnedTotw: keepOwnedTotw,
                  teamRating: best.teamFacts?.teamRating } : result;
              if (result?.status === 'concept-filled') {
                try {
                  await rememberPuzzleReservations({ setId, challengeId: candidates[0].id }, best.selectedOwned ?? []);
                } catch { /* Reservation is advisory and cannot change a confirmed save. */ }
              }
              return { ...preview, purchaseSuggestion, status: result.status, reason: result.reason };
            } finally { armed = false; }
          }
          // Do not hide bounded procurement failures behind the earlier
          // inventory result. In particular, an expired reference after a
          // capped local search is the actionable blocker, not proof of no plan.
          const marketFailure = purchaseSuggestion.status === 'blocked'
            && (totw || /^(?:FC27_MARKET_|FC27_PURCHASE_(?:READ|QUOTE|CATALOG)|FC27_BUY_REFERENCE_PRICE_)/.test(purchaseSuggestion.reason ?? ''));
          return { ...preview, ...(marketFailure ? { status: 'blocked', reason: purchaseSuggestion.reason } : {}), purchaseSuggestion };
        }
        return preview;
      }) : await inspectFc27VerifiedPuzzlePlan(root, puzzleOptions,
        async (_projection, data) => { privateData = data; });
      if (privateData?.inputs?.inventory && report?.plan) {
        const activeReservations = reservations.value.targets.filter(entry => entry.itemRefs.length > 0);
        report.plan.reservations = {
          excludedCachedItems: Math.max(0, (report.inventory?.cachedPlayers ?? 0) - privateData.inputs.inventory.items.length),
          activeTargets: activeReservations.length,
          references: activeReservations.reduce((total, entry) => total + entry.itemRefs.length, 0),
        };
      }
      if (privateData?.conceptResult) return { ...privateData.conceptResult,
        objective: privateData.procurementSummary?.diagnostics?.objective ?? purchaseSettings.objective,
        materialValue: privateData.procurementSummary?.materialValue, inventoryValue: privateData.procurementSummary?.inventoryValue,
        valueReason: privateData.procurementSummary?.valueReason,
        ...(privateData.procurementSummary ? { procurementSummary: privateData.procurementSummary } : {}),
        policy: report.policy, catalogSource: catalogRead.source };
      if (report.status === 'preview' && privateData && (nativeOnly || privateData.fillPlan?.status === 'prepared')) {
        const baseInput = structuredClone(puzzleInput(privateData.inputs));
        const basePreview = structuredClone(privateData.preview);
        const planTarget = { setId, challengeId: candidates[0].id };
        const assertChallenge = challenge => {
          if (!challenge || challenge.id !== planTarget.challengeId || challenge.setId !== planTarget.setId
              || challenge.status !== 'IN_PROGRESS' || challenge.eligibilityOperation !== 'AND'
              || JSON.stringify(challenge.requirements) !== JSON.stringify(baseInput.challenge.rawRequirements)) {
            throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
          }
        };
        let assertPuzzleCurrent = () => false;
        const native = await createFc27TraditionalProvider(root, { canWrite: () => {
          unchanged(); return liveEnabled === true && armed && persistence.inspect().active && assertPuzzleCurrent();
        }});
        const assertPuzzleEnvironment = () => {
          unchanged();
          native.assertCurrent();
          assertChallenge(readFc27CurrentPuzzleChallenge(root, planTarget));
          const links = readFc27PuzzleClubLinks(root);
          if (JSON.stringify(readFc27PuzzlePolicy(root, requestedMaxRating)) !== JSON.stringify(baseInput.policy)
              || JSON.stringify(links) !== JSON.stringify(baseInput.clubLinks)
              || baseInput.chemistry && JSON.stringify(readFc27PuzzleChemistry(root, links)) !== JSON.stringify(baseInput.chemistry)) {
            throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
          }
          return true;
        };
        assertPuzzleCurrent = () => {
          assertTarget(); assertPuzzleEnvironment();
          if (nativeOnly) {
            const snapshot = readFc27PuzzlePageSnapshot(root, planTarget);
            if (!snapshot) throw new Error('FC27_PUZZLE_FILL_TARGET_CHANGED');
            assertChallenge(snapshot.challenge);
            if (!snapshot.layout.squadEmpty) throw new Error('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
            if (JSON.stringify(currentInput(snapshot.challenge, snapshot.layout).challenge)
                !== JSON.stringify(baseInput.challenge)) throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
          }
          return true;
        };
        let savedLayout = null;
        let serverBaseline = null;
        const currentInput = (challenge, layout) => {
          assertChallenge(challenge);
          if (!layout || layout.setId !== planTarget.setId || layout.challengeId !== planTarget.challengeId
              || layout.slotCount !== baseInput.challenge.slotCount || layout.customBrickIndices.length
              || JSON.stringify(layout.simpleBrickIndices) !== JSON.stringify(baseInput.challenge.brickIndices)) {
            throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
          }
          return { ...structuredClone(baseInput), challenge: { ...structuredClone(baseInput.challenge),
            rawRequirements: challenge.requirements, formation: layout.formation } };
        };
        const adapter = {
          async readInputs(plan) {
            if (await readPuzzleMaxRating() !== requestedMaxRating) throw new Error('FC27_PUZZLE_FILL_INPUTS_CHANGED');
            assertPuzzleEnvironment();
            if (savedLayout) {
              const challenge = readFc27CurrentPuzzleChallenge(root, planTarget);
              return { context: baseInput.context, fresh: true, observedAt: Date.now(), ...planTarget,
                squadEmpty: savedLayout.squadEmpty, input: currentInput(challenge, savedLayout) };
            }
            if (!nativeOnly) {
              const state = await native.readSquadState(plan);
              return { ...state, input: currentInput(readFc27CurrentPuzzleChallenge(root, planTarget), state.layout) };
            }
            assertTarget();
            assertPuzzleCurrent();
            if (serverBaseline === null && typeof native.readPuzzleBaseline === 'function') {
              serverBaseline = await native.readPuzzleBaseline(plan);
            }
            assertPuzzleCurrent();
            const snapshot = readFc27PuzzlePageSnapshot(root, planTarget);
            if (!snapshot) throw new Error('FC27_PUZZLE_FILL_TARGET_CHANGED');
            return { context: baseInput.context, fresh: true, observedAt: Date.now(), ...planTarget,
              squadEmpty: snapshot.layout.squadEmpty,
              input: currentInput(snapshot.challenge, snapshot.layout) };
          },
          async validateItems(plan) {
            const result = await native.validateItems(plan);
            return { ...result, setId: plan.challenge.setId, challengeId: plan.challenge.id };
          },
          assertCurrent: assertPuzzleCurrent,
          save: (plan, beforeDispatch) => { progress('saving'); return native.save({ ...plan, set: { id: plan.challenge.setId } }, assertPuzzleCurrent, beforeDispatch, { replaceBaseline: serverBaseline }); },
          syncSavedSquad: plan => native.syncSavedSquad({ ...plan, set: { id: plan.challenge.setId } }),
          readSavedSquad: async plan => {
            progress('verifying');
            const saved = await native.readSavedSquad({ ...plan, set: { id: plan.challenge.setId } });
            savedLayout = saved.layout;
            if (!savedLayout) throw new Error('FC27_PUZZLE_FILL_LAYOUT_UNVERIFIED');
            return saved;
          },
          cancel: () => native.cancel(),
        };
        const engine = createFc27PuzzleFillTransaction({ enabled: liveEnabled === true, adapter,
          journal: puzzlePersistence.journal, exclusive: puzzlePersistence.exclusive,
          checkOtherTransactions: async activeScope => {
            const record = await persistence.journal.read(activeScope);
            return !record || isTerminalTraditionalJournal(record);
          }, createOperationId: () => root.crypto.randomUUID() });
        const plan = engine.prepare(baseInput, basePreview);
        if (plan.status === 'prepared') preparedPuzzle = { engine, plan, adapter };
        else native.cancel();
      }
      return { ...report, catalogSource: catalogRead.source, objective: purchaseSettings.objective,
        materialValue: privateData?.preview?.materialValue, inventoryValue: privateData?.preview?.inventoryValue,
        initialMaterialValue: privateData?.preview?.initialMaterialValue,
        valueCandidateCount: privateData?.preview?.valueCandidateCount,
        valueQuotedCount: privateData?.preview?.valueQuotedCount,
        valueCoverageComplete: privateData?.preview?.valueCoverageComplete,
        unpricedOwnedCount: privateData?.preview?.unpricedOwnedCount,
        ...(privateData?.procurementSummary ? { procurementSummary: privateData.procurementSummary } : {}),
        valueReason: privateData?.preview?.valueReason,
        valueExpiresAt: privateData?.preview?.valueExpiresAt,
        policy: { ...report.policy, maxRating: privateData?.inputs?.policy?.maxRating ?? report.policy?.maxRating },
        fillReady: liveEnabled === true && preparedPuzzle?.plan?.status === 'prepared',
        fillLiveEnabled: liveEnabled === true };
  };
  const executePuzzle = async approval => {
    if (!preparedPuzzle || liveEnabled !== true) return blocked('FC27_PUZZLE_FILL_DISABLED');
    const current = preparedPuzzle; preparedPuzzle = null;
    const result = current.engine.approve(current.plan, approval);
    if (result.status !== 'approved') { current.adapter.cancel(); return result; }
    armed = true;
    try {
      const outcome = await current.engine.execute(result.permit);
      if (outcome?.status === 'filled') {
        try {
          await rememberPuzzleReservations({ setId: current.plan.challenge.setId, challengeId: current.plan.challenge.id },
            current.plan.selected);
        } catch { /* Reservation is an optimization; the transaction result remains authoritative. */ }
      }
      return outcome;
    }
    finally { current.adapter.cancel(); }
  };
  const setPuzzlePolicy = changes => run(async () => {
      if (!changes || typeof changes !== 'object' || Array.isArray(changes)
          || Object.keys(changes).some(key => !['maxRating', 'quoteCeiling', 'queriesNumber', 'objective'].includes(key))) return blocked('FC27_PUZZLE_POLICY_INVALID');
      return persistence.exclusive(scope, async () => {
        const settings = { ...await readPuzzleSettings(), ...changes };
        if (!Number.isSafeInteger(settings.maxRating) || settings.maxRating < 1 || settings.maxRating > 99
            || !isPuzzleQuoteCeiling(settings.quoteCeiling) || !Number.isSafeInteger(settings.queriesNumber)
            || settings.queriesNumber < 1 || !isPuzzleObjective(settings.objective)) return blocked('FC27_PUZZLE_POLICY_INVALID');
        invalidate();
        await gmSetValue(puzzlePolicyKey, { schema: 1, ...settings });
        if (JSON.stringify(await readPuzzleSettings()) !== JSON.stringify(settings)) return blocked('FC27_PUZZLE_POLICY_UNCONFIRMED');
        return { status: 'observed', reason: 'FC27_PUZZLE_POLICY_SAVED', ...settings };
      });
    });
  let buyStopped = false;
  const freshBuyDrafts = new Map();
  const totwCapFor = (plan, ceiling) => isFc27TotwConceptDraft(plan)
    ? Math.min(Math.max(...plan.purchases.map(card => card.estimatedUnitPrice)), ceiling ?? Infinity) : null;
  const readBuyDraft = async target => {
    unchanged();
    const buy = await gmGetValue(puzzleBuyKey(scope, target), null);
    if (buy && !buy.closure && buy.scope === scope && JSON.stringify(buy.context) === JSON.stringify(context)
        && ((await gmGetValue(puzzleBuyPendingKey(scope), null))?.key === puzzleBuyKey(scope, target)
          || buy.phase === 'save-pending' || buy.entries.some(e => ['buy-pending', 'bought', 'move-pending', 'move-rejected'].includes(e.state))
          || buy.entries.filter(e => e.state === 'club').length !== buy.applied.length
          || puzzleBuyMatchesSlots(buy, readFc27PurchasePageSlots(root, target, buy)))) {
      return { phase: 'saved', operationId: buy.operationId, plan: buy.base };
    }
    const saved = await gmGetValue(fc27ConceptDraftKey(scope, target), null);
    if (saved?.schema === 1 && saved.phase === 'saved' && saved.submitted === false && !saved.invalidation
        && saved.scope === scope && saved.account?.accountScope === context.accountScope && saved.account?.platform === context.platform
        && saved.plan?.setId === target.setId && saved.plan?.challengeId === target.challengeId
        && JSON.stringify(saved.plan.context) === JSON.stringify(context) && isFc27TotwConceptDraft(saved.plan)) {
      const initial = { base: saved.plan, entries: [], applied: [] };
      const slots = readFc27PurchasePageSlots(root, target, initial);
      if (puzzleBuyMatchesSlots(initial, slots) && saved.operationId !== (buy?.closure ? buy.operationId : null)) {
        return { phase: 'saved', operationId: saved.operationId, plan: saved.plan,
          ...(buy?.closure ? { closedOperationId: buy.operationId } : {}) };
      }
      // A moved FCAT concept is not permission to use the broader native
      // buy path with a different lineup or without its frozen cap.
      if (slots?.some(slot => slot?.concept && saved.plan.purchases.some(card => card.definitionId === slot.definitionId))) {
        throw new Error('FC27_BUY_SQUAD_CHANGED');
      }
    }
    const plan = readFc27PuzzleBuyPlan(root, target);
    if (buy?.closure) {
      const key = puzzleBuyKey(scope, target), binding = JSON.stringify([buy.operationId, buy.closure, plan]);
      if (freshBuyDrafts.get(key)?.binding !== binding) freshBuyDrafts.set(key, { binding,
        draft: { phase: 'saved', operationId: `fresh:${root.crypto.randomUUID()}`, closedOperationId: buy.operationId, plan } });
      return freshBuyDrafts.get(key).draft;
    }
    return { phase: 'saved', operationId: JSON.stringify(plan.slots), plan };
  };
  const inspectPurchases = async target => {
    const draft = await readBuyDraft(target);
    if (!draft) return { status: 'absent' };
    const raw = await gmGetValue(puzzleBuyKey(scope, target), null);
    const record = raw?.operationId === draft.operationId ? raw : null;
    if (record) {
      validatePurchaseAttempts(record);
      if (record.priceApproval) validatePurchasePriceApproval(record.priceApproval, scope, record.entries.map(entry => entry.definitionId));
    }
    const entries = record?.entries ?? [];
    const acquired = entries.filter(e => ['club', 'bought', 'move-pending', 'move-rejected'].includes(e.state));
    const spent = acquired.reduce((sum, e) => sum + e.price, 0);
    const remaining = draft.plan.slots.filter(item => item?.kind === 'concept' && !acquired.some(e => e.slot === item.slot));
    const settings = record || isFc27TotwConceptDraft(draft.plan) ? await readPuzzleSettings() : null;
    const totwMaxBuy = totwCapFor(draft.plan, settings?.quoteCeiling);
    const shortBudget = totwMaxBuy === null ? null : spent + remaining.reduce((sum, item) => sum
      + Math.min(item.estimatedUnitPrice, settings.quoteCeiling ?? Infinity), 0);
    const waitingTotw = shortBudget === null ? null : draft.plan.purchases.find(card => isFc27TotwCard(card)
      && remaining.some(item => item.definitionId === card.definitionId));
    const binding = record ?? { base: draft.plan, entries: [], applied: [] };
    const page = readFc27PurchasePageSlots(root, target, binding);
    // Recovery may still show the pre-save pitch. The executor performs the
    // exact readback; this local summary never sends a request or authorizes it.
    const pending = record?.phase === 'save-pending' || entries.some(e => ['buy-pending', 'bought', 'move-pending', 'move-rejected'].includes(e.state))
      || entries.filter(e => e.state === 'club').length !== (record?.applied?.length ?? 0);
    if (!pending && !puzzleBuyMatchesSlots(binding, page)) return { status: 'blocked', reason: 'FC27_BUY_SQUAD_CHANGED' };
    return { status: 'ready', operationId: draft.operationId, total: draft.plan.purchaseCount,
      remaining: remaining.length, spent, budget: spent + remaining.reduce((sum, item) => sum + (item.observedBuyNow ?? item.estimatedUnitPrice ?? 0), 0),
      ...(shortBudget === null ? {} : { approvedMaterialsBudget: shortBudget,
         ...(waitingTotw ? { totwMaxBuy: Math.min(waitingTotw.estimatedUnitPrice, settings.quoteCeiling ?? Infinity) }
           : { keptOwnedTotw: !draft.plan.purchases.some(isFc27TotwCard) }) }),
      ...(record ? { results: purchaseAttemptResults(record), retryContext: purchaseRetryContext(record, {
        remainingBudget: record.budget == null ? null : Math.max(0, record.budget - spent),
        absoluteCap: totwMaxBuy ?? settings.quoteCeiling,
        balance: root.services.User.getUser()?.getCurrency(root.GameCurrency.COINS)?.amount,
        priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS?.map(row => ({ min: row.min, inc: row.inc })),
      }) } : {}),
      recovery: pending, replacementOnly: puzzleBuyReplacementOnly(record), completed: remaining.length === 0 && !pending };
  };
  return Object.freeze({
    inspectPuzzlePurchases: target => run(() => inspectPurchases(target)),
    stopPuzzlePurchases: () => { buyStopped = true; },
    buyPuzzlePlayers: (target, approval, { isCurrent, onProgress } = {}) => run(async () => {
      if (liveEnabled !== true || approval?.approved !== true || typeof isCurrent !== 'function') return blocked('FC27_BUY_APPROVAL_REQUIRED');
      buyStopped = false; armed = true;
      const events = [];
      let result;
      const assertTarget = () => { unchanged(); if (!isCurrent()) throw new Error('FC27_BUY_TARGET_CHANGED'); };
      try {
        const settings = await readPuzzleSettings();
        const coins = root.services.User.getUser()?.getCurrency(root.GameCurrency.COINS)?.amount;
        const draft = await readBuyDraft(target);
        const quoteCeiling = totwCapFor(draft?.plan, settings.quoteCeiling) ?? settings.quoteCeiling;
        const buyer = createFc27PuzzleBuySession({ scope, context, get: gmGetValue, set: gmSetValue,
          exclusive: persistence.exclusive, assertCurrent: assertTarget, shouldStop: () => buyStopped, onProgress, deferNoListing: true,
          preparePrices: publicPrices ? async record => {
            publicPrices.remember(record.base.purchases);
            const priced = isFc27TotwConceptDraft(record.base) ? { ...record, plan: record.base.purchases } : record;
            const priceOptions = { isCurrent: () => { assertTarget(); return !buyStopped; },
              onProgress: value => onProgress?.({ ...value, phase: 'reference-prices', purchased: 0, spent: 0 }) };
            if (priced !== record) {
              const expired = priced.plan.filter(card => record.entries.some(entry => entry.state === 'waiting' && entry.definitionId === card.definitionId)
                && card.priceReference?.quotes?.[card.pricePolicy?.source]?.expiresAt <= Date.now());
              if (expired.length) {
                const refreshed = await publicPrices.load(expired.map(card => card.definitionId), { ...priceOptions, purpose: 'purchase',
                  policy: expired[0].pricePolicy, rows: expired });
                // Refresh the quote within its original source and spend limit.
                // Only the private price evidence passed to the verifier changes.
                priced.plan = priced.plan.map(card => expired.includes(card)
                  ? { ...card, priceReference: refreshed.references[card.definitionId] } : card);
              }
            }
            return publicPrices.preparePurchase(priced, priceOptions);
          } : null,
          loadDraft: async currentTarget => {
            if (await gmGetValue(galleryPurchasePendingKey(scope), null) !== null) throw new Error('FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED');
            const other = await persistence.journal.read(scope);
            if (other && !isTerminalTraditionalJournal(other)) throw new Error('FC27_RECOVERY_REQUIRED');
            if ((await puzzlePersistence.journal.read(scope, currentTarget))?.phase === 'save-pending'
                || await readFc27ConceptPending(gmGetValue, scope, currentTarget) !== null) throw new Error('FC27_CONCEPT_RECOVERY_REQUIRED');
            return readBuyDraft(currentTarget);
          },
          createAdapter: async (callbacks = {}) => {
            try {
              return await createFc27PuzzleBuyAdapter(root, { assertTarget, referencePrice, onSearch: callbacks.onSearch,
                refreshReference: publicPrices ? async (definitionId, policy) =>
                  (await publicPrices.load([definitionId], { purpose: 'puzzle', policy, isCurrent: () => { assertTarget(); return !buyStopped; } })).references[definitionId] : null,
                attempts: settings.queriesNumber, skipRejectedListings: true,
                readTotwInputs: async record => {
                  assertTarget();
                  const snapshot = readFc27PuzzlePageSnapshot(root, record.target);
                  if (snapshot?.challenge?.status !== 'IN_PROGRESS' || snapshot.challenge.eligibilityOperation !== 'AND') {
                    throw new Error('FC27_BUY_TARGET_CHANGED');
                  }
                  const links = readFc27PuzzleClubLinks(root);
                  return { context, challenge: { ...record.base.challenge, rawRequirements: snapshot.challenge.requirements,
                    formation: snapshot.layout.formation, brickIndices: snapshot.layout.simpleBrickIndices },
                    policy: readFc27PuzzlePolicy(root, await readPuzzleMaxRating()), clubLinks: links,
                    chemistry: record.base.chemistry ? readFc27PuzzleChemistry(root, links) : record.base.chemistry };
                },
                onEvent: event => { if (events.length < 300) events.push(event); },
                canWrite: () => liveEnabled === true && armed && persistence.inspect().active,
              });
            } catch (error) {
              if (error?.message === 'FC27_TRANSACTION_METHOD_UNREVIEWED') {
                events.push({ stage: 'method-check', method: error.methodPath,
                  status: 'blocked', reason: error.message, observedHash: error.observedHash });
              }
              throw error;
            }
          },
        });
        const summary = await inspectPurchases(target);
        result = await buyer.execute(target, { ...approval,
          budget: approval.budget ?? summary.approvedMaterialsBudget
            ?? (Number.isSafeInteger(coins) && coins >= 0 ? Math.min(165000000, coins + summary.spent) : null),
          quoteCeiling });
        return result;
      } catch (error) {
        result = blocked(safeReason(error));
        throw error;
      } finally {
        armed = false; invalidate();
        try { await gmSetValue(`fcat-fc27-buy-trace:${scope}`, { target: { setId: target.setId, challengeId: target.challengeId }, at: Date.now(), events }); }
        catch { /* Diagnostic storage never changes the mandatory purchase journal. */ }
        try {
          for (const event of events.filter(event => event.stage === 'method-check')) {
            await diagnosticLog?.record?.({ area: 'puzzle', event: 'buy-method-check',
              setId: target.setId, challengeId: target.challengeId, phase: event.stage,
              status: event.status, reason: event.reason, method: event.method, observedHash: event.observedHash });
          }
          for (const event of events.filter(event => event.stage === 'search').slice(-60)) {
            await diagnosticLog?.record?.({ area: 'puzzle', event: 'buy-search', phase: 'market-query',
              definitionId: event.definitionId, referencePrice: event.referencePrice, searchCeiling: event.searchCeiling,
              maxBuy: event.maxBuy, attempt: event.attempt, attemptLimit: event.attemptLimit,
              count: event.count, httpStatus: event.httpStatus, errorCode: event.errorCode });
          }
          for (const event of events.filter(event => ['bid', 'move', 'offer-filter'].includes(event.stage)).slice(-40)) {
            await diagnosticLog?.record?.({ area: 'puzzle', event: 'buy-receipt', phase: event.stage,
              definitionId: event.definitionId, actualPrice: event.price, status: event.status,
              httpStatus: event.httpStatus, errorCode: event.errorCode, count: event.count, skippedCount: event.skippedCount });
          }
          await diagnosticLog?.record?.({ area: 'puzzle', event: 'buy-result',
            setId: target.setId, challengeId: target.challengeId, status: result?.status, reason: result?.reason,
            count: result?.purchased, spent: result?.spent });
        } catch { /* Optional export cannot change a purchase result or recovery. */ }
      }
    }, approval?.approved === true && liveEnabled === true && typeof isCurrent === 'function' ? target : null),
    inspectPuzzlePolicy: () => run(async () => ({ status: 'observed', ...await readPuzzleSettings() })),
    setPuzzlePolicy,
    setPuzzleMaxRating: maxRating => setPuzzlePolicy({ maxRating }),
    inspectCatalog: ({ setId } = {}) => run(async () => {
      invalidate();
      const catalogRead = await readPuzzleCatalog(setId);
      return { ...catalogRead.result, catalogSource: catalogRead.source };
    }),
    inspectPuzzle: options => run(() => preparePuzzle(options)),
    solveAndFillPuzzle: (target, { isCurrent, onProgress } = {}) => run(async () => {
      if (liveEnabled !== true) return blocked('FC27_PUZZLE_FILL_DISABLED');
      if (!Number.isSafeInteger(target?.setId) || target.setId <= 0
          || !Number.isSafeInteger(target?.challengeId) || target.challengeId <= 0
          || typeof isCurrent !== 'function') return blocked('FC27_PUZZLE_FILL_TARGET_CHANGED');
      if (await gmGetValue(galleryPurchasePendingKey(scope), null) !== null) return blocked('FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED');
      await assertPuzzleBuyTargetAvailable(gmGetValue, scope, target, context);
      const purchased = await gmGetValue(puzzleBuyKey(scope, target), null) ? await inspectPurchases(target) : { status: 'absent' };
      if (purchased.status === 'ready' && purchased.spent > 0) return { status: 'blocked', reason: 'FC27_BUY_DRAFT_ACTIVE' };
      const assertTarget = () => {
        if (isCurrent() !== true) throw new Error('FC27_PUZZLE_FILL_TARGET_CHANGED');
        return true;
      };
      // Private diagnostics, never a permit or a substitute for the journal.
      const log = { schema: 1, setId: target.setId, challengeId: target.challengeId,
        startedAt: Date.now(), action: 'fill-only', stages: [], submitted: false };
      let lastCallbackStage = null;
      const progress = update => {
        const stage = typeof update === 'string' ? update : update?.stage ?? update?.phase ?? 'planning';
        const evidence = typeof update === 'string' ? { stage } : { ...update, stage };
        log.stages.push({ ...evidence, at: Date.now() }); log.stages = log.stages.slice(-40);
        try {
          // Preserve the historical string-only callback contract for callers
          // that do not opt in to detailed search evidence. The native button
          // opts in so it can render live node counts.
          if (onProgress?.wantsPuzzleProgress === true || stage !== lastCallbackStage) {
            onProgress?.(typeof update === 'object' && onProgress.wantsPuzzleProgress !== true ? stage : update);
            lastCallbackStage = stage;
          }
        } catch { /* Presentation cannot change a transaction. */ }
      };
      const persistLog = async () => {
        try { await gmSetValue(`fcat-fc27-puzzle-last:${scope}`, structuredClone(log)); }
        catch { /* Mandatory recovery evidence is stored by the separate journal. */ }
      };
      let result;
      try {
        progress('planning'); await persistLog();
        // The same native click may reconcile this target's interrupted save.
        // Only an exact server match is restored, never another Challenge or a
        // new save. Keep the account lock until local sync and journal settle.
        result = await persistence.exclusive(scope, async () => {
          const other = await persistence.journal.read(scope);
          if (other && !isTerminalTraditionalJournal(other)) return blocked('FC27_RECOVERY_REQUIRED');
          const record = await puzzlePersistence.journal.read(scope, target);
          if (record?.phase !== 'save-pending') return null;
          if (record.setId !== target.setId || record.challengeId !== target.challengeId) {
            return { ...blocked('FC27_PUZZLE_FILL_RECOVERY_REQUIRED'), recoverySetId: record.setId, recoveryChallengeId: record.challengeId };
          }
          progress('recovering'); assertTarget();
          if (await observePuzzleRecovery(record, { synchronize: true }) !== 'saved') return blocked('FC27_PUZZLE_FILL_RECOVERY_REQUIRED');
          unchanged();
          await puzzlePersistence.journal.write(scope, { ...record, phase: 'saved', updatedAt: Date.now() });
          return { status: 'filled', reason: 'FC27_PUZZLE_SAVED_RESTORED', saved: true, submitted: false,
            setId: record.setId, challengeId: record.challengeId, selectedCount: record.itemRefs.length, restored: true };
        });
        if (!result) {
          result = await conceptSession(assertTarget).recover(target, { restartIfEmpty: true });
        }
        // A locally cleared terminal draft is durably inactive. Retain its
        // evidence, not its permission to restore; pending saves still recover.
        if (result?.status === 'reset') result = null;
        if (!result) {
          log.inventoryCheck = {};
          const preview = await preparePuzzle(target, assertTarget, progress, true, log.inventoryCheck);
          log.preview = preview;
          log.catalogSource = preview.catalogSource ?? 'unknown';
          if (preview.fillReady !== true) result = preview.status === 'preview'
            ? blocked('FC27_PUZZLE_FILL_PLAN_UNVERIFIED') : preview;
          else {
            assertTarget();
            log.plan = { selected: structuredClone(preparedPuzzle.plan.selected),
              rules: structuredClone(preparedPuzzle.plan.challenge.rawRequirements),
              validation: structuredClone(preparedPuzzle.plan.validation) };
            progress('validating'); await persistLog(); assertTarget();
            // The native trusted click authorizes one save for this exact target.
            result = await executePuzzle({ approved: true, action: 'fill-only', count: 1,
              setId: target.setId, challengeId: target.challengeId, maxPlayers: preparedPuzzle.plan.selected.length,
              maxRating: preparedPuzzle.plan.policy.maxRating });
            if (preview.procurementSummary) result = { ...result, procurementSummary: preview.procurementSummary };
            if (result.status === 'filled') result = Number.isSafeInteger(preview.valueExpiresAt) && preview.valueExpiresAt > Date.now()
              ? { ...result, objective: preview.objective, materialValue: preview.materialValue, inventoryValue: preview.inventoryValue,
                valueReason: preview.valueReason, valueCoverageComplete: preview.valueCoverageComplete,
                unpricedOwnedCount: preview.unpricedOwnedCount }
              : { ...result, objective: preview.objective,
                valueCoverageComplete: preview.valueCoverageComplete, unpricedOwnedCount: preview.unpricedOwnedCount,
                ...(preview.valueReason ? { valueReason: preview.valueReason } : preview.objective === 'material-value'
                  ? { valueReason: 'FC27_PUZZLE_VALUE_INCOMPLETE' } : {}) };
          }
        }
      } catch (error) {
        const evidence = transactionMethodEvidence(error);
        result = { ...blocked(safeReason(error)), ...evidence };
        Object.assign(log, evidence);
      }
      finally { invalidate(); }
      log.result = result; log.finishedAt = Date.now(); await persistLog();
      // Export only aggregate evidence from this attempt. Never reread EA or
      // copy the private journal, raw inventory, account scope or credentials.
      try {
        const searchEvidence = log.preview ?? {};
        if (log.inventoryCheck?.status) await diagnosticLog?.record?.({ area: 'puzzle',
          event: log.inventoryCheck.phase ?? 'inventory-wait', setId: target.setId, challengeId: target.challengeId,
          ...log.inventoryCheck });
        // The EA inspection report nests the detached solver result under
        // `plan`; reading the outer report dropped every search-phase count.
        const search = searchEvidence.plan?.search ?? searchEvidence.search ?? {};
        const qualityCounts = searchEvidence.plan?.qualityCounts ?? searchEvidence.qualityCounts ?? {};
        const qualityDefinitionCounts = searchEvidence.plan?.qualityDefinitionCounts ?? searchEvidence.qualityDefinitionCounts ?? {};
        const selectedQualityCounts = searchEvidence.plan?.selectedQualityCounts ?? searchEvidence.selectedQualityCounts ?? {};
        await diagnosticLog?.record?.({ area: 'puzzle', event: 'solve-result', setId: target.setId, challengeId: target.challengeId,
          status: result?.status, reason: result?.reason, source: log.catalogSource,
          methodPath: result?.methodPath ?? log.methodPath,
          observedHash: result?.observedHash ?? log.observedHash,
          expectedHash: result?.expectedHash ?? log.expectedHash,
          mismatch: result?.mismatch,
          safeCandidates: result?.plan?.safeCandidates ?? result?.safeCandidates ?? searchEvidence.safeCandidates,
          inventoryCount: searchEvidence.inventory?.cachedPlayers,
          inventoryStorageCount: searchEvidence.inventory?.cachedStoragePlayers,
          filteredInventoryCount: searchEvidence.plan?.excluded ?? searchEvidence.excluded,
          squadEmpty: searchEvidence.layout?.squadEmpty,
          bronzeCandidates: qualityCounts.bronze, silverCandidates: qualityCounts.silver,
          goldCandidates: qualityCounts.gold, unknownQualityCandidates: qualityCounts.unknown,
          bronzeDefinitions: qualityDefinitionCounts.bronze, silverDefinitions: qualityDefinitionCounts.silver,
          goldDefinitions: qualityDefinitionCounts.gold,
          selectedBronzeCount: selectedQualityCounts.bronze, selectedSilverCount: selectedQualityCounts.silver,
          selectedGoldCount: selectedQualityCounts.gold, selectedUnknownQualityCount: selectedQualityCounts.unknown,
          materialPreference: searchEvidence.plan?.materialPreference ?? searchEvidence.materialPreference,
          valueCandidateCount: searchEvidence.valueCandidateCount,
          valueQuotedCount: searchEvidence.valueQuotedCount,
          materialValue: result?.materialValue ?? searchEvidence.materialValue,
          unpricedOwnedCount: result?.unpricedOwnedCount ?? searchEvidence.unpricedOwnedCount,
          valueCoverageComplete: result?.valueCoverageComplete ?? searchEvidence.valueCoverageComplete,
          localReason: searchEvidence.valueReason,
          initialEstimatedCost: searchEvidence.initialMaterialValue,
          evaluations: result?.plan?.nodes ?? result?.nodes ?? searchEvidence.nodes,
          reservationExcludedCount: searchEvidence.plan?.reservations?.excludedCachedItems,
          reservationTargetCount: searchEvidence.plan?.reservations?.activeTargets,
          reservationReferenceCount: searchEvidence.plan?.reservations?.references,
          combinationNodes: search.combinationNodes, placementNodes: search.placementNodes,
          evaluationNodes: search.evaluations, boundNodes: search.bounds,
          strategyAttempts: searchEvidence.plan?.strategyAttempts ?? searchEvidence.strategyAttempts,
          searchComplete: searchEvidence.searchComplete,
          optimalWithinPool: searchEvidence.optimalWithinPool,
          durationMs: log.finishedAt - log.startedAt });
        const filterReasons = new Set(['type-or-pile-unverified', 'rating-outside-range', 'fsu-gold-range',
          'special-or-unknown', 'evolution-or-unknown', 'cosmetic-or-unknown', 'concept-or-unknown',
          'academy-or-unknown', 'active-trade-or-unknown', 'limited-use-or-unknown', 'protected-or-unknown',
          'tradeable-or-unknown', 'league-excluded-or-unknown', 'locked-or-unknown', 'active-squad-or-unknown']);
        for (const [reason, count] of Object.entries(searchEvidence.plan?.excludedByReason ?? searchEvidence.excludedByReason ?? {})) {
          if (filterReasons.has(reason) && Number.isSafeInteger(count) && count > 0) {
            await diagnosticLog?.record?.({ area: 'puzzle', event: 'inventory-filter', phase: 'inventory',
              setId: target.setId, challengeId: target.challengeId, source: reason, count });
          }
        }
        // Keep the quality split for excluded material too.  This is the
        // evidence needed to distinguish “no silver exists in the safe pool”
        // from “silver exists but was rejected by a protection gate”; it is
        // aggregate only and never exports card identities.
        const excludedQuality = searchEvidence.plan?.excludedQualityByReason ?? searchEvidence.excludedQualityByReason ?? {};
        for (const [reason, counts] of Object.entries(excludedQuality)) {
          for (const [quality, count] of Object.entries(counts ?? {})) {
            if (!Number.isSafeInteger(count) || count <= 0) continue;
            const tier = quality === 'bronze' ? 'bronze' : quality === 'silver' ? 'silver' : quality === 'gold' ? 'gold' : 'unknown';
            await diagnosticLog?.record?.({ area: 'puzzle', event: 'inventory-filter', phase: 'inventory',
              setId: target.setId, challengeId: target.challengeId, source: `${tier}-${reason}`, count });
          }
        }
        for (const deficit of (searchEvidence.deficits ?? []).slice(0, 11)) await diagnosticLog?.record?.({
          area: 'puzzle', event: 'constraint-deficit', phase: 'inventory', setId: target.setId, challengeId: target.challengeId,
          source: deficit.kind, count: deficit.minimumMissing });
        const purchase = result?.procurementSummary ?? result?.purchaseSuggestion ?? log.preview?.procurementSummary, d = purchase?.diagnostics;
        if (purchase) await diagnosticLog?.record?.({ area: 'puzzle', event: 'procurement-result',
          setId: target.setId, challengeId: target.challengeId, status: purchase.status, reason: purchase.reason,
          source: d?.failureSource, phase: d?.stage, transportPhase: d?.failurePhase, route: d?.route, httpStatus: d?.httpStatus,
          requests: purchase.requests, catalogAttempts: d?.catalogAttempts, quoteAttempts: d?.quoteAttempts,
          count: d?.catalogCandidates, evaluations: d?.nodes, localReason: d?.localReason,
          budgetNodes: d?.budgetNodes, maxNodes: d?.maxNodes, budgetStage: d?.budgetStage,
          budgetStages: d?.budgetStages, nodeCap: d?.nodeCap,
          objective: d?.objective, requestedObjective: d?.requestedObjective, materialValue: d?.materialValue,
          unknownCount: d?.unknownCount, scopeTruncated: d?.scopeTruncated,
          combinationNodes: d?.search?.combinationNodes, placementNodes: d?.search?.placementNodes,
          evaluationNodes: d?.search?.evaluations, boundNodes: d?.search?.bounds,
          usableCandidates: d?.usableCandidates, excludedUnavailable: d?.excludedUnavailable,
          estimatedCost: purchase.estimatedCost ?? d?.estimatedCost, purchaseCount: purchase.purchaseCount,
          teamRating: purchase.teamRating,
          ownedCount: purchase.ownedCount, priceSource: d?.priceSource,
          initialEstimatedCost: d?.initialEstimatedCost, refinementPasses: d?.refinementPasses,
          initialMaterialValue: d?.initialMaterialValue, coveragePages: d?.coveragePages, hintNodes: d?.hintNodes, hintPairs: d?.hintPairs,
          positionSkippedCount: d?.positionSkippedCount, seedMs: d?.seedMs, catalogMs: d?.catalogMs,
          pricingMs: d?.pricingMs, searchMs: d?.searchMs, hintMs: d?.hintMs,
          localSearchNodes: d?.localSearchNodes, scaffoldNodes: d?.scaffoldNodes,
          scaffoldPlans: d?.scaffoldPlans, scaffoldQuotedCount: d?.scaffoldQuotedCount,
          optimizationBudgetExhausted: d?.optimizationBudgetExhausted,
          planningDurationMs: d?.planningDurationMs, ownedValueDurationMs: d?.ownedValueDurationMs,
          catalogReadDurationMs: d?.catalogReadDurationMs, quoteReadDurationMs: d?.quoteReadDurationMs,
          localSearchDurationMs: d?.localSearchDurationMs, repairSeedDurationMs: d?.repairSeedDurationMs,
          ownedValueCandidateCount: d?.ownedValueCandidateCount, ownedValueQuotedCount: d?.ownedValueQuotedCount,
          ownedSilverValueQuotedCount: d?.ownedSilverValueQuotedCount,
          ownedGoldValueQuotedCount: d?.ownedGoldValueQuotedCount, ownedBronzeValueQuotedCount: d?.ownedBronzeValueQuotedCount,
          incumbentProvided: d?.incumbentProvided, incumbentVerified: d?.incumbentVerified,
          incumbentRejectReason: d?.incumbentRejectReason,
          incumbentCandidateCount: d?.incumbentCandidateCount,
          incumbentSelectedCount: d?.incumbentSelectedCount,
          searchComplete: d?.searchComplete, optimalWithinPool: d?.optimalWithinPool,
          cached: purchase.cacheHits > 0 });
        if (purchase?.status === 'blocked' && d?.localReason === 'FC27_PUZZLE_CONSTRAINT_SHORTAGE' && d.clubShortage) {
          const { available, required } = d.clubShortage;
          await diagnosticLog?.record?.({ area: 'puzzle', event: 'constraint-deficit', phase: 'local-market-search',
            setId: target.setId, challengeId: target.challengeId, source: 'same-club',
            requestedCount: required, acceptedCount: available, count: required - available });
        }
        for (const [index, query] of (d?.catalogQueries ?? []).slice(0, 5).entries()) await diagnosticLog?.record?.({
          area: 'puzzle', event: 'catalog-query', setId: target.setId, challengeId: target.challengeId,
          attempt: index + 1, phase: query.level, queryTeamId: query.team, queryNationId: query.nation,
          queryLeagueId: query.league, offset: query.start, requestedCount: query.count,
          responseCount: query.returnedCount, cached: query.cached });
        for (const card of purchase?.cards ?? []) await diagnosticLog?.record?.({ area: 'puzzle', event: 'procurement-card',
          setId: target.setId, challengeId: target.challengeId, definitionId: card.definitionId,
          referencePrice: card.referencePrice, rating: card.rating, source: card.source });
      } catch { /* Diagnostic failure never changes a solve/save result. */ }
      if (result?.status === 'recovery-required') {
        // Later blocked clicks may replace last-attempt, never this first write failure.
        try { await gmSetValue(`fcat-fc27-puzzle-write-failure:${scope}`, structuredClone(log)); }
        catch { /* The mandatory journal still owns recovery. */ }
      }
      return result;
    }),
    estimateRoutineMarket: async (input, { check, budget, objective, keepOwnedTotw }) => {
      const assertCurrent = () => { unchanged(); check(); };
      assertCurrent();
      if (busy || input.squadEmpty !== true || !Number.isSafeInteger(budget.coins) || budget.coins < 150
        || !budget.items) return blocked('FC27_PURCHASE_REPAIR_NO_PLAN');
      const settings = await readPuzzleSettings();
      return await persistence.exclusive(scope, async () => {
        assertCurrent();
        return procurement.plan(input, { assertCurrent, adaptiveSearch:true,
          quoteCeiling:Math.min(settings.quoteCeiling ?? 15000000,budget.coins), totwBudget:budget.coins,
          keepOwnedTotw, optimizeMaterialValue:objective === 'value' });
      }) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
    },
    submitRoutine: options => run(async () => {
      invalidate();
      const result = await executeDailySubmission({ root, context, liveEnabled, persistence, traditionalExclusive, assertNoPuzzlePending,
        get: gmGetValue, unchanged }, options);
      if (result.status==='completed' && ['each','end'].includes(options.config.rewardTiming)) {
        result.permits = Array.from({length:result.rewardCount},()=>{
          const ticket = {};
          dailyPacks.set(ticket,{config:options.config, line:options.line, reward:result.reward, at:Date.now()});
          return ticket;
        });
      }
      return result;
    }),
    openRoutineReward: ({config,pack,check}) => run(async () => {
      const issued = dailyPacks.get(pack.permit);
      dailyPacks.delete(pack.permit);
      if (!liveEnabled || !issued || issued.config!==config || issued.reward.value!==pack.id
          || issued.reward.tradable!==pack.tradable || issued.line.setId!==pack.setId
          || issued.line.challengeId!==pack.challengeId || !['each','end'].includes(config.rewardTiming)
          || !Number.isSafeInteger(pack.approvedAt) || pack.approvedAt>issued.at
          || issued.line.queueApprovedAt!=null && issued.line.queueApprovedAt!==pack.approvedAt)
        return blocked('FC27_APPROVAL_INVALID');
      return await traditionalExclusive(scope,async()=>{
        const current = () => {
          unchanged(); check();
          if (!persistence.lock.hasExclusiveAccess(scope) || Date.now()<issued.at || Date.now()-pack.approvedAt>=600000)
            throw Error('FC27_APPROVAL_EXPIRED');
        };
        current();
        await assertNoPuzzlePending({setId:pack.setId,challengeId:pack.challengeId});
        const record = await persistence.journal.read(scope);
        if (!record || !isTerminalTraditionalJournal(record)) return blocked('FC27_RECOVERY_REQUIRED');
        return openDailyReward(root, pack, current);
      }) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
    }),
    prepare: options => run(async () => {
      invalidate();
      return await traditionalExclusive(scope, async () => {
        const record = await persistence.journal.read(scope);
        if (record && !isTerminalTraditionalJournal(record)) return blocked('FC27_RECOVERY_REQUIRED');
        const adapter = await provider();
        try {
          const input = await adapter.prepareInputs(options);
          const target = { setId: input.contract.set.id, challengeId: input.contract.challenge.id };
          await assertNoPuzzlePending(target);
          if (input.contract.challenge.brickIndices.length) return blocked('FC27_ACCEPTANCE_BRICKS_UNSUPPORTED');
          const engine = createTraditionalTransaction({ enabled: liveEnabled, adapter, ...persistence,
            exclusive: (requestedScope, task) => persistence.exclusive(requestedScope, async () => {
              await assertNoPuzzlePending(target); return task();
            }),
            createOperationId: () => root.crypto.randomUUID() });
          const plan = engine.prepare(input);
          if (plan.status !== 'prepared') { adapter.cancel(); return plan; }
          // Read-only verification is identical to the transaction's entire selected squad query.
          const exact = await adapter.validateItems(plan);
          if (exact.items.length !== plan.selected.length || !plan.selected.every(item => exact.items.some(current =>
            current.id === item.id && current.definitionId === item.definitionId
            && Object.keys(item).filter(key => key !== 'slot').every(key => item[key] === current[key])))) {
            adapter.cancel(); return blocked('FC27_EXACT_ITEMS_CHANGED');
          }
          const baseline = await adapter.readRewardBaseline(plan);
          unchanged(); prepared = { engine, plan, adapter };
          return { status: 'prepared', liveEnabled: liveEnabled === true, setId: plan.set.id, challengeId: plan.challenge.id,
            setName: plan.set.name, maxRating: plan.policy.maxRating, selectedCount: plan.selected.length,
            ratings: plan.selected.map(item => item.rating),
            selected: plan.selected.map(item => ({ slot: item.slot, rating: item.rating, pile: item.pile })),
            requirements: plan.challenge.requirements.map(rule => ({ ...rule })),
            packId: baseline.packId, packCount: baseline.count };
        } catch (error) { adapter.cancel(); throw error; }
      }) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
    }),
    execute: approval => run(async () => {
      if (!prepared || liveEnabled !== true) return blocked('FC27_LIVE_DISABLED');
      const current = prepared; prepared = null;
      const result = current.engine.approve(current.plan, approval);
      if (result.status !== 'approved') { current.adapter.cancel(); return result; }
      armed = true;
      try { return await current.engine.execute(result.permit); }
      finally { current.adapter.cancel(); }
    }),
    fillPuzzle: approval => run(() => executePuzzle(approval)),
    inspectRecovery: () => run(async () => { invalidate(); return await inspect() ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE'); }),
    resolveRecovery: approved => run(async () => {
      if (approved !== true || !recovery) return blocked('FC27_RECOVERY_APPROVAL_INVALID');
      const expected = recovery; recovery = null;
      return await persistence.exclusive(scope, async () => {
        if (expected.kind === 'puzzle-fill') {
          const record = await puzzlePersistence.journal.read(scope, { setId: expected.record.setId, challengeId: expected.record.challengeId });
          if (JSON.stringify(record) !== JSON.stringify(expected.record)
              || await observePuzzleRecovery(record, { synchronize: expected.outcome === 'saved' }) !== expected.outcome) return blocked('FC27_PUZZLE_FILL_RECOVERY_REQUIRED');
          unchanged(); await puzzlePersistence.journal.clear(scope, record);
          return { status: 'resolved', reason: 'FC27_PUZZLE_RECOVERY_RESOLVED', outcome: expected.outcome,
            saved: expected.outcome === 'saved', submitted: false };
        }
        const record = await persistence.journal.read(scope);
        if (JSON.stringify(record) !== JSON.stringify(expected.record)) return blocked('FC27_RECOVERY_REQUIRED');
        const adapter = await provider();
        try {
          const evidence = await adapter.observeRecovery(record);
          unchanged();
          if (expected.outcome === 'completed') {
            if (assessTraditionalRecovery(scope, record, evidence) !== 'completed') return blocked('FC27_RECOVERY_REQUIRED');
            await adapter.reconcileRecoveredCache(record, evidence);
          }
          return await persistence.journal.resolve(scope, record, evidence,
            { approved: true, operationId: record.operationId, outcome: expected.outcome });
        } finally { adapter.cancel(); }
      }) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
    }),
  });
}

export async function checkFc27GmInstallation({ gmGetValue, gmSetValue, lockManager, hold = false }) {
  // Deliberately synthetic and disjoint from every real EA account journal.
  const context = { season: '27', accountScope: 'acceptance-self-test', platform: 'local' };
  const scope = traditionalJournalScope(context);
  const persistence = createFc27TransactionPersistence({ context, gmGetValue, gmSetValue, lockManager });
  const result = await persistence.exclusive(scope, async () => {
    const previous = await persistence.journal.read(scope);
    if (!previous) await persistence.journal.write(scope, { schema: 2, scope, operationId: 'installation-probe',
      setId: 1, challengeId: 1, itemRefs: [{ id: 1, definitionId: 1, pile: 'club' }],
      reward: { scope: 'set', type: 'pack', value: 1, count: 1, tradable: false }, rewardBaselineCount: 0,
      phase: 'save-pending', updatedAt: Date.now(), submitted: false, setTimesCompleted: 0 });
    if (hold === true) await new Promise(resolve => setTimeout(resolve, 4000));
    const record = await persistence.journal.read(scope);
    return { status: 'verified', persistedPreviously: !!previous, phase: record.phase, synthetic: true, eaRequests: 0 };
  });
  return result ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
}
