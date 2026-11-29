import { createFc27ClubReadTransport } from './fc27-club-read.js';
import { createFc27StreamlinedStorageReader } from './fc27-streamlined-storage-read.js';
import { readFc27Context } from './fc27-local-read.js';
import { locateFc27StreamlinedPage, projectFc27StreamlinedChallenge, assertFc27StreamlinedPolicy,
  projectFc27StreamlinedItem, createFc27StreamlinedMatcher } from './fc27-streamlined-read.js';
import { filterStreamlinedItems } from '../../streamlined/eligibility.js';
import { assertStreamlinedPlan } from '../../streamlined/plan.js';
import { integer, same, fail } from '../../streamlined/contract.js';

// Fresh, selected-material read only. No shared cache updates or contribution.
export function createFc27StreamlinedValidator(root, { now = () => Date.now(),
  createTransport = createFc27ClubReadTransport, createStorage = createFc27StreamlinedStorageReader,
  readProgress = null, nativeReauth = false, purchaseVerifier = null } = {}) {
  let busy = false;
  return Object.freeze({ async verify(plan, batch, submittedScore, { onProgress = () => {}, stopped = () => false } = {}) {
    if (busy) fail('BUSY');
    busy = true;
    try {
      assertStreamlinedPlan(plan);
      const expected = plan.batches[batch?.index]?.map(item => ({ id: item.id, definitionId: item.definitionId, points: item.points, pile: item.pile,
        ...(item.executionPile ? { executionPile: item.executionPile } : {}) }));
      if (!expected || !same(expected, batch.refs) || !integer(submittedScore, plan.challenge.submittedScore, plan.challenge.targetScore - 1)) fail('PLAN_CHANGED');
      const page = locateFc27StreamlinedPage(root);
      const expectedChallenge = { ...plan.challenge, submittedScore,
        remainingScore: Math.max(0, plan.challenge.targetScore - submittedScore) };
      // Owned DAO writes do not mutate the page cache. A provider can supply
      // a fresh progress reader for later batches; stale page score alone can
      // neither grant nor veto that next batch. All other page facts stay bound.
      const pageChallenge = page && projectFc27StreamlinedChallenge(page, plan.context);
      let fresh = null;
      if (typeof readProgress === 'function') {
        fresh = await readProgress(plan.challenge, { onProgress, stopped });
        if (fresh?.fresh !== true || !integer(fresh.observedAt) || fresh.observedAt > now()
            || now() - fresh.observedAt > 15000 || !same(fresh.challenge, expectedChallenge)) fail('PROGRESS_CHANGED');
        if (!same(pageChallenge, { ...expectedChallenge, submittedScore: pageChallenge.submittedScore,
          remainingScore: pageChallenge.remainingScore })) fail('PROGRESS_CHANGED');
      }
      const check = () => {
        if (stopped()) fail('CANCELLED');
        const current = locateFc27StreamlinedPage(root);
        if (!current || current.controller !== page?.controller || !same(readFc27Context(root), plan.context)) fail('CONTEXT_CHANGED');
        const challenge = projectFc27StreamlinedChallenge(current, plan.context);
        if (!same(challenge, fresh ? pageChallenge : expectedChallenge)
            || fresh && now() - fresh.observedAt > 15000) fail('PROGRESS_CHANGED');
        if (challenge.endTime > 0 && challenge.endTime * 1000 <= now()) fail('CHALLENGE_EXPIRED');
        assertFc27StreamlinedPolicy(root, plan.policy, batch.refs.map(ref => ({ ...ref, source: 'inventory' })));
      };
      check();
      const entities = new Map();
      let repeatedEntityIds = null;
      let repeatedEntitySeen = null;
      const onEntity = entity => {
        if (entities.has(entity.id)) {
          // EA occasionally omits a selected card from a multi-definition
          // Club response. The exact-definition fallback below may return the
          // same physical entity again. Permit that one replay while keeping
          // duplicate rows and version changes fail-closed.
          if (repeatedEntityIds?.has(entity.id) && !repeatedEntitySeen.has(entity.id)
              && entities.get(entity.id)?.definitionId === entity.definitionId) {
            repeatedEntitySeen.add(entity.id);
            return;
          }
          fail('IDENTITY_CONFLICT');
        }
        entities.set(entity.id, entity);
      };
      const effectivePile = ref => ref.executionPile ?? ref.pile;
      const selectedById = new Map(batch.refs.map(ref => [ref.id, ref]));
      const clubRefs = batch.refs.filter(ref => effectivePile(ref) === 'club');
      const transport = clubRefs.length ? await createTransport(root, { nativeReauth, onEntity }) : null;
      const ids = [...new Set(clubRefs.map(ref => ref.definitionId))];
      let requests = 0;
      const validateRows = (rows, definitionIds) => {
        if (!Array.isArray(rows) || rows.length > 250) fail('FRESH_ENTITY_UNVERIFIED');
        const wrongSelectedPile = row => selectedById.has(row?.id)
          && (row.pile !== 'club' || effectivePile(selectedById.get(row.id)) !== 'club');
        if (rows.some(row => !row || !integer(row.id, 1) || !integer(row.definitionId, 1)
            || selectedById.has(row.id) && selectedById.get(row.id).definitionId !== row.definitionId
            || wrongSelectedPile(row) || entities.get(row.id)?.definitionId !== row.definitionId)) {
          const error = Error('FC27_STREAMLINED_FRESH_ENTITY_UNVERIFIED');
          error.evidence = { phase: 'selected-club-read', rows: rows.length,
            unexpectedVersion: rows.filter(row => !definitionIds.includes(row?.definitionId)).length,
            wrongPile: rows.filter(wrongSelectedPile).length,
            identityMismatch: rows.filter(row => !row || !integer(row.id, 1) || !integer(row.definitionId, 1)
              || selectedById.has(row.id) && selectedById.get(row.id).definitionId !== row.definitionId).length,
            factoryMismatch: rows.filter(row => entities.get(row?.id)?.definitionId !== row?.definitionId).length };
          throw error;
        }
      };
      const purchasedIds = new Set(plan.batches[batch.index].filter(item => item.purchaseReceipt).map(item => item.id));
      const missingEvidence = (missing, rows, selectedCount, exactFallback = false, phase = 'selected-club-read') => {
        const error = Error('FC27_STREAMLINED_MATERIAL_MISSING');
        error.evidence = { phase, rows: rows.length, definitionId: missing[0].definitionId,
          selectedCount, missingCount: missing.length,
          stockMissingCount: missing.filter(ref => !purchasedIds.has(ref.id)).length,
          purchasedMissingCount: missing.filter(ref => purchasedIds.has(ref.id)).length,
          ...(exactFallback ? { exactFallback: true } : {}) };
        // Keep physical identities out of diagnostics. Only a direct batch can
        // be rebuilt here: external cards may already have a move in flight.
        if ((exactFallback || phase === 'selected-storage-read') && !error.evidence.purchasedMissingCount
            && plan.batches[batch.index].every(item => ['club', 'storage'].includes(item.pile)
              && (!item.executionPile || item.executionPile === item.pile) && !item.replaceWith)) {
          error.missingStockIds = missing.map(ref => ref.id);
        }
        throw error;
      };
      for (let offset = 0; offset < ids.length; offset += 50) {
        const definitionIds = ids.slice(offset, offset + 50);
        const selected = clubRefs.filter(ref => definitionIds.includes(ref.definitionId));
        let missing = [];
        for (let start = 0; ; start += 250) {
          check();
          if (start >= 20000) fail('INVENTORY_LIMIT');
          const rows = await transport.readPage({ start, count: 250, definitionIds });
          check();
          // A targeted Club query may return additional physical copies/versions.
          // Keep response/factory identity checks for every row, but only a
          // selected entity's pile can authorize or veto this frozen batch.
          validateRows(rows, definitionIds);
          // All selected entities in this query found: no full-club scan needed.
          missing = selected.filter(ref => entities.get(ref.id)?.definitionId !== ref.definitionId);
          if (!missing.length) break;
          if (rows.length < 250) break;
        }
        if (missing.length) {
          // Retry only the exact missing definitions. This is still a fresh,
          // read-only Club request and is needed because EA can truncate or
          // omit one physical version when several definitions are supplied.
          // Existing entities may be replayed once by the fallback response.
          for (const ref of missing) {
            repeatedEntityIds = new Set(entities.keys());
            repeatedEntitySeen = new Set();
            let found = false, fallbackRows = [];
            try {
              for (let start = 0; ; start += 250) {
                check();
                if (start >= 20000) fail('INVENTORY_LIMIT');
                const rows = await transport.readPage({ start, count: 250, definitionIds: [ref.definitionId] });
                fallbackRows = rows;
                check();
                validateRows(rows, [ref.definitionId]);
                if (entities.get(ref.id)?.definitionId === ref.definitionId) { found = true; break; }
                if (rows.length < 250) break;
              }
            } finally {
              repeatedEntityIds = null;
              repeatedEntitySeen = null;
            }
            if (!found) missingEvidence([ref], fallbackRows, selected.length, true);
          }
          missing = clubRefs.filter(ref => definitionIds.includes(ref.definitionId)
            && entities.get(ref.id)?.definitionId !== ref.definitionId);
          if (missing.length) missingEvidence(missing, [], selected.length, true);
        }
        try { onProgress({ phase: 'validation', completed: Math.min(offset + 50, ids.length), total: ids.length }); } catch { /* UI only. */ }
      }
      requests += transport?.getRequestCount() ?? 0;
      const storageRefs = batch.refs.filter(ref => effectivePile(ref) === 'storage');
      if (storageRefs.length) {
        check();
        const storage = await createStorage(root, { nativeReauth, onEntity });
        check();
        const rows = await storage.read();
        check();
        if (!Array.isArray(rows) || rows.length > 20000 || new Set(rows.map(row => row?.id)).size !== rows.length
            || rows.some(row => !row || !integer(row.id, 1) || !integer(row.definitionId, 1) || row.pile !== 'storage'
              || entities.get(row.id)?.definitionId !== row.definitionId
              || batch.refs.some(ref => ref.id === row.id && (ref.definitionId !== row.definitionId || effectivePile(ref) !== 'storage')))) fail('FRESH_ENTITY_UNVERIFIED');
        const missing = storageRefs.filter(ref => !rows.some(row => row.id === ref.id && row.definitionId === ref.definitionId));
        if (missing.length) missingEvidence(missing, rows, storageRefs.length, false, 'selected-storage-read');
        requests += storage.getRequestCount();
        try { onProgress({ phase: 'validation', completed: batch.refs.length, total: batch.refs.length }); } catch { /* UI only. */ }
      }
      check();
      const items = batch.refs.map(ref => projectFc27StreamlinedItem(entities.get(ref.id), root, ref.pile));
      const eligibility = createFc27StreamlinedMatcher(root, plan.challenge, entities);
      // Check identity across the entire batch before any receipt-scoped exception.
      const currentPolicy = assertFc27StreamlinedPolicy(root, plan.policy, items);
      const filtered = filterStreamlinedItems(items, { policy: currentPolicy, eligibility });
      if (filtered.status !== 'observed') fail('MATERIAL_CHANGED');
      const accepted = new Set(filtered.items.map(item => item.key));
      for (let index = 0; index < items.length; index++) {
        const proof = plan.batches[batch.index][index]?.purchaseReceipt;
        if (!proof) continue;
        if (proof.itemId !== items[index]?.id || proof.definitionId !== items[index]?.definitionId
            || typeof purchaseVerifier !== 'function' || await purchaseVerifier(items[index], proof, plan) !== true) fail('PURCHASE_RECEIPT_UNVERIFIED');
        // Only this exact verified purchase bypasses stock range/untradeable
        // restrictions. Preserve real rating and every other material fact.
        const checked = filterStreamlinedItems([items[index]], {
          policy: { ...currentPolicy, maxRating: plan.policy.marketMaxRating ?? plan.policy.maxRating,
            goldRange: [75, 99], onlyUntradeable: false }, eligibility });
        if (checked.status !== 'observed' || checked.items.length !== 1) fail('MATERIAL_CHANGED');
        accepted.add(items[index].key);
      }
      // Price/name changes do not affect material identity, but a changed rating,
      // league, score or protection flag invalidates the frozen selection.
      const facts = item => Object.fromEntries(['id', 'definitionId', 'points', 'scoreVerified', 'pile',
        'rating', 'leagueId', 'loans', 'tradeable', 'special', 'concept', 'evolution', 'cosmetic',
        'academyEnrolled', 'activeTrade', 'limitedUse', 'locked', 'activeSquad', 'protected'].map(key => [key, item[key]]));
      const plannedFacts = (item, index) => {
        const expected = facts(plan.batches[batch.index][index]);
        if (plan.policy.protectFsuLockedPlayers === false && expected.locked === null && item.locked === false) expected.locked = false;
        if (plan.policy.protectActiveSquad === false && expected.activeSquad === null && item.activeSquad === false) expected.activeSquad = false;
        return expected;
      };
      if (accepted.size !== items.length
          || items.some((item, index) => !same(facts(item), plannedFacts(item, index)))) fail('MATERIAL_CHANGED');
      check();
      return { fresh: true, observedAt: now(), count: items.length, points: items.reduce((sum, item) => sum + item.points, 0),
        requests, contributionReady: false,
        timesCompleted: integer(fresh?.timesCompleted) ? fresh.timesCompleted : null };
    } finally { busy = false; }
  } });
}
