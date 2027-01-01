import { ownData } from '../../fc27/prelaunch-contract.js';
import { readFc27Context, readFc27CachedClub, readFc27CachedPile, snapshotFc27ClubPlayer } from './fc27-local-read.js';
import { readFc27RunnerPolicy, readFc27PuzzlePolicy } from './fc27-fsu-read.js';
import { readFc27SbcContract } from './fc27-sbc-contract.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';
import { createFc27StreamlinedStorageReader } from './fc27-streamlined-storage-read.js';
import { createFc27TransactionTransport, verifyFc27Methods } from './fc27-transaction-transport.js';
import { projectFc27PuzzleLayout, projectFc27PuzzleSquadBaseline, assertFc27PuzzleLayout } from './fc27-puzzle-layout.js';
import { synchronizeFc27PuzzleSquad, synchronizeFc27PuzzleConceptSquad, synchronizeFc27PurchasedPuzzleSquad } from './fc27-puzzle-page.js';
import { projectFc27PuzzleIntrinsicProtection } from '../../fc27/puzzle-material-policy.js';

const fail = reason => { throw new Error(reason); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const at = (root, path) => path.split('.').reduce((value, key) => ownData(value, key), root);
const protectedItem = item => ({ ...item, protected: item.special !== false || item.evolution !== false || item.cosmetic !== false });
const protectionFor = plan => ['puzzle-fill', 'puzzle-concept-draft'].includes(plan.kind)
  ? projectFc27PuzzleIntrinsicProtection(plan.challenge) : protectedItem;
const identity = value => Number.isSafeInteger(value) && value > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
export const FC27_SBC_EXECUTION_METHODS = Object.freeze([
  ['UTSquadBuildingChallengeDAO.prototype.getSets', '17c14dbd7d26929eb04ad616ef088bdc076ba3a81f08788aa83ccd239581ea2c'],
  ['UTSquadBuildingChallengeDAO.prototype.getChallengesForSet', '238c93154b271b36affb9e95eb5696d05471cc8d533294a0d0d8848c55e3b693'],
  ['UTSquadBuildingChallengeDAO.prototype.loadChallenge', '04f9ea36c9d79e8ce1f0b0f5e27c10deffb576aafbde4b33e905b99751c3e87e'],
  ['UTSquadBuildingChallengeDAO.prototype.saveChallenge', '5273c0f32805c49e91ca26e924a442048dcc5bc763d979c34c0919793a02d851'],
  ['UTSquadBuildingChallengeDAO.prototype.submitChallenge', '38539de9ad8d2aad8e429029f2cfc87539dc91ef662c0a892dcec5c67220afef'],
]);
export const FC27_SBC_CACHE_METHODS = Object.freeze([
  ['UTItemRepository.prototype.remove', 'e9e10aeb4b55d20100f4003c34df53d90cb2e9f2d21335419a2b5283d084c2e7'],
  ['UTClubRepository.prototype.resetStatsCacheTimestamp', 'a6bb2952a0915a650af1358a4e43d5b3baed01df16fa054652828c82a19bb776'],
  ['events.markClubCacheDirty', '9059b7d8d555643b025c9c6f2e956436da952e3e857720bdce9b4bff70e1de53'],
]);
function values(input, limit = 500) {
  const collection = ownData(input, '_collection') ?? input;
  if (!collection || typeof collection !== 'object') return fail('FC27_PROVIDER_RESPONSE_UNVERIFIED');
  const keys = Object.getOwnPropertyNames(collection).filter(key => key !== 'length');
  if (keys.length > limit) return fail('FC27_PROVIDER_RESPONSE_UNVERIFIED');
  return keys.map(key => ownData(collection, key));
}
function success(reply) {
  if (ownData(reply, 'success') !== true || ownData(reply, 'status') !== 200) return fail('FC27_PROVIDER_READ_UNCONFIRMED');
  const data = ownData(reply, 'response');
  if (!data || typeof data !== 'object') return fail('FC27_PROVIDER_RESPONSE_UNVERIFIED');
  return data;
}
export function projectFc27OwnedPackCount(root, response, reward) {
  const packs = ownData(response, 'purchase');
  if (!Array.isArray(packs) || packs.length > 10000 || at(root, 'PurchaseDisplayGroup.MYPACKS') !== 'mypacks') {
    return fail('FC27_REWARD_BASELINE_UNVERIFIED');
  }
  let total = 0;
  for (const pack of packs) {
    const group = ownData(ownData(pack, 'displayGroup'), 'value');
    if (typeof group !== 'string') return fail('FC27_REWARD_BASELINE_UNVERIFIED');
    if (group !== 'mypacks') continue;
    if (!identity(ownData(pack, 'id'))) return fail('FC27_REWARD_BASELINE_UNVERIFIED');
    if (pack.id !== reward.value) continue;
    if (ownData(pack, 'packType') !== 'CARDPACK' || ownData(pack, 'untradeable') !== !reward.tradable
        || !count(ownData(pack, 'quantity')) || pack.quantity > 10000) return fail('FC27_REWARD_BASELINE_UNVERIFIED');
    total += pack.quantity;
  }
  if (total > 10000) return fail('FC27_REWARD_BASELINE_UNVERIFIED');
  return total;
}
export function projectFc27Submission(reply, target) {
  const data = ownData(reply, 'response');
  const status = ownData(reply, 'status');
  const squads = ownData(data, 'squads');
  const rawWarnings = ownData(data, 'itemViolations');
  let warnings = [];
  if (Array.isArray(squads)) warnings = squads.map(warning => ({ name: ownData(warning, 'squad'), itemIds: ownData(warning, 'playerList') }));
  else if (Array.isArray(rawWarnings)) warnings = rawWarnings;
  warnings = warnings.slice(0, 30).map(warning => ({
    name: typeof ownData(warning, 'name') === 'string' && /^[A-Za-z0-9_ -]{1,80}$/.test(warning.name) ? warning.name : 'UNKNOWN',
    itemIds: Array.isArray(ownData(warning, 'itemIds')) ? warning.itemIds.filter(identity).slice(0, 30) : [],
  }));
  if (ownData(reply, 'success') === true && status === 200 && squads === undefined && rawWarnings === undefined
      && ownData(data, 'setId') === target.setId && ownData(data, 'challengeId') === target.challengeId) {
    return { status: 'confirmed', ...target };
  }
  // 409/explicit client rejection cannot authorize skipValidation or a retry.
  if ([400, 401, 403, 404, 409, 429].includes(status) && ownData(reply, 'success') === false
      || ownData(reply, 'success') === true && status === 200 && Array.isArray(squads) && squads.length > 0) {
    return { status: 'rejected', ...target, code: status, warnings };
  }
  return { status: 'unknown', ...target, code: Number.isInteger(status) ? status : null, warnings };
}

export async function createFc27TraditionalProvider(root, { canWrite = () => false, daily = false, current, checkDaily } = {}) {
  const context = readFc27Context(root);
  const runtime = await verifyFc27Methods(root, FC27_SBC_EXECUTION_METHODS);
  const cacheRuntime = await verifyFc27Methods(root, FC27_SBC_CACHE_METHODS);
  const transport = await createFc27TransactionTransport(root, { canWrite, dailyStart:daily });
  const club = await createFc27ClubReadTransport(root);
  const dao = at(root, 'services.SBC.sbcDAO');
  const functions = Object.fromEntries(FC27_SBC_EXECUTION_METHODS.map(([path]) => {
    const key = path.split('.').at(-1);
    const fn = at(root, path);
    if (dao?.[key] !== fn) return fail('FC27_TRANSACTION_RUNTIME_CHANGED');
    return [key, fn];
  }));
  let lastRead = -Infinity;
  let stopped = false;
  let savedRead = null;
  const replacementBaselines = new WeakMap();
  const assertReplacementBaseline = (plan, loaded, baseline) => {
    const binding = replacementBaselines.get(baseline);
    const target = { setId: plan.challenge.setId, challengeId: plan.challenge.id };
    if (!binding || !same(binding.target, target) || Date.now() - binding.observedAt < 0
        || Date.now() - binding.observedAt > 15000) return fail('FC27_PUZZLE_SERVER_BASELINE_UNVERIFIED');
    assertFc27PuzzleLayout(plan, binding.layout);
    if (!same(projectFc27PuzzleSquadBaseline(root, loaded, target), binding.slots)) return fail('FC27_PUZZLE_SERVER_SQUAD_CHANGED');
  };
  const assert = () => {
    if (stopped || !same(context, readFc27Context(root)) || at(root, 'services.SBC.sbcDAO') !== dao
        || Object.keys(functions).some(key => dao[key] !== functions[key])) return fail('FC27_TRANSACTION_CONTEXT_CHANGED');
    runtime(); cacheRuntime(); transport.assert();
  };
  const dirtyCache = () => {
    assert(); root.events.markClubCacheDirty('FC27 traditional SBC');
    if (at(root, 'info.base.clubCache.localDirty') !== true) return fail('FC27_CACHE_RECONCILIATION_UNCONFIRMED');
  };
  const reconcileCache = refs => {
    assert();
    const repo = at(root, 'repositories.Item.club');
    const items = ownData(repo, 'items');
    const collection = ownData(items, '_collection');
    if (!collection || items.remove !== at(root, 'UTItemRepository.prototype.remove')
        || repo.resetStatsCacheTimestamp !== at(root, 'UTClubRepository.prototype.resetStatsCacheTimestamp')) {
      return fail('FC27_CACHE_RECONCILIATION_UNCONFIRMED');
    }
    const cached = refs.map(ref => ({ ref, item: ownData(collection, String(ref.id)) }));
    // Validate every exact identity before any local removal; never remove by definition.
    if (cached.some(({ ref, item }) => item && (ownData(item, 'id') !== ref.id
        || ownData(item, 'definitionId') !== ref.definitionId))) return fail('FC27_CACHE_RECONCILIATION_UNCONFIRMED');
    dirtyCache();
    for (const { ref, item } of cached) if (item) items.remove(ref.id);
    repo.resetStatsCacheTimestamp();
    if (refs.some(ref => ownData(collection, String(ref.id)) !== undefined)) return fail('FC27_CACHE_RECONCILIATION_UNCONFIRMED');
  };
  const readDao = async (key, args) => {
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 800 - (Date.now() - lastRead))));
    assert(); lastRead = Date.now();
    return new Promise((resolve, reject) => {
      let observable; let done = false; const owner = {};
      const finish = (error, value) => {
        if (done) return;
        done = true; clearTimeout(timer);
        try { observable?.unobserve(owner); } catch { /* Our detached read only. */ }
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error('FC27_PROVIDER_READ_TIMEOUT')), 11000);
      try {
        observable = functions[key].apply(dao, args);
        observable.observe(owner, (_sender, reply) => {
          if (done) return;
          try { assert(); finish(null, success(reply)); } catch (error) { finish(error); }
        });
      } catch { finish(new Error('FC27_PROVIDER_READ_UNCONFIRMED')); }
    });
  };
  const snapshotOwned = (item, kind) => {
    const snapshot = snapshotFc27ClubPlayer(item, root);
    // Read the actual saved entity pile, never the expected plan pile. Keep
    // the shared Club projection and ordinary Runner semantics unchanged.
    const storage = at(root, 'ItemPile.STORAGE');
    return ['puzzle-fill', 'puzzle-fill-recovery', 'puzzle-concept-draft'].includes(kind)
      && identity(storage) && ownData(item, 'utasPile') === storage
      ? { ...snapshot, pile: 'storage' } : snapshot;
  };
  const freshRefs = async (refs, allowStorage = false) => {
    assert();
    if (!Array.isArray(refs) || refs.length < 1 || refs.length > 11 || refs.some(ref => !identity(ref.id)
        || !identity(ref.definitionId) || !(allowStorage ? ['club', 'storage'] : ['club']).includes(ref.pile))
        || new Set(refs.map(ref => ref.id)).size !== refs.length
        || new Set(refs.map(ref => ref.definitionId)).size !== refs.length) return fail('FC27_EXACT_ITEMS_CHANGED');
    if (allowStorage && refs.some(ref => ref.pile === 'storage')) {
      const clubRefs = refs.filter(ref => ref.pile === 'club');
      const items = clubRefs.length ? await freshRefs(clubRefs) : [];
      assert();
      const storage = await createFc27StreamlinedStorageReader(root);
      assert();
      const stored = await storage.read();
      assert();
      const matched = refs.map(ref => (ref.pile === 'club' ? items : stored).find(item =>
        item.id === ref.id && item.definitionId === ref.definitionId && item.pile === ref.pile));
      if (matched.some(item => !item)) return fail('FC27_EXACT_ITEMS_CHANGED');
      return matched.map(protectedItem);
    }
    const read = definitionIds => club.readPage({ start: 0, count: 250, definitionIds });
    const exact = (items, requested, { allowUnrequested = false } = {}) => {
      if (!Array.isArray(items)) return { mismatch: 'club-response-shape' };
      if (new Set(items.map(item => item.id)).size !== items.length) return { mismatch: 'club-response-duplicate-id' };
      if (!allowUnrequested && items.some(item => !requested.some(ref => ref.definitionId === item.definitionId))) {
        return { mismatch: 'club-response-unexpected-version' };
      }
      if (items.some(item => requested.some(ref => ref.id === item.id && ref.definitionId !== item.definitionId))) {
        return { mismatch: 'club-response-unexpected-version' };
      }
      const selected = requested.map(ref => items.find(item => item.id === ref.id && item.definitionId === ref.definitionId));
      if (selected.every(Boolean)) return { items: selected.map(protectedItem) };
      return { mismatch: items.length >= 250 ? 'club-response-page-full' : 'club-response-item-missing' };
    };
    // A bounded native query also proves absence when FSU ready would return cached=true.
    // Some EA responses do not preserve a multi-definition filter. Retry only that
    // exact read one definition at a time; identity and response-shape guards stay
    // strict, and no fallback uses the shared Club cache.
    const bulk = await read(refs.map(ref => ref.definitionId));
    assert();
    // An empty Club response is valid during post-submit reconciliation: it
    // proves that none of the consumed refs remains in Club.
    if (bulk.length === 0) return [];
    const selected = exact(bulk, refs);
    if (selected.items) return selected.items;
    const recovered = [];
    for (const ref of refs) {
      const rows = await read([ref.definitionId]);
      assert();
      const match = exact(rows, [ref], { allowUnrequested: true });
      if (!match.items) {
        const error = new Error('FC27_EXACT_ITEMS_CHANGED'); error.mismatch = match.mismatch; throw error;
      }
      recovered.push(match.items[0]);
    }
    return recovered;
  };
  const rewardCount = async reward => projectFc27OwnedPackCount(root, success(await transport.request('packs')), reward);
  const unassigned = async () => {
    const response = success(await transport.request('unassigned'));
    const items = ownData(response, 'itemData');
    if (!Array.isArray(items) || items.length > 10000) return fail('FC27_UNASSIGNED_UNVERIFIED');
    return items.length === 0;
  };
  const readInputs = async plan => {
    assert();
    const maxRating = plan.policy?.maxRating ?? plan.maxRating ?? 74;
    const readPolicy = daily || /^puzzle-/.test(plan?.kind ?? '') ? readFc27PuzzlePolicy : readFc27RunnerPolicy;
    const before = readPolicy(root, maxRating);
    const result = await readFc27SbcContract(root, { setId: plan.set?.id ?? plan.setId, daily, current });
    assert();
    if (daily && result.status !== 'observed' && ['FC27_REQUIREMENT_UNSUPPORTED','FC27_DAILY_CUSTOM_LAYOUT','FC27_DAILY_SLOT_MISMATCH',
      'FC27_CHALLENGE_UNVERIFIED','FC27_REQUIREMENTS_UNVERIFIED','FC27_DAILY_SET_CHANGED'].includes(result.reason))
      return fail(result.reason);
    if (result.status !== 'observed' || !result.methods.saveChallenge || !result.methods.submitChallenge) return fail('FC27_PROVIDER_CONTRACT_UNVERIFIED');
    const unassignedClear = await unassigned();
    const policy = readPolicy(root, maxRating);
    if (!same(before, policy)) return fail('FC27_ATTEMPT_INPUTS_CHANGED');
    const input = { contract: result.contract, policy, unassignedClear, ...(daily ? { observed: result.observed } : {}) };
    if (daily && checkDaily) checkDaily(input, result.catalogue);
    return input;
  };
  const targetOf = plan => ({ setId: plan.set.id, challengeId: plan.challenge.id });
  const observeRecovery = async record => {
    const present = await freshRefs(record.itemRefs);
    const data = await readDao('getSets', []);
    const sets = values(ownData(data, 'sets')).filter(set => ownData(set, 'id') === record.setId);
    if (sets.length !== 1 || !count(ownData(sets[0], 'timesCompleted'))) return fail('FC27_RECONCILIATION_UNCONFIRMED');
    const challenges = values(ownData(await readDao('getChallengesForSet', [record.setId]), 'challenges'), 50);
    if (challenges.length !== 1 || ownData(challenges[0], 'id') !== record.challengeId
        || ownData(challenges[0], 'setId') !== record.setId) return fail('FC27_RECONCILIATION_UNCONFIRMED');
    const awards = [['set', sets[0]], ['challenge', challenges[0]]].flatMap(([scope, entity]) =>
      values(ownData(entity, 'awards'), 6).map(reward => ({ scope,
        ...Object.fromEntries(['type', 'value', 'count', 'tradable'].map(key => [key, ownData(reward, key)])) })));
    if (awards.length !== 1 || !same(awards[0], record.reward)) return fail('FC27_RECONCILIATION_UNCONFIRMED');
    const packCount = await rewardCount(record.reward);
    const unassignedClear = await unassigned();
    assert();
    return { context, fresh: true, observedAt: Date.now(), setId: record.setId, challengeId: record.challengeId,
      present: present.map(({ id, definitionId, pile }) => ({ id, definitionId, pile })),
      setTimesCompleted: sets[0].timesCompleted, packId: record.reward.value, packCount, unassignedClear };
  };
  return Object.freeze({
    capabilities: Object.freeze({ verified: true, submitWithoutSave: true, liveAcceptanceVerified: false }),
    async startDaily(challengeId) {
      assert();
      if (!daily || !identity(challengeId) || canWrite() !== true || !await unassigned()) return fail('FC27_DAILY_START_BLOCKED');
      // Same path as loadChallenge(id,false), without queued retries. The
      // response is never used to authorize a save: read the new state via GET.
      const reply = await transport.request('start-daily',{challengeId});
      assert();
      if (ownData(reply,'success') !== true || ownData(reply,'status') !== 200 ||
          !ownData(ownData(reply,'response'),'squad')) return fail('FC27_DAILY_START_UNCONFIRMED');
    },
    async saveConceptDraft(plan, beforeWrite, beforeDispatch, { previousSlots = null, replaceBaseline = null } = {}) {
      assert();
      if (canWrite() !== true || plan?.kind !== 'puzzle-concept-draft' || plan.status !== 'prepared'
          || typeof beforeWrite !== 'function' || typeof beforeDispatch !== 'function'
          || !Array.isArray(plan.slots) || plan.slots.length !== 11) return fail('FC27_SAVE_INPUT_UNVERIFIED');
      const loaded = ownData(await readDao('loadChallenge', [plan.challenge.id, true]), 'squad');
      const layout = projectFc27PuzzleLayout(root, loaded, { setId: plan.challenge.setId, challengeId: plan.challenge.id });
      assertFc27PuzzleLayout(plan, layout);
      if (replaceBaseline !== null) {
        if (previousSlots !== null) return fail('FC27_SAVE_INPUT_UNVERIFIED');
        assertReplacementBaseline(plan, loaded, replaceBaseline);
      } else if (previousSlots !== null) {
        if (!Array.isArray(previousSlots) || previousSlots.length !== 11
            || previousSlots.some((ref, index) => {
              const item = ownData(ownData(loaded, '_players')?.[index], '_item');
              return ref ? ownData(item, 'id') !== (ref.kind === 'concept' ? ref.definitionId : ref.id)
                || ownData(item, 'definitionId') !== ref.definitionId || ownData(item, 'concept') !== (ref.kind === 'concept')
                : ![0, -1].includes(ownData(item, 'id'));
            })) return fail('FC27_BUY_SQUAD_CHANGED');
      } else if (!layout.squadEmpty) return fail('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
      const refs = plan.slots.filter(Boolean);
      if (refs.length !== layout.requiredPlayerCount || new Set(refs.map(ref => ref.definitionId)).size !== refs.length
          || refs.some(ref => !identity(ref.definitionId) || !['owned', 'concept'].includes(ref.kind)
            || plan.slots[ref.slot] !== ref || plan.challenge.brickIndices.includes(ref.slot)
            || ref.kind === 'owned' && (!identity(ref.id) || !['club', 'storage'].includes(ref.pile))
            || ref.kind === 'concept' && (ref.id !== undefined || ref.catalogRef !== `fc27:${ref.definitionId}`))) return fail('FC27_SAVE_INPUT_UNVERIFIED');
      const players = ownData(loaded, '_players').map((slot, index) => {
        const ref = plan.slots[index];
        return { index, itemData: { id: ref ? ref.kind === 'concept' ? ref.definitionId : ref.id : ownData(ownData(slot, '_item'), 'id'),
          dream: ref?.kind === 'concept' } };
      });
      if (beforeWrite() !== true) return fail('FC27_CONCEPT_INPUTS_CHANGED');
      const reply = await transport.request(refs.some(ref => ref.kind === 'concept') ? 'save-concept' : 'save', { challengeId: plan.challenge.id, players,
        simpleBrickIndices: plan.challenge.brickIndices,
        conceptSlots: refs.filter(ref => ref.kind === 'concept').map(({ slot, definitionId }) => ({ slot, definitionId })) }, beforeDispatch);
      assert();
      return { setId: plan.challenge.setId, challengeId: plan.challenge.id,
        status: ownData(reply, 'success') === true && ownData(reply, 'status') === 200 ? 'confirmed' : 'unknown' };
    },
    async readConceptDraft(plan) {
      savedRead = null;
      if (plan?.kind !== 'puzzle-concept-draft') return fail('FC27_SAVE_INPUT_UNVERIFIED');
      const squad = ownData(await readDao('loadChallenge', [plan.challenge.id, true]), 'squad');
      const target = { setId: plan.challenge.setId, challengeId: plan.challenge.id };
      const layout = projectFc27PuzzleLayout(root, squad, target);
      assertFc27PuzzleLayout(plan, layout);
      const slots = ownData(squad, '_players'); const owned = []; const concepts = [];
      const projectProtection = protectionFor(plan);
      const playable = index => index < 11 && !plan.challenge.brickIndices.includes(index);
      const occupied = slots.slice(0, 11).filter((slot, index) => playable(index)
        && Number(ownData(ownData(slot, '_item'), 'id')) > 0).length;
      // A user may deliberately clear a previously saved concept squad. This
      // is different from a partial/manual edit: an unambiguous empty server
      // squad is safe to abandon and re-plan on the next trusted click.
      if (occupied === 0) return fail('FC27_CONCEPT_SQUAD_CLEARED');
      if (occupied !== plan.slots.filter(Boolean).length) return fail('FC27_CONCEPT_SQUAD_MANUAL_EDITED');
      const identityMatches = plan.slots.filter(Boolean).every(ref => {
        const item = ownData(slots[ref.slot], '_item');
        return ownData(item, 'definitionId') === ref.definitionId
          && ownData(item, 'concept') === (ref.kind === 'concept')
          && ownData(item, 'id') === (ref.kind === 'concept' ? ref.definitionId : ref.id);
      });
      if (!identityMatches) return fail('FC27_CONCEPT_SQUAD_MANUAL_EDITED');
      for (const ref of plan.slots.filter(Boolean)) {
        const item = ownData(slots[ref.slot], '_item');
        if (ref.kind === 'owned') owned.push({ ...projectProtection(snapshotOwned(item, plan.kind)), slot: ref.slot });
        else {
          // EA's saved concept entity must reproduce the catalog facts used by
          // the solver, including alternative positions and eligibility groups.
          const expected = plan.purchases.find(entry => entry.definitionId === ref.definitionId);
          const snapshot = snapshotFc27ClubPlayer(item, root);
          for (const key of ['rating', 'rarity', 'nationId', 'leagueId', 'teamId', 'positions', 'groups', 'special', 'evolution', 'cosmetic']) {
            if (!same(snapshot[key], expected?.[key])) return fail('FC27_CONCEPT_READBACK_UNVERIFIED');
          }
          concepts.push({ slot: ref.slot, definitionId: ref.definitionId });
        }
      }
      savedRead = { target, squad, concepts: true, observedAt: Date.now() };
      return { ...target, context, fresh: true, observedAt: savedRead.observedAt, owned, concepts, layout };
    },
    async syncConceptDraft(plan, previousSlots = null) {
      const read = savedRead; savedRead = null; assert();
      if (!read?.concepts || read.target.setId !== plan.challenge.setId || read.target.challengeId !== plan.challenge.id
          || Date.now() - read.observedAt < 0 || Date.now() - read.observedAt > 15000) return fail('FC27_PUZZLE_PAGE_SYNC_UNCONFIRMED');
      if (previousSlots !== null) return synchronizeFc27PurchasedPuzzleSquad(root, read.target, read.squad,
        plan.slots.filter(Boolean), previousSlots.filter(Boolean), assert);
      return synchronizeFc27PuzzleConceptSquad(root, read.target, read.squad, plan.slots.filter(Boolean), assert);
    },
    async prepareInputs(options) {
      const input = await readInputs(options);
      if (!input.unassignedClear) return fail('FC27_UNASSIGNED_NOT_CLEAR');
      const cached = readFc27CachedClub(root);
      const items = ['puzzle-fill', 'puzzle-concept-draft'].includes(options.kind)
        ? [...cached.items, ...readFc27CachedPile(root, 'storage').items] : cached.items;
      if (new Set(items.map(item => item.id)).size !== items.length) return fail('FC27_INVENTORY_IDENTITY_CONFLICT');
      return { ...input, inventory: { schema: 1, context, kind: 'normalized-inventory', status: 'provisional',
        items: items.map(protectedItem) } };
    },
    readInputs,
    async readPuzzleBaseline(plan) {
      if (!['puzzle-fill', 'puzzle-concept-draft'].includes(plan?.kind)) return fail('FC27_SAVE_INPUT_UNVERIFIED');
      const loaded = ownData(await readDao('loadChallenge', [plan.challenge.id, true]), 'squad');
      const target = { setId: plan.challenge.setId, challengeId: plan.challenge.id };
      const layout = projectFc27PuzzleLayout(root, loaded, target);
      assertFc27PuzzleLayout(plan, layout);
      const slots = projectFc27PuzzleSquadBaseline(root, loaded, target);
      const baseline = Object.freeze({ target: Object.freeze(target), slots: Object.freeze(slots.map(ref => ref && Object.freeze(ref))) });
      replacementBaselines.set(baseline, { target, slots, layout, observedAt: Date.now() });
      return baseline;
    },
    async validateItems(plan) {
      const items = await freshRefs(plan.selected, ['puzzle-fill', 'puzzle-fill-recovery', 'puzzle-concept-draft'].includes(plan.kind));
      return { context, fresh: true, observedAt: Date.now(),
        items: ['puzzle-fill', 'puzzle-concept-draft'].includes(plan.kind) ? items.map(protectionFor(plan)) : items };
    },
    assertCurrent() { assert(); return true; },
    async readSquadState(plan) {
      const loaded = ownData(await readDao('loadChallenge', [plan.challenge.id, true]), 'squad');
      const slots = ownData(loaded, '_players');
      if (plan.kind === 'puzzle-fill') assertFc27PuzzleLayout(plan, projectFc27PuzzleLayout(root, loaded,
        { setId: plan.challenge.setId, challengeId: plan.challenge.id }));
      if (!Array.isArray(slots) || slots.length < 11 || slots.length > 32
          || !same(ownData(loaded, 'simpleBrickIndices'), daily || ['puzzle-fill', 'puzzle-fill-recovery'].includes(plan.kind)
            ? plan.challenge.brickIndices : []) || !same(ownData(loaded, 'customBrickIndices'), [])) {
        return fail('FC27_SQUAD_STATE_UNVERIFIED');
      }
      const ids = slots.map(slot => ownData(ownData(slot, '_item'), 'id'));
      if (ids.some((id, index) => !Number.isSafeInteger(id) || ownData(slots[index], 'index') !== index
          || (index >= 11 || plan.challenge.brickIndices.includes(index)) && ![0, -1].includes(id))) return fail('FC27_SQUAD_STATE_UNVERIFIED');
      return { context, fresh: true, observedAt: Date.now(), setId: plan.challenge.setId,
        challengeId: plan.challenge.id, squadEmpty: ids.every(id => id === 0 || id === -1),
        ...(plan.kind === 'puzzle-fill' ? { layout: projectFc27PuzzleLayout(root, loaded,
          { setId: plan.challenge.setId, challengeId: plan.challenge.id }) } : {}) };
    },
    async readRewardBaseline(plan) { return { context, fresh: true, packId: plan.rewards[0].value, count: await rewardCount(plan.rewards[0]) }; },
    async save(plan, beforeWrite = null, beforeDispatch = null, { replaceBaseline = null } = {}) {
      assert();
      if (canWrite() !== true || !daily && plan.kind !== 'puzzle-fill' && plan.challenge.brickIndices.length) return fail('FC27_SAVE_INPUT_UNVERIFIED');
      const loaded = ownData(await readDao('loadChallenge', [plan.challenge.id, true]), 'squad');
      const slots = ownData(loaded, '_players');
      if (plan.kind === 'puzzle-fill') assertFc27PuzzleLayout(plan, projectFc27PuzzleLayout(root, loaded,
        { setId: plan.challenge.setId, challengeId: plan.challenge.id }));
      if (!Array.isArray(slots) || slots.length < 11 || slots.length > 32
          || !same(ownData(loaded, 'simpleBrickIndices'), daily || plan.kind === 'puzzle-fill' ? plan.challenge.brickIndices : [])
          || !same(ownData(loaded, 'customBrickIndices'), [])) {
        return fail('FC27_SAVE_INPUT_UNVERIFIED');
      }
      if (replaceBaseline !== null) {
        if (plan.kind !== 'puzzle-fill') return fail('FC27_SAVE_INPUT_UNVERIFIED');
        assertReplacementBaseline(plan, loaded, replaceBaseline);
      }
      const players = slots.map((slot, index) => {
        const selected = plan.selected.find(item => item.slot === index);
        const emptyId = ownData(ownData(slot, '_item'), 'id');
        const playable = index < 11 && !plan.challenge.brickIndices.includes(index);
        if (ownData(slot, 'index') !== index || playable && !selected
            || !playable && (selected || ![0, -1].includes(emptyId))) {
          return fail('FC27_SAVE_INPUT_UNVERIFIED');
        }
        if ((daily || plan.kind === 'puzzle-fill') && replaceBaseline === null && ![0, -1].includes(emptyId)) return fail('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
        return { index, itemData: { id: selected?.id ?? emptyId, dream: false } };
      });
      if (typeof beforeWrite === 'function' && beforeWrite() !== true) return fail('FC27_PUZZLE_FILL_INPUTS_CHANGED');
      const reply = await transport.request('save', { challengeId: plan.challenge.id,
        players, simpleBrickIndices: daily || plan.kind === 'puzzle-fill' ? plan.challenge.brickIndices : [] }, beforeDispatch);
      assert();
      return { ...targetOf(plan), status: ownData(reply, 'success') === true && ownData(reply, 'status') === 200 ? 'confirmed' : 'unknown' };
    },
    async readSavedSquad(plan) {
      savedRead = null;
      const response = await readDao('loadChallenge', [plan.challenge.id, true]);
      const squad = ownData(response, 'squad');
      const slots = ownData(squad, '_players');
      if (plan.kind === 'puzzle-fill') assertFc27PuzzleLayout(plan, projectFc27PuzzleLayout(root, squad,
        { setId: plan.challenge.setId, challengeId: plan.challenge.id }));
      if (!Array.isArray(slots) || slots.length < 11 || slots.length > 32
          || !same(ownData(squad, 'simpleBrickIndices'), daily || ['puzzle-fill', 'puzzle-fill-recovery'].includes(plan.kind)
            ? plan.challenge.brickIndices : []) || !same(ownData(squad, 'customBrickIndices'), [])
          || !daily && !['puzzle-fill', 'puzzle-fill-recovery'].includes(plan.kind) && plan.challenge.brickIndices.length) return fail('FC27_SAVED_SQUAD_UNVERIFIED');
      const items = [], projectProtection = protectionFor(plan);
      for (let index = 0; index < slots.length; index++) {
        if (ownData(slots[index], 'index') !== index) return fail('FC27_SAVED_SQUAD_UNVERIFIED');
        const item = ownData(slots[index], '_item');
        if (index < 11 && !plan.challenge.brickIndices.includes(index)) {
          if (plan.kind !== 'puzzle-fill-recovery' || ![0, -1].includes(ownData(item, 'id'))) {
            items.push({ ...projectProtection(snapshotOwned(item, plan.kind)), slot: index });
          }
        }
        else if (![0, -1].includes(ownData(item, 'id'))) return fail('FC27_SAVED_SQUAD_UNVERIFIED');
      }
      savedRead = { target: targetOf(plan), squad, items, observedAt: Date.now() };
      return { context, fresh: true, observedAt: savedRead.observedAt, ...targetOf(plan), squadEmpty: items.length === 0,
        ready: items.length === 11 - plan.challenge.brickIndices.length, items,
        ...(plan.kind === 'puzzle-fill' ? { layout: projectFc27PuzzleLayout(root, squad,
          { setId: plan.challenge.setId, challengeId: plan.challenge.id }) } : {}) };
    },
    async syncSavedSquad(plan) {
      assert();
      const read = savedRead; savedRead = null;
      if (!['puzzle-fill', 'puzzle-fill-recovery'].includes(plan.kind) || !read
          || !same(read.target, targetOf(plan)) || Date.now() - read.observedAt < 0 || Date.now() - read.observedAt > 15000
          || read.items.length !== plan.selected.length || !plan.selected.every(ref => read.items.some(item =>
            item.id === ref.id && item.definitionId === ref.definitionId && item.slot === ref.slot && item.pile === ref.pile))) {
        return fail('FC27_PUZZLE_PAGE_SYNC_UNCONFIRMED');
      }
      const result = await synchronizeFc27PuzzleSquad(root, read.target, read.squad, plan.selected, assert);
      assert(); return result;
    },
    async submit(plan, options) {
      assert();
      if (options?.skipValidation !== false || canWrite() !== true) return fail('FC27_LIVE_DISABLED');
      dirtyCache();
      return projectFc27Submission(await transport.request('submit', targetOf(plan)), targetOf(plan));
    },
    async reconcile(plan, _receipt, baseline) {
      const record = { ...targetOf(plan), itemRefs: plan.selected, reward: plan.rewards[0] };
      const evidence = await observeRecovery(record);
      if (evidence.present.length === 0 && evidence.setTimesCompleted === plan.set.timesCompleted + 1) reconcileCache(plan.selected);
      if (evidence.unassignedClear !== true) return fail('FC27_RECONCILIATION_UNCONFIRMED');
      return { ...evidence, progressConfirmed: evidence.setTimesCompleted === plan.set.timesCompleted + 1,
        consumed: evidence.present.length === 0 ? plan.selected.map(({ id, definitionId, pile }) => ({ id, definitionId, pile })) : [],
        rewardDelta: evidence.packCount - baseline.count };
    },
    observeRecovery,
    async reconcileRecoveredCache(record, evidence) {
      assert();
      if (evidence.context !== context || evidence.fresh !== true || evidence.present.length !== 0
          || Date.now() - evidence.observedAt > 15000 || evidence.setId !== record.setId
          || evidence.challengeId !== record.challengeId || evidence.setTimesCompleted !== record.setTimesCompleted + 1) {
        return fail('FC27_CACHE_RECONCILIATION_UNCONFIRMED');
      }
      reconcileCache(record.itemRefs);
    },
    cancel() { stopped = true; transport.cancel(); },
  });
}
