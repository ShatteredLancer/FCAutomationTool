import { createFc27PuzzleBuyAdapter } from './fc27-puzzle-buy.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';
import { locateFc27StreamlinedPage, projectFc27StreamlinedChallenge, projectFc27StreamlinedItem, assertFc27StreamlinedPolicy,
  createFc27StreamlinedMatcher } from './fc27-streamlined-read.js';
import { readFc27Context, isFc27PlayerItem } from './fc27-local-read.js';
import { normalizeStreamlinedItem } from '../../streamlined/contract.js';
import { filterStreamlinedItems } from '../../streamlined/eligibility.js';
import { createStreamlinedPlan } from '../../streamlined/plan.js';
import { createStreamlinedTransaction } from '../../streamlined/transaction.js';
import { integer, same, fail, streamlinedDeadlineReprojection } from '../../streamlined/contract.js';
import { galleryReferenceQuote, purchasePriceCap } from '../../gallery/public-price-policy.js';
import { approvedStreamlinedPurchaseRoute } from '../../streamlined/purchase-scope.js';
import { isUnsentStreamlinedJournal } from '../../streamlined/journal.js';
import { canReplaceStreamlinedWaitingRemainder } from '../../streamlined/purchase-handoff.js';

// Streamlined market execution is isolated from Gallery/Puzzle records. It
// reuses the reviewed native search/bid/move adapter and sends contribution
// only through the existing One Click validator supplied by the caller.
export async function createFc27StreamlinedPurchaseAdapter(root, { plan, persistence, canWrite, searchAttempts = 5, now = () => Date.now(),
  contributionAdapter = null, createBuyer = createFc27PuzzleBuyAdapter, createClubRead = createFc27ClubReadTransport,
  prices = null, candidateCatalog = null, isolatedVersions = new Set(), onEvent = () => {} } = {}) {
  if (!plan?.route?.groups?.some(group => group.source === 'market')) fail('PURCHASE_ROUTE_UNVERIFIED');
  const origin = readFc27Context(root), marketItems = approvedStreamlinedPurchaseRoute(plan).groups.flatMap(group => group.source === 'market' ? group.items : []);
  const players = new Map(marketItems.map(item => [item.definitionId, { _rating: item.rating, nationId: item.nationId,
    teamId: item.teamId, leagueId: item.leagueId, preferredPosition: item.preferredPosition }]));
  const references = new Map(marketItems.map(item => [item.definitionId, item.price]));
  const fallbackPools = new Map(), fallbackUnavailable = new Set(), fallbackAfterReject = new Set();
  const conceptRequest = criteria => new Promise((resolve, reject) => {
    const service = root.services?.Item;
    if (typeof service?.searchConceptItems !== 'function') return reject(Error('FC27_STREAMLINED_FALLBACK_NATIVE_UNAVAILABLE'));
    let observable, done = false;
    const finish = (error, value) => {
      if (done) return; done = true; clearTimeout(timer);
      try { observable?.unobserve(owner); } catch { /* Diagnostic-only cleanup. */ }
      error ? reject(error) : resolve(value);
    };
    const owner = {};
    const timer = setTimeout(() => finish(Error('FC27_STREAMLINED_FALLBACK_TIMEOUT')), 16000);
    try {
      observable = service.searchConceptItems(criteria);
      observable.observe(owner, (_sender, reply) => finish(null, reply));
    } catch { finish(Error('FC27_STREAMLINED_FALLBACK_NATIVE_FAILED')); }
  });
  const readFallbackEntities = async (ids, check) => {
    if (!Array.isArray(ids) || !ids.length || typeof root.UTSearchCriteriaDTO !== 'function'
        || root.SearchType?.PLAYER === undefined || root.SearchCategory?.ANY === undefined) return new Map();
    const entities = new Map();
    for (let start = 0; start < ids.length; start += 100) {
      check();
      const batch = ids.slice(start, start + 100), criteria = new root.UTSearchCriteriaDTO();
      Object.assign(criteria, { type: root.SearchType.PLAYER, category: root.SearchCategory.ANY, defId: batch, count: 250, offset: 0 });
      const reply = await conceptRequest(criteria); check();
      if (reply?.success !== true || reply.status !== 200) throw Error('FC27_STREAMLINED_FALLBACK_RESPONSE_INVALID');
      const rows = (reply.response ?? reply.data)?.items;
      if (!Array.isArray(rows) || rows.length > 250) throw Error('FC27_STREAMLINED_FALLBACK_RESPONSE_INVALID');
      for (const entity of rows) {
        if (!integer(entity?.definitionId, 1) || !batch.includes(entity.definitionId)) continue;
        if (entities.has(entity.definitionId)) throw Error('FC27_STREAMLINED_FALLBACK_IDENTITY_CONFLICT');
        entities.set(entity.definitionId, entity);
      }
    }
    return entities;
  };
  const fallbackPlatform = () => /^pc:/i.test(origin.platform) ? 'pc' : /^(psn|xbox):/i.test(origin.platform) ? 'ps5' : null;
  const fallbackPool = async (candidate, check) => {
    if (!candidateCatalog || typeof candidateCatalog.discoverRating !== 'function' || !prices) {
      onEvent({ stage: 'rating-fallback-unavailable', rating: candidate.rating, points: candidate.points,
        reason: !candidateCatalog || typeof candidateCatalog.discoverRating !== 'function' ? 'catalog' : 'prices' });
      return [];
    }
    const key = `${candidate.rating}:${candidate.points}:${candidate.purchaseMaxBuy}:${candidate.pricePolicy?.source ?? candidate.quote?.source ?? ''}`;
    if (fallbackPools.has(key)) return fallbackPools.get(key);
    const task = (async () => {
      const platform = fallbackPlatform(); if (!platform) return [];
      const discovered = await candidateCatalog.discoverRating({ rating: candidate.rating, platform, check });
      if (!Array.isArray(discovered) || discovered.length > 500) return [];
      const ids = [...new Set(discovered.filter(id => integer(Number(id), 1)).map(Number))]
        .filter(id => id !== candidate.definitionId && !marketItems.some(item => item.definitionId === id));
      onEvent({ stage: 'rating-fallback-discovery', rating: candidate.rating, points: candidate.points,
        candidateCount: ids.length, source: 'rating' });
      if (!ids.length) return [];
      const entities = await readFallbackEntities(ids, check), eligibleEntities = new Map(), projected = [];
      for (const [definitionId, entity] of entities) {
        const hyper = entity._hyperCosmeticDTOs;
        if (!isFc27PlayerItem(entity) || entity.concept !== true || entity.upgrades !== null
            || entity._rating !== candidate.rating || entity.sbsScore !== candidate.points
            || !integer(entity._rareflag, 0, 1) || !Array.isArray(entity.cosmetics) || entity.cosmetics.length
            || !hyper || typeof hyper !== 'object' || Array.isArray(hyper) || Object.keys(hyper).length) continue;
        eligibleEntities.set(`market:${definitionId}`, entity);
        const item = normalizeStreamlinedItem({ source: 'market', definitionId, points: entity.sbsScore,
          scoreVerified: true, rating: entity._rating, leagueId: entity.leagueId, nationId: entity.nationId,
          teamId: entity.teamId, preferredPosition: entity.preferredPosition, special: false, evolution: false,
          cosmetic: false, academyEnrolled: false, protected: false,
          name: entity.name ?? entity.lastName ?? null });
        if (item) projected.push(item);
      }
      let filtered;
      try {
        const eligibility = createFc27StreamlinedMatcher(root, plan.challenge, eligibleEntities);
        filtered = filterStreamlinedItems(projected, { eligibility, policy: plan.policy });
      } catch { filtered = { status: 'blocked', items: [] }; }
      onEvent({ stage: 'rating-fallback-entity-validation', rating: candidate.rating, points: candidate.points,
        candidateCount: ids.length, validatedCount: filtered.status === 'observed' ? filtered.items.length : 0,
        skippedCount: filtered.status === 'observed' ? projected.length - filtered.items.length : projected.length });
      if (filtered.status !== 'observed' || !filtered.items.length) return [];
      const rows = filtered.items.map(item => { const raw = eligibleEntities.get(`market:${item.definitionId}`); return {
        definitionId: item.definitionId, rating: item.rating, nationId: raw.nationId, leagueId: raw.leagueId,
        teamId: raw.teamId, preferredPosition: raw.preferredPosition }; });
      const snapshot = await prices.load(filtered.items.map(item => item.definitionId), { purpose: 'purchase',
        policy: candidate.pricePolicy, rows, isCurrent: () => { check(); return true; } });
      check();
      const source = candidate.pricePolicy?.source ?? snapshot.policy?.source ?? candidate.quote?.source;
      const output = [];
      for (const item of filtered.items) {
        const quote = snapshot.references?.[item.definitionId]?.quotes?.[source];
        if (!quote || quote.definitionId !== item.definitionId || quote.source !== source || quote.error
            || !integer(quote.price, 150, 15000000) || !integer(quote.expiresAt) || quote.expiresAt <= now()) continue;
        const authority = galleryReferenceQuote({ [source]: quote.price }, snapshot.policy ?? candidate.pricePolicy);
        const maxBuy = purchasePriceCap({ maxBuy: authority.maxBuy, approvedCap: candidate.purchaseMaxBuy,
          priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS });
        if (!integer(maxBuy, 150, candidate.purchaseMaxBuy)) continue;
        players.set(item.definitionId, { _rating: item.rating, nationId: item.nationId, teamId: item.teamId,
          leagueId: item.leagueId, preferredPosition: item.preferredPosition });
        references.set(item.definitionId, quote.price);
        output.push({ ...item, price: quote.price, purchaseMaxBuy: maxBuy, quote, pricePolicy: snapshot.policy ?? candidate.pricePolicy });
      }
      output.sort((a, b) => a.price - b.price || a.definitionId - b.definitionId);
      onEvent({ stage: 'rating-fallback-quote', rating: candidate.rating, points: candidate.points,
        candidateCount: filtered.items.length, quotedCount: output.length });
      return output;
    })();
    fallbackPools.set(key, task);
    try { return await task; } catch (error) {
      fallbackPools.delete(key);
      if (/^FC27_STREAMLINED_(?:CONTEXT_CHANGED|CHALLENGE_EXPIRED)/.test(error?.message ?? '')) throw error;
      onEvent({ stage: 'rating-fallback-discovery', rating: candidate.rating, points: candidate.points,
        candidateCount: 0, reason: /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_FALLBACK_FAILED' });
      return [];
    }
  };
  // A new page can round EA's remaining-seconds Set projection differently.
  // Bind that loaded projection once; never keep rebinding during a run, edit
  // the frozen plan/Journal, or extend its original deadline.
  const initialPage = locateFc27StreamlinedPage(root);
  const loadedEndTime = initialPage ? projectFc27StreamlinedChallenge(initialPage, origin).endTime : null;
  const frozenEndTime = plan.challenge.endTime;
  const sameDeadline = loadedEndTime === frozenEndTime;
  const reprojectedDeadline = streamlinedDeadlineReprojection(frozenEndTime, loadedEndTime);
  const deadline = integer(loadedEndTime, 1) && integer(frozenEndTime, 1) ? Math.min(loadedEndTime, frozenEndTime) : frozenEndTime;
  const expired = () => deadline > 0 && deadline * 1000 <= now();
  let reportedDeadline = false;
  const contextEvent = (status, mismatch) => {
    try { onEvent({ stage: 'context-check', status, mismatch,
      ...(status === 'blocked' ? { reason: 'FC27_STREAMLINED_CONTEXT_CHANGED' } : {}) }); } catch { /* diagnostic only */ }
  };
  const contextChanged = mismatch => { contextEvent('blocked', mismatch); fail('CONTEXT_CHANGED'); };
  const assertTarget = () => {
    if (!same(origin, readFc27Context(root)) || !same(origin, plan.context)) contextChanged('account');
    const page = locateFc27StreamlinedPage(root);
    if (!page || page.setId !== plan.challenge.setId || page.challengeId !== plan.challenge.id) contextChanged('target');
    const current = projectFc27StreamlinedChallenge(page, origin);
    for (const key of ['targetScore', 'selectionLimit', 'eligibility', 'eligibilityOperation', 'repeats', 'repeatabilityMode']) {
      if (!same(current[key], plan.challenge[key])) contextChanged(key);
    }
    if ((!sameDeadline && !reprojectedDeadline) || current.endTime !== loadedEndTime) contextChanged('deadline');
    if (reprojectedDeadline && !reportedDeadline) { reportedDeadline = true; contextEvent('verified', 'deadline-reprojection'); }
  };
  const assertLiveTarget = () => { assertTarget(); if (expired()) fail('CHALLENGE_EXPIRED'); };
  const buyer = await createBuyer(root, {
    canWrite: () => canWrite() === true && persistence.inspect().active === true,
    assertTarget, attempts: searchAttempts, playerDetails: players,
    referencePrice: ({ definitionId }) => references.get(definitionId),
    excludeOffer: (offer, record) => record?.entries?.some(entry => ['rejected', 'consumed'].includes(entry.state)
      && entry.definitionId === offer.definitionId && entry.itemId === offer.itemId && entry.tradeId === offer.tradeId) === true,
    onEvent,
    verifyCurrent: () => assertLiveTarget(), verifySquad: async () => assertTarget(),
  });
  const createOwnedReader = async onEntity => {
    const contradictoryIds = new Set(), evolutionIds = new Set();
    const reader = await createClubRead(root, { nativeReauth: true, onEntity: entity => {
      // The shared snapshot collapses ANY and explicit non-Club piles to null.
      // Retain the local raw distinction without changing that shared contract.
      const descriptor = Object.getOwnPropertyDescriptor(entity, 'utasPile'), pile = descriptor?.value;
      const any = root.ItemPile?.ANY, club = root.ItemPile?.CLUB, evolution = root.ItemPile?.EVOLUTION;
      // EA's native pile getter maps EVOLUTION to CLUB. Count ownership, but
      // never turn that protected entity into purchased contribution material.
      if (Number.isSafeInteger(evolution) && pile === evolution) evolutionIds.add(entity.id);
      else if ((descriptor && !('value' in descriptor)) || (pile != null && pile !== club
          && !(Number.isSafeInteger(any) && pile === any))) contradictoryIds.add(entity.id);
      onEntity?.(entity);
    } });
    return { reader, contradictoryIds, evolutionIds };
  };
  const readOwnedClub = async (definitionIds, { itemId = null, onEntity = null, owned = null, onProgress = () => {}, stopped = () => false } = {}) => {
    // Provenance is the owned, authenticated /club request and exact entity
    // identity. EA's factory uses ItemPile.ANY when this DTO omits pile; that
    // is not absence of ownership. This never grants permission to consume a
    // stock copy, and explicit contradictory piles remain blocked.
    const { reader, contradictoryIds, evolutionIds } = owned ?? await createOwnedReader(onEntity);
    const seen = new Set(), matched = [];
    for (let offset = 0; offset <= 20000; offset += 250) {
      if (stopped()) fail('STOPPED');
      assertTarget(); onProgress({ phase: 'checking-holdings', offset });
      if (stopped()) fail('STOPPED');
      const rows = await reader.readPage({ start: offset, count: 250, definitionIds });
      assertTarget();
      if (stopped()) fail('STOPPED');
      const invalid = !Array.isArray(rows) || rows.length > 250 || rows.some(row => !integer(row?.id, 1)
        || !integer(row.definitionId, 1) || !['club', null].includes(row.pile) || contradictoryIds.has(row.id));
      const duplicate = !invalid && rows.some(row => {
        if (seen.has(row.id)) return true;
        seen.add(row.id); return false;
      });
      const current = invalid ? [] : rows.filter(row => definitionIds.includes(row.definitionId));
      try { onEvent({ stage: 'holdings-read', offset, requestedCount: definitionIds.length,
        responseCount: Array.isArray(rows) ? rows.length : 0, acceptedCount: current.length,
        foreignCount: invalid ? 0 : rows.length - current.length,
        unknownCount: invalid ? 0 : current.filter(row => row.pile === null).length,
        reason: invalid || duplicate ? 'FC27_STREAMLINED_PURCHASE_HOLDINGS_UNVERIFIED' : undefined }); } catch { /* diagnostic only */ }
      if (invalid || duplicate) fail('PURCHASE_HOLDINGS_UNVERIFIED');
      if (itemId !== null && evolutionIds.has(itemId)) fail('PURCHASE_MATERIAL_UNKNOWN');
      matched.push(...current.filter(row => itemId === null || row.id === itemId));
      if ((itemId !== null && matched.length) || (itemId === null && definitionIds.every(id => matched.some(row => row.definitionId === id)))) return matched;
      // An expanded family or ignored filter is not a negative lookup. Only a
      // complete, bounded read can establish that a requested version is absent.
      if (rows.length < 250) return matched;
    }
    fail('PURCHASE_HOLDINGS_UNVERIFIED');
  };
  const materialize = async (entries, currentRecord) => {
    assertFc27StreamlinedPolicy(root, plan.policy, entries.map(entry => ({ id: entry.itemId, source: 'inventory' })));
    const output = [];
    for (const entry of entries) {
      const group = currentRecord.route.groups[entry.groupIndex];
      if (entry.source === 'inventory') {
        const item = group?.items.find(row => row.id === entry.itemId && row.definitionId === entry.definitionId);
        if (!item) fail('PURCHASE_MATERIAL_UNKNOWN');
        output.push({ groupIndex: entry.groupIndex, item }); continue;
      }
      const entities = new Map();
      const rows = await readOwnedClub([entry.definitionId], { itemId: entry.itemId,
        onEntity: entity => { if (entity.id === entry.itemId) entities.set(entity.id, entity); } });
      const raw = rows.find(item => item.id === entry.itemId && item.definitionId === entry.definitionId);
      if (!raw) fail('PURCHASE_MATERIAL_UNKNOWN');
      const entity = entities.get(entry.itemId);
      if (!entity || entity.id !== raw.id || entity.definitionId !== raw.definitionId) fail('PURCHASE_MATERIAL_UNKNOWN');
      const projected = projectFc27StreamlinedItem(entity, root, 'club');
      output.push({ groupIndex: entry.groupIndex, item: { ...projected, purchaseReceipt: { operationId: currentRecord.operationId,
        itemId: entry.itemId, definitionId: entry.definitionId, tradeId: entry.tradeId, price: entry.price } } });
    }
    return output;
  };
  const contributionDiagnostic = row => onEvent({ ...row, stage: `contribution-${row.phase}` });
  const contribute = async (batchPlan, callbacks = {}) => {
    assertLiveTarget();
    if (!contributionAdapter?.adapter || !contributionAdapter?.journal) fail('WRITE_CONTRACT_UNVERIFIED');
    const result = await createStreamlinedTransaction({ adapter: contributionAdapter.adapter, journal: contributionAdapter.journal,
      lock: { acquire: async () => () => {} }, now, onDiagnostic: contributionDiagnostic }).execute(batchPlan,
      { approved: true, fingerprint: batchPlan.fingerprint, batchIndices: [0], allowPartial: true },
      { ...callbacks, stopped: () => callbacks.stopped?.() === true || expired(), restartRejected: true });
    if (plan.execution?.purchaseScope && result.status === 'blocked' && result.missingStockIds?.length
        && result.record?.plan.fingerprint === batchPlan.fingerprint && isUnsentStreamlinedJournal(result.record)) {
      return { confirmed: false, notDispatched: true, reason: result.reason, missingStockIds: result.missingStockIds };
    }
    if (result.status === 'stopped' && result.record?.plan.fingerprint === batchPlan.fingerprint) {
      if (isUnsentStreamlinedJournal(result.record)) return { confirmed: false, notDispatched: true, stopped: true };
      // A STOP after dispatch is deferred through durable receipt/readback.
      // Return the confirmed result so the outer journal settles exactly once.
      if (result.record.batches.length === 1 && result.record.batches[0].state === 'confirmed'
          && integer(result.record.submittedScore, batchPlan.challenge.submittedScore + 1)) {
        return { confirmed: true, submittedScore: result.record.submittedScore };
      }
    }
    return result.status === 'completed' || result.status === 'partial' ? { confirmed: true, submittedScore: result.record.submittedScore }
      : { confirmed: false, reason: result.reason, ...(result.confirmation ? { confirmation: result.confirmation } : {}) };
  };
  return Object.freeze({
    async assertCurrent(currentRecord) { assertTarget(); await buyer.verifySquad(currentRecord); },
    async readState(currentRecord, { onProgress = () => {}, stopped = () => false } = {}) {
      assertTarget(); const page = locateFc27StreamlinedPage(root), challenge = projectFc27StreamlinedChallenge(page, origin);
      const purchased = root.repositories?.Item?.numItemsInCache?.(root.ItemPile.PURCHASED);
      if (!Number.isSafeInteger(purchased) || purchased < 0) throw new Error('FC27_BUY_CAPACITY_UNVERIFIED');
      const capacity = Number.isSafeInteger(root.MAX_NEW_ITEMS) && root.MAX_NEW_ITEMS >= purchased
        ? root.MAX_NEW_ITEMS : null;
      if (capacity === null) throw new Error('FC27_BUY_CAPACITY_UNVERIFIED');
      const heldDefinitions = [];
      if (plan.execution?.purchaseScope) {
        // Club caches are partial and may retain consumed entities. Verify only
        // the approved pool through the existing owned native read transport;
        // a held copy is a blocker, never authorization to consume that copy.
        const ids = [...new Set(marketItems.map(item => item.definitionId))];
        const owned = await createOwnedReader();
        for (let start = 0; start < ids.length; start += 50) {
          const batch = ids.slice(start, start + 50);
          const rows = await readOwnedClub(batch, { owned, stopped, onProgress: row => onProgress({ ...row,
            holdingsBatch: start / 50 + 1, holdingsBatchTotal: Math.ceil(ids.length / 50), requestedCount: ids.length }) });
          heldDefinitions.push(...rows.map(row => row.definitionId));
        }
      } else {
        const clubItems = root.repositories?.Item?.club?.items?._collection ?? {};
        for (const value of Object.values(clubItems)) {
          const definitionId = value?.definitionId ?? value?.resourceId;
          if (Number.isSafeInteger(definitionId) && definitionId > 0) heldDefinitions.push(definitionId);
        }
      }
      return { submittedScore: challenge.submittedScore, freeSlots: Math.max(0, capacity - purchased),
        heldDefinitions: [...new Set(heldDefinitions)], blockedDefinitions: [...isolatedVersions] };
    },
    async find(item, cap) {
      assertLiveTarget();
      if (isolatedVersions.has(item.definitionId)) fail('FOREIGN_PURCHASE_MATERIAL_RESERVED');
      let quote = item.quote;
      if (prices) {
        const snapshot = await prices.load([item.definitionId], { purpose: 'purchase', policy: item.pricePolicy, rows: [item],
          isCurrent: () => { assertTarget(); return true; } });
        assertTarget(); quote = snapshot.references[item.definitionId]?.quotes?.[item.pricePolicy.source];
      }
      if (!integer(quote?.expiresAt) || quote.expiresAt <= now()) fail('PURCHASE_QUOTE_EXPIRED');
      if (quote?.definitionId !== item.definitionId || quote.error || !integer(quote.price, 150, 15000000)
          || !integer(quote.fetchedAt) || quote.fetchedAt > now()) fail('PURCHASE_PRICE_UNVERIFIED');
      const authority = item.pricePolicy ? galleryReferenceQuote({ [quote.source]: quote.price }, item.pricePolicy) : { maxBuy: cap };
      cap = purchasePriceCap({ maxBuy: authority.maxBuy, approvedCap: cap, priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS });
      if (cap === null) return { unavailable: true, reason: 'FC27_STREAMLINED_PURCHASE_PRICE_UNVERIFIED' };
      references.set(item.definitionId, quote.price);
      // A rejected bid is evidence that this exact version is currently a bad
      // lane (stale/blocked listings can keep reappearing). Prefer the
      // validated same-rating pool on the next search, then retain one exact
      // retry if the pool has no usable supply.
      const preferFallback = fallbackAfterReject.has(item.definitionId);
      const offer = preferFallback ? null : await buyer.find(item.definitionId, cap);
      // Native buyers normally return null for a definitive empty search, but
      // some reviewed adapters return an explicit unavailable DTO. Treat only
      // the no-supply form as eligible for same-rating fallback; price,
      // context, authentication and other contract failures must propagate.
      const noSupply = offer === null || offer?.unavailable === true
        && offer.reason === 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY';
      if (!noSupply) return offer;
      // FUT.GG's streamlined recipe is an approved starting point, not a
      // complete list of ordinary cards at the same rating.  Trader first
      // chooses from the full rating pool, then still performs an exact EA
      // version search.  Mirror that only after the approved version is
      // definitively empty, and keep the original cap as the hard ceiling.
      const pool = await fallbackPool(item, () => assertLiveTarget());
      for (const alternative of pool) {
        if (isolatedVersions.has(alternative.definitionId)) continue;
        const alternativeCap = Math.min(cap, alternative.purchaseMaxBuy);
        if (!integer(alternativeCap, 150, cap)) continue;
        const unavailableKey = `${alternative.definitionId}:${alternativeCap}`;
        if (fallbackUnavailable.has(unavailableKey)) continue;
        const candidateOffer = await buyer.find(alternative.definitionId, alternativeCap);
        if (candidateOffer === null) {
          fallbackUnavailable.add(unavailableKey);
          continue;
        }
        if (candidateOffer.unavailable) continue;
        onEvent({ stage: 'rating-fallback-selected', definitionId: candidateOffer.definitionId,
          fallbackFrom: item.definitionId, rating: item.rating, points: item.points,
          price: candidateOffer.price, approvedCap: alternativeCap });
        return { ...candidateOffer, fallbackFrom: item.definitionId, fallbackAuthorized: true,
          rating: alternative.rating, points: alternative.points, pricePolicy: alternative.pricePolicy,
          fallbackItem: { ...alternative, fallbackFrom: item.definitionId, fallbackAuthorized: true } };
      }
      if (preferFallback) {
        const retry = await buyer.find(item.definitionId, cap);
        if (retry !== null) return retry;
      }
      return { unavailable: true, reason: 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY', checkedCap: cap,
        fallbackChecked: pool.length > 0 };
    },
    async buy(entry) {
      assertLiveTarget();
      const result = await buyer.buy(entry);
      if (result?.status === 'rejected') fallbackAfterReject.add(entry.definitionId);
      else if (result?.status === 'bought') fallbackAfterReject.delete(entry.definitionId);
      return result;
    }, async locate(entry) { return buyer.locate(entry); },
    async move(entry) { assertLiveTarget(); return buyer.move(entry); }, async afterPlayer() { return buyer.afterPlayer?.(); }, materialize,
    async prepareContribution(material, currentRecord) {
      assertLiveTarget();
      const page = locateFc27StreamlinedPage(root), challenge = projectFc27StreamlinedChallenge(page, origin);
      const items = material.map(row => row.item), score = items.reduce((sum, item) => sum + item.points, 0);
      // On reload, distinguish this run's stock-only wave from an independent
      // inventory plan even after its unsent outer marker has been cleared.
      const stockRun = plan.execution?.purchaseScope && items.every(item => !item.purchaseReceipt) ? currentRecord.operationId : null;
      const progress = { target: challenge.targetScore, submitted: currentRecord.submittedScore, added: score,
        total: currentRecord.submittedScore + score, remaining: Math.max(0, challenge.targetScore - currentRecord.submittedScore - score),
        excess: Math.max(0, currentRecord.submittedScore + score - challenge.targetScore), reached: currentRecord.submittedScore + score >= challenge.targetScore };
      return createStreamlinedPlan({ context: origin, challenge: { ...challenge, submittedScore: currentRecord.submittedScore,
        remainingScore: Math.max(0, challenge.targetScore - currentRecord.submittedScore) }, policy: plan.policy,
        ...(stockRun || plan.execution?.replannedAfter ? { execution: { purchaseAttempts: plan.execution.purchaseAttempts,
          partialWaitMs: plan.execution.partialWaitMs, ...(stockRun ? { purchaseOperationId: stockRun } : {}),
          ...(plan.execution.replannedAfter ? { replannedAfter: plan.execution.replannedAfter } : {}) } } : {}),
        result: { status: progress.reached ? 'ready' : 'partial', items, batches: [items], score, progress,
          purchaseCost: 0, materialValue: items.every(item => integer(item.price, 1, 15000000))
            ? items.reduce((sum, item) => sum + item.price, 0) : null, searchComplete: true } });
    },
    async contribute(batchPlan, callbacks) { return contribute(batchPlan, callbacks); },
    async recoverContribution(saved) {
      assertTarget();
      const previous = await contributionAdapter.journal.read(origin);
      const markerPurchase = { context: origin, challenge: saved.batchPlan.challenge,
        submittedScore: saved.batchPlan.challenge.submittedScore, contribution: saved, entries: [] };
      if (!previous || previous.plan.fingerprint !== saved.batchPlan.fingerprint
          && (previous.batches.every(batch => ['confirmed', 'rejected'].includes(batch.state))
            || isUnsentStreamlinedJournal(previous)
            || canReplaceStreamlinedWaitingRemainder(markerPurchase, previous))) return { notDispatched: true };
      if (previous.plan.fingerprint !== saved.batchPlan.fingerprint) fail('PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED');
      if (isUnsentStreamlinedJournal(previous)) return { notDispatched: true, reviewInventory: true };
      if (previous.batches.every(batch => ['waiting', 'rejected'].includes(batch.state))) return { notDispatched: true };
      const result = await createStreamlinedTransaction({ adapter: contributionAdapter.adapter, journal: contributionAdapter.journal,
        lock: { acquire: async () => () => {} }, now, onDiagnostic: contributionDiagnostic }).recover(origin, { setId: plan.challenge.setId, challengeId: plan.challenge.id });
      if (result.status === 'recovered' || result.status === 'observed') {
        const score = result.record?.submittedScore;
        if (integer(score, saved.batchPlan.challenge.submittedScore + 1)) return { confirmed: true, submittedScore: score };
      }
      return { confirmed: false, reason: result.reason ?? 'FC27_STREAMLINED_CONTRIBUTION_RECOVERY_REQUIRED',
        ...(result.confirmation ? { confirmation: result.confirmation } : {}) };
    },
    async waitForPartial(ms, stopped) { for (let left = ms; left > 0 && !stopped(); left -= 250) await new Promise(resolve => setTimeout(resolve, Math.min(250, left))); },
    cancel() { buyer.cancel?.(); },
  });
}
