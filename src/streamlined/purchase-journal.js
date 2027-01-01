import { contextKey } from '../fc27/prelaunch-contract.js';
import { integer, same, fail } from './contract.js';
import { assertStreamlinedPlan, pendingStreamlinedReplacement } from './plan.js';
import { approvedStreamlinedPurchaseRoute } from './purchase-scope.js';
import { readIsolatedContributions, validateStreamlinedJournal, streamlinedContributionRetirementReason } from './journal.js';
import { createCompactStorage, decodeStoredValue } from '../runtime/compact-storage.js';

const hasConfirmedCompletion = record => record?.completed === true && integer(record.challenge?.targetScore, 1)
  && integer(record.submittedScore, record.challenge.targetScore);
export const streamlinedPurchaseNeedsRecovery = record => !!record?.contribution || record?.inventoryReplanRequired === true
  || record?.entries?.some(entry => ['buy-pending', 'bought', 'move-pending'].includes(entry.state)
    || entry.state === 'club' && !hasConfirmedCompletion(record));
const releasedCompletedHoldings = record => hasConfirmedCompletion(record) && !streamlinedPurchaseNeedsRecovery(record);

// A committed purchase or an explicitly budget-bound retry keeps its balance
// while that same SBC is incomplete. A completed repeatable cycle is separate.
export const carriesStreamlinedPurchaseBudget = record => !!record && !record.completed
  && (record.spent > 0 || record.inventoryReplanRequired === true || record.plan?.execution?.replanBudget !== undefined);
export const streamlinedTotalPurchaseSpent = record => record.spent + (record.plan?.execution?.priorPurchaseSpent ?? 0);

export function streamlinedBudgetAdditionOffer(record, retired) {
  if (!carriesStreamlinedPurchaseBudget(record) || retired && retired !== 'user-replanned'
      || (!retired && streamlinedPurchaseNeedsRecovery(record)) || !streamlinedPurchaseAudit(record).purchasesSettled) return null;
  return { remaining: record.budget - record.spent, spent: streamlinedTotalPurchaseSpent(record) };
}

// Carry recent empty EA searches into new previews, not a permanent blacklist
// or permission to raise the old cap.
export const STREAMLINED_SUPPLY_RECHECK_MS = 5 * 60 * 1000;
export function streamlinedSupplyExclusions(record, now) {
  if (!record || record.completed) return [];
  const rows = new Map();
  const keep = row => {
    if (row.until <= now || row.cap < 150) return;
    const old = rows.get(row.definitionId);
    if (!old || row.cap > old.cap || row.cap === old.cap && row.until > old.until) rows.set(row.definitionId, row);
  };
  for (const row of record.plan?.execution?.carriedSupplyMisses ?? []) keep(row);
  for (const row of record.supplyMissEvidence ?? []) keep(row);
  if (record.supplyMisses?.length) {
    const misses = new Set(record.supplyMisses);
    for (const row of record.supplyMissEvidence ?? []) misses.delete(row.definitionId);
    for (const group of record.route.groups) if (group.source === 'market') for (const item of group.items) {
      if (misses.has(item.definitionId) && integer(item.quote?.expiresAt)) keep({
        // Legacy records have no observation timestamp. Preserve their
        // exclusion through a bounded grace period after the frozen quote.
        definitionId: item.definitionId, cap: Math.min(item.purchaseMaxBuy, record.budget - record.spent),
        until: item.quote.expiresAt + 3 * STREAMLINED_SUPPLY_RECHECK_MS });
    }
  }
  return [...rows.values()].sort((a, b) => b.until - a.until || a.definitionId - b.definitionId).slice(0, 2000);
}

export const streamlinedPurchaseKey = context => contextKey(context, 'streamlined-market-run');
export const streamlinedRetiredPurchaseKey = context => `${streamlinedPurchaseKey(context)}:retired`;
export const cancelledStreamlinedPurchase = reason => reason === 'user-cancelled' || reason === 'user-isolated';

// Retirement ends local execution, not the unknown transaction. Keep its full
// evidence and quarantine exact entities; never turn an unknown into a receipt.
export function streamlinedPurchaseReservedIds(record) {
  validateStreamlinedPurchase(record, record.context);
  const inventoryEntries = new Map(record.entries.filter(entry => entry.source === 'inventory').map(entry => [entry.itemId, entry]));
  for (const [groupIndex, group] of record.route.groups.entries()) {
    if (group.source !== 'inventory') continue;
    if (group.items.length < group.quantity || group.items.slice(0, group.quantity).some(item => {
      const entry = inventoryEntries.get(item.id);
      return !entry || entry.groupIndex !== groupIndex || entry.definitionId !== item.definitionId;
    })) fail('FOREIGN_PURCHASE_SCOPE_UNVERIFIED');
  }
  // Extra Club cards are still paid holdings, not pending transactions. Keep
  // their receipts but release the inventory reservation on confirmed closure.
  if (releasedCompletedHoldings(record)) return [];
  const ids = record.entries.filter(entry => ['ready', 'buy-pending', 'bought', 'move-pending', 'club'].includes(entry.state))
    .map(entry => entry.itemId);
  if (ids.some(id => !integer(id, 1))) fail('FOREIGN_PURCHASE_SCOPE_UNVERIFIED');
  if (record.contribution) {
    const { batchPlan, material } = record.contribution;
    try { assertStreamlinedPlan(batchPlan); } catch { fail('FOREIGN_PURCHASE_SCOPE_UNVERIFIED'); }
    if (!same(batchPlan.context, record.context) || batchPlan.challenge.id !== record.challenge.id
        || batchPlan.challenge.setId !== record.challenge.setId || batchPlan.challenge.targetScore !== record.challenge.targetScore
        || batchPlan.challenge.submittedScore !== record.submittedScore || !same(batchPlan.items, material.map(row => row.item))) {
      fail('FOREIGN_PURCHASE_SCOPE_UNVERIFIED');
    }
    ids.push(...batchPlan.items.map(item => item.id));
  }
  return [...new Set(ids)];
}

export function canRetireStreamlinedPurchase(record, contribution = null) {
  streamlinedPurchaseReservedIds(record);
  if (record.entries.some(entry => ['buy-pending', 'move-pending'].includes(entry.state))) return false;
  if (!contribution) return true;
  validateStreamlinedJournal(contribution, record.context);
  if (!contribution.batches.some(batch => ['pending', 'unknown'].includes(batch.state))) return true;
  return contribution.plan.fingerprint === record.contribution?.batchPlan?.fingerprint;
}

// Reset only releases confirmed holdings. Uncertain writes still belong to
// their original recovery flow. A waiting wave may be discarded locally.
export function canRestartStreamlinedPurchase(record, inner) {
  if (!record?.plan || record.completed || record.contribution
      || record.entries.some(entry => ['buy-pending', 'move-pending', 'bought'].includes(entry.state))) return false;
  return settledPurchaseBatches(record, inner);
}

function settledPurchaseBatches(record, inner) {
  if (!inner) return true;
  if (inner.plan.challenge.id !== record.challenge.id || inner.plan.challenge.setId !== record.challenge.setId
      || inner.plan.challenge.targetScore !== record.challenge.targetScore) return false;
  const consumed = new Set(record.consumedIds);
  return inner.batches.every(batch => {
    if (batch.state === 'waiting') return batch.startingScore === undefined && !batch.receipt && !batch.progressChanged;
    if (batch.state === 'rejected') return !batch.receipt;
    return batch.state === 'confirmed' && batch.receipt?.status === 'accepted'
      && batch.receipt.submittedScore <= record.submittedScore && batch.refs.every(ref => consumed.has(ref.id));
  });
}

// A manual stock contribution can replace the latest batch in the shared
// journal. Cancel both histories together without treating its score, cards
// or receipts as purchases. Budget-preserving restart still needs an exact
// handoff. Callers validate both snapshots before evaluating this predicate.
export function canCancelStreamlinedPurchase(record, inner) {
  if (!canRestartStreamlinedPurchase(record, null)) return false;
  return cancellableContribution(record, inner);
}

function cancellableContribution(record, inner) {
  if (!inner) return true;
  const { challenge, execution, items } = inner.plan;
  if (challenge.setId !== record.challenge.setId || challenge.id !== record.challenge.id
      || challenge.targetScore !== record.challenge.targetScore
      || inner.batches.some(batch => pendingStreamlinedReplacement(inner, batch))) return false;
  if (execution?.purchaseOperationId || execution?.purchaseScope || items.some(item => item.purchaseReceipt)) {
    return settledPurchaseBatches(record, inner);
  }
  if (!inner.batches.some(batch => batch.state === 'confirmed')) return settledPurchaseBatches(record, inner);
  const reason = streamlinedContributionRetirementReason(inner);
  return reason === null || reason === 'FC27_STREAMLINED_HISTORY_NO_REMAINDER';
}

// A failed identity lookup proves neither a lost bid nor consumption. Only
// detach that exact purchase snapshot, never an outstanding contribution.
export function canIsolateStreamlinedPurchase(record, inner, lookup) {
  return !!record?.plan && !record.completed && !record.contribution && !!lookup
    && record.entries.some(entry => entry.source === 'market' && entry.itemId === lookup.itemId
      && entry.definitionId === lookup.definitionId && entry.state === lookup.phase
      && ['buy-pending', 'bought', 'move-pending', 'club'].includes(entry.state))
    && cancellableContribution(record, inner);
}

const isolatedEntries = row => row.reason !== 'user-isolated' ? [] : row.record.entries.filter(entry =>
  entry.source === 'market' && (entry.itemId === row.lookup.itemId || ['buy-pending', 'bought', 'move-pending'].includes(entry.state)));
const sameTarget = (record, challenge) => record.challenge.id === challenge.id && record.challenge.setId === challenge.setId;

const canClosePlan = (reason, record, inner) => reason === 'user-cancelled'
  ? canCancelStreamlinedPurchase(record, inner) : canRestartStreamlinedPurchase(record, inner);

// Redacted audit only. Missing legacy/foreign fields stay unknown, not zero.
export function streamlinedPurchaseAudit(record) {
  if (!Array.isArray(record?.entries) || !Array.isArray(record.consumedIds)
      || record.entries.some(entry => !['ready', 'waiting', 'buy-pending', 'bought', 'move-pending', 'club', 'rejected', 'consumed', 'missing'].includes(entry?.state))) return {};
  const pendingWriteCount = Number(!!record.contribution)
    + record.entries.filter(entry => ['buy-pending', 'move-pending'].includes(entry.state)).length;
  const unconsumedPurchaseCount = record.entries.filter(entry => entry.source === 'market'
    && ['buy-pending', 'bought', 'move-pending', 'club'].includes(entry.state)).length;
  return { pendingWriteCount, unconsumedPurchaseCount, contributedCount: record.consumedIds.length,
    ...(Array.isArray(record.supplyMisses) ? { excludedUnavailable: record.supplyMisses.length } : {}),
    confirmedBatches: record.confirmedBatches, purchasesSettled: pendingWriteCount === 0
      && (unconsumedPurchaseCount === 0 || releasedCompletedHoldings(record)) };
}

export function validateStreamlinedPurchase(record, context) {
  if (record?.plan?.schema === 1) {
    assertStreamlinedPlan(record.plan);
    if (record.plan.fingerprint !== record.fingerprint || !same(record.plan.context, context)
        || !same(record.schema === 2 ? approvedStreamlinedPurchaseRoute(record.plan) : record.plan.route, record.route) || !same(record.plan.challenge, record.challenge)
        || !same(record.plan.policy, record.policy)) fail('PURCHASE_JOURNAL_INVALID');
  }
  if (!record || ![1, 2].includes(record.schema) || record.schema === 2 && !record.plan?.execution?.purchaseScope
      || !same(record.context, context) || typeof record.operationId !== 'string'
      || !record.operationId || !integer(record.revision, 1) || !record.route?.groups?.length
      || typeof record.fingerprint !== 'string' || !record.fingerprint
      || !integer(record.budget) || !integer(record.spent) || record.spent > record.budget
      || !integer(record.submittedScore) || !integer(record.challenge?.id, 1) || !integer(record.challenge?.setId, 1)
      || typeof record.completed !== 'boolean'
      || record.inventoryReplanRequired !== undefined && (record.inventoryReplanRequired !== true || record.contribution !== null || record.completed)
      || record.confirmedBatches !== undefined && !integer(record.confirmedBatches)
      || !integer(record.challenge?.targetScore, 1) || !integer(record.challenge?.selectionLimit, 1, 1000)
      || !Array.isArray(record.entries) || record.entries.length > 20000
      || !Array.isArray(record.consumedIds) || !Array.isArray(record.fulfilled)
      || record.fulfilled.length !== record.route.groups.length
      || record.fulfilled.some((n,i) => !integer(n, 0, record.route.groups[i]?.quantity ?? -1))
      || record.schema === 2 && (!Array.isArray(record.demand) || record.demand.length !== record.route.groups.length
        || record.demand.some((n, i) => !integer(n, record.fulfilled[i], record.route.groups[i].quantity)))
      || new Set(record.consumedIds).size !== record.consumedIds.length
      || record.consumedIds.some(id => !integer(id, 1))) fail('PURCHASE_JOURNAL_INVALID');
  for (const group of record.route.groups) {
    if (!['inventory', 'market'].includes(group.source) || !integer(group.quantity, 1, 20000)
        || !Array.isArray(group.items) || !group.items.length
        || !integer(group.item?.points, 1) || group.items.some(item => !integer(item?.definitionId, 1) || item?.points !== group.item.points
          || group.source === 'market' && (!integer(item.price, 150, 15000000)
            || !integer(item.purchaseMaxBuy, 150, 15000000) || item.purchaseMaxBuy < item.price)
          || group.source === 'inventory' && !integer(item.id, 1))) fail('PURCHASE_JOURNAL_INVALID');
  }
  // Optional on older records. Empty-market observations restrict an
  // existing scope; they can neither add a version nor alter price authority.
  if (record.supplyMisses !== undefined) {
    const scopeIds = new Set(record.route.groups.filter(group => group.source === 'market')
      .flatMap(group => group.items.map(item => item.definitionId)));
    if (record.schema !== 2 || !Array.isArray(record.supplyMisses) || record.supplyMisses.length > scopeIds.size
        || new Set(record.supplyMisses).size !== record.supplyMisses.length
        || record.supplyMisses.some(id => !scopeIds.has(id))) fail('PURCHASE_JOURNAL_INVALID');
  }
  if (record.supplyMissEvidence !== undefined) {
    const misses = new Set(record.supplyMisses);
    if (!Array.isArray(record.supplyMissEvidence) || record.supplyMissEvidence.length > misses.size
        || new Set(record.supplyMissEvidence.map(row => row?.definitionId)).size !== record.supplyMissEvidence.length
        || record.supplyMissEvidence.some(row => !misses.has(row?.definitionId)
          || !integer(row.cap, 150, 15000000) || !integer(row.until))) fail('PURCHASE_JOURNAL_INVALID');
  }
  const fallbackItems = record.fallbackItems ?? [];
  if (!Array.isArray(fallbackItems) || fallbackItems.length > 2000) fail('PURCHASE_JOURNAL_INVALID');
  const fallbackDefinitions = new Set();
  for (const row of fallbackItems) {
    const group = record.route.groups[row?.groupIndex], item = row?.item;
    if (!group || group.source !== 'market' || !integer(row.groupIndex, 0, record.route.groups.length - 1)
        || !item || item.source !== 'market' || item.id !== null || !integer(item.definitionId, 1)
        || fallbackDefinitions.has(item.definitionId) || group.items.some(base => base.definitionId === item.definitionId)
        || !integer(item.points, 1) || item.points !== group.item.points || !integer(item.rating, 1, 99)
        || !integer(item.price, 150, 15000000) || !integer(item.purchaseMaxBuy, item.price, 15000000)
        || item.fallbackAuthorized !== true || !integer(item.fallbackFrom, 1)
        || !group.items.some(base => base.definitionId === item.fallbackFrom && base.points === item.points
          && base.rating === item.rating)
        || !['futgg', 'futbin'].includes(item.quote?.source) || item.quote.definitionId !== item.definitionId
        || item.quote.price !== item.price || item.quote.error || !integer(item.quote.fetchedAt)
        || !integer(item.quote.expiresAt, item.quote.fetchedAt + 1)) fail('PURCHASE_JOURNAL_INVALID');
    fallbackDefinitions.add(item.definitionId);
  }
  const keys = new Set(), items = new Set(); let spent = 0;
  for (const entry of record.entries) {
    const group = record.route.groups[entry.groupIndex];
    const fallback = fallbackItems.find(row => row.groupIndex === entry.groupIndex
      && row.item?.definitionId === entry.definitionId)?.item;
    if (!group || typeof entry.key !== 'string' || keys.has(entry.key)
        || !['ready', 'waiting', 'buy-pending', 'bought', 'move-pending', 'club', 'rejected', 'consumed', 'missing'].includes(entry.state)
        || !integer(entry.definitionId, 1) || !group.items.some(i => i.definitionId === entry.definitionId) && !fallback
        || !integer(entry.groupIndex, 0, record.route.groups.length - 1)
        || entry.source !== group.source) fail('PURCHASE_JOURNAL_INVALID');
    keys.add(entry.key);
    if (entry.state === 'missing' && (record.schema !== 2 || entry.source !== 'inventory')) fail('PURCHASE_JOURNAL_INVALID');
    if (entry.source === 'inventory') {
      const selected = group.items.slice(0, group.quantity).find(item => item.id === entry.itemId && item.definitionId === entry.definitionId);
      if (!integer(entry.itemId, 1) || entry.price !== null || entry.cap !== null || entry.tradeId !== null
          || !selected || entry.state === 'missing' && (!['club', 'storage'].includes(selected.pile) || selected.replaceWith
            || selected.executionPile && selected.executionPile !== selected.pile)
          || !['ready', 'consumed', 'missing'].includes(entry.state) || items.has(entry.itemId)) fail('PURCHASE_JOURNAL_INVALID');
      items.add(entry.itemId); continue;
    }
    if (['buy-pending', 'bought', 'move-pending', 'club', 'consumed', 'rejected'].includes(entry.state)) {
      const allowed = group.items.find(item => item.definitionId === entry.definitionId) ?? fallback;
      if (!allowed || !integer(entry.itemId, 1) || !integer(entry.cap, 150, allowed.purchaseMaxBuy)
          || !integer(entry.price, 150, entry.cap) || typeof entry.tradeId !== 'string'
          || !/^[1-9]\d{0,19}$/.test(entry.tradeId) || items.has(entry.itemId)) fail('PURCHASE_JOURNAL_INVALID');
      items.add(entry.itemId);
      if (['bought', 'move-pending', 'club', 'consumed'].includes(entry.state)) spent += entry.price;
    } else if (entry.cap !== null && !integer(entry.cap, 150, 15000000)) fail('PURCHASE_JOURNAL_INVALID');
    if (entry.state === 'waiting' && (entry.itemId !== null || entry.price !== null || entry.tradeId !== null)) fail('PURCHASE_JOURNAL_INVALID');
  }
  if (spent !== record.spent) fail('PURCHASE_JOURNAL_INVALID');
  if (record.consumedIds.length !== record.entries.filter(e => e.state === 'consumed').length
      || record.entries.some(e => (e.state === 'consumed') !== record.consumedIds.includes(e.itemId))
      || record.fulfilled.some((n, i) => n !== record.entries.filter(e => e.groupIndex === i && e.state === 'consumed').length)) fail('PURCHASE_JOURNAL_INVALID');
  if (record.contribution) {
    const material = record.contribution.material;
    if (!Array.isArray(material) || !material.length || material.length > record.challenge.selectionLimit
        || new Set(material.map(row => row.item?.id)).size !== material.length
        || material.some(row => !record.entries.some(entry => ['ready', 'club'].includes(entry.state)
          && entry.groupIndex === row.groupIndex && entry.itemId === row.item?.id && entry.definitionId === row.item?.definitionId)
          || row.item?.points !== record.route.groups[row.groupIndex]?.item.points)) fail('PURCHASE_JOURNAL_INVALID');
  }
  return record;
}

export function createStreamlinedPurchaseJournal({ get, set, assertHeld = () => {} }) {
  const readStored = get;
  let lastArchive = null;
  ({ get, set } = createCompactStorage({ get, set }));
  const readRetired = async context => {
    let rows, raw;
    try {
      // Always read storage, including under the dispatch lock. Only reuse a
      // validated decode when this account's compressed bytes are identical.
      raw = await readStored(streamlinedRetiredPurchaseKey(context), []);
      if (lastArchive && same(context, lastArchive.context) && raw?.fcatStorage === lastArchive.raw.fcatStorage
          && raw.bytes === lastArchive.raw.bytes && raw.data === lastArchive.raw.data) {
        return structuredClone(lastArchive.rows);
      }
      rows = await decodeStoredValue(raw);
    } catch { fail('PURCHASE_JOURNAL_READ_FAILED'); }
    rows ??= [];
    if (!Array.isArray(rows) || rows.length > 50) fail('PURCHASE_ARCHIVE_INVALID');
    const operations = new Set();
    for (const row of rows) {
      if (!['user-abandoned', 'user-replanned', 'user-cancelled', 'user-isolated'].includes(row?.reason) || !integer(row.at) || !row.record
          || operations.has(row.record.operationId)) fail('PURCHASE_ARCHIVE_INVALID');
      validateStreamlinedPurchase(row.record, context); streamlinedPurchaseReservedIds(row.record);
      const isolated = row.reason === 'user-isolated';
      if (row.contributionJournal) {
        validateStreamlinedJournal(row.contributionJournal, context);
        if (row.contributionJournal.plan.challenge.id !== row.record.challenge.id
            || row.contributionJournal.plan.challenge.setId !== row.record.challenge.setId
            || !isolated && !canRetireStreamlinedPurchase(row.record, row.contributionJournal)) fail('PURCHASE_ARCHIVE_INVALID');
      }
      if (isolated ? !canIsolateStreamlinedPurchase(row.record, row.contributionJournal, row.lookup)
        : row.record.entries.some(entry => ['buy-pending', 'move-pending'].includes(entry.state))) fail('PURCHASE_ARCHIVE_INVALID');
      operations.add(row.record.operationId);
      if (['user-replanned', 'user-cancelled'].includes(row.reason)
          && !canClosePlan(row.reason, row.record, row.contributionJournal)) fail('PURCHASE_ARCHIVE_INVALID');
    }
    lastArchive = raw?.fcatStorage ? { context: structuredClone(context), raw: structuredClone(raw), rows } : null;
    return structuredClone(rows);
  };
  const retirementReason = async record => {
    const row = (await readRetired(record.context)).find(row => row.record.operationId === record.operationId);
    if (row && !same(row.record, record)) fail('PURCHASE_ARCHIVE_CONFLICT');
    return row?.reason ?? null;
  };
  const isRetired = async record => !!await retirementReason(record);
  const reservedFor = row => {
    if (row.reason === 'user-replanned') return row.record.consumedIds;
    const cancelled = cancelledStreamlinedPurchase(row.reason);
    const states = cancelled ? ['confirmed'] : ['waiting', 'pending', 'unknown'];
    return [...(cancelled ? row.record.consumedIds : streamlinedPurchaseReservedIds(row.record)),
      ...isolatedEntries(row).map(entry => entry.itemId),
      ...(row.contributionJournal?.batches.filter(batch => states.includes(batch.state))
        .flatMap(batch => batch.refs.map(ref => ref.id)) ?? [])];
  };
  const externalIds = record => record.plan.items.flatMap(item => item.replaceWith ? [item.id, item.replaceWith.id] : [item.id]);
  const reservedIds = async context => [...new Set([...(await readRetired(context)).flatMap(reservedFor),
    ...(await readIsolatedContributions(get, context)).flatMap(externalIds)])];
  const isolatedVersions = async (context, challenge) => new Set((await readRetired(context))
    .filter(row => sameTarget(row.record, challenge)).flatMap(isolatedEntries).map(entry => entry.definitionId));
  const isRetiredContribution = async record => {
    const row = (await readRetired(record.context)).find(row => row.contributionJournal?.plan.fingerprint === record.plan.fingerprint);
    if (row && !same(row.contributionJournal, record)) fail('PURCHASE_ARCHIVE_CONFLICT');
    return !!row;
  };
  const assertAvailable = async (context, challenge, refs = []) => {
    for (const old of await readIsolatedContributions(get, context)) {
      if (old.plan.challenge.id === challenge.id && old.plan.challenge.setId === challenge.setId) fail('HISTORY_TARGET_UNRESOLVED');
      const reserved = new Set(externalIds(old));
      if (refs.some(ref => reserved.has(ref.id ?? ref.itemId) || reserved.has(ref.replaceWith?.id))) fail('FOREIGN_PURCHASE_MATERIAL_RESERVED');
    }
    for (const row of await readRetired(context)) {
      const { record } = row;
      if ((record.contribution || row.contributionJournal?.batches.some(batch => ['pending', 'unknown'].includes(batch.state)))
          && record.challenge.id === challenge.id && record.challenge.setId === challenge.setId) fail('HISTORY_TARGET_UNRESOLVED');
      const reserved = new Set(reservedFor(row));
      const quarantined = isolatedEntries(row);
      if (refs.some(ref => reserved.has(ref.id ?? ref.itemId) || reserved.has(ref.replaceWith?.id)
          || ref.source === 'market' && quarantined.some(entry => entry.tradeId === ref.tradeId
            || sameTarget(record, challenge) && entry.definitionId === ref.definitionId))) fail('FOREIGN_PURCHASE_MATERIAL_RESERVED');
    }
  };
  const assertPlanAvailable = async plan => {
    const fingerprint = plan.fingerprint ?? JSON.stringify(plan);
    for (const row of await readRetired(plan.context)) {
      if ([row.record.fingerprint, row.record.contribution?.batchPlan?.fingerprint, row.contributionJournal?.plan.fingerprint]
        .includes(fingerprint)) fail('PURCHASE_HISTORY_RETIRED');
    }
    await assertAvailable(plan.context, plan.challenge, plan.items);
  };
  const read = async context => {
    let record;
    try { record = await get(streamlinedPurchaseKey(context), null); } catch { fail('PURCHASE_JOURNAL_READ_FAILED'); }
    return record == null ? null : structuredClone(validateStreamlinedPurchase(record, context));
  };
  const write = async (record, previousRevision = record.revision) => {
    assertHeld();
    const old = await read(record.context);
    if ((old?.revision ?? 0) !== previousRevision) fail('PURCHASE_JOURNAL_CHANGED');
    const next = validateStreamlinedPurchase({ ...structuredClone(record), revision: previousRevision + 1 }, record.context);
    if ((await readRetired(record.context)).some(row => row.record.operationId === next.operationId)) fail('PURCHASE_HISTORY_RETIRED');
    await assertAvailable(next.context, next.challenge, next.entries);
    try {
      assertHeld(); await set(streamlinedPurchaseKey(record.context), next); assertHeld();
      if (!same(next, await get(streamlinedPurchaseKey(record.context), null))) fail('PURCHASE_JOURNAL_WRITE_FAILED');
    } catch { fail('PURCHASE_JOURNAL_WRITE_FAILED'); }
    return structuredClone(next);
  };
  const archive = async record => {
    assertHeld(); validateStreamlinedPurchase(record, record.context);
    if (streamlinedPurchaseNeedsRecovery(record) && !await isRetired(record)) fail('PURCHASE_RECOVERY_REQUIRED');
    if (!same(record, await read(record.context))) fail('PURCHASE_JOURNAL_CHANGED');
    const key = `${streamlinedPurchaseKey(record.context)}:history:${encodeURIComponent(record.operationId)}:${record.revision}`;
    try {
      const prior = await get(key, null);
      if (prior !== null && !same(prior, record)) fail('PURCHASE_ARCHIVE_CONFLICT');
      assertHeld(); await set(key, structuredClone(record)); assertHeld();
      if (!same(record, await get(key, null))) fail('PURCHASE_JOURNAL_WRITE_FAILED');
    } catch { fail('PURCHASE_JOURNAL_WRITE_FAILED'); }
  };
  const retire = async (record, contributionJournal = null, reason = 'user-abandoned', lookup = null) => {
    assertHeld(); validateStreamlinedPurchase(record, record.context);
    if (!same(record, await read(record.context))) fail('PURCHASE_JOURNAL_CHANGED');
    const rows = await readRetired(record.context);
    if (rows.some(row => row.record.operationId === record.operationId)) {
      if (await retirementReason(record) !== reason) fail('PURCHASE_ARCHIVE_CONFLICT');
      return;
    }
    if (rows.length >= 50) fail('PURCHASE_ARCHIVE_FULL');
    if (reason === 'user-isolated') {
      if (contributionJournal) validateStreamlinedJournal(contributionJournal, record.context);
      if (!canIsolateStreamlinedPurchase(record, contributionJournal, lookup)) fail('PURCHASE_RECOVERY_REQUIRED');
    } else if (!canRetireStreamlinedPurchase(record, contributionJournal)
        || !['user-abandoned', 'user-replanned', 'user-cancelled'].includes(reason)
        || ['user-replanned', 'user-cancelled'].includes(reason) && !canClosePlan(reason, record, contributionJournal)) fail('PURCHASE_RECOVERY_REQUIRED');
    if (contributionJournal && (contributionJournal.plan.challenge.id !== record.challenge.id
        || contributionJournal.plan.challenge.setId !== record.challenge.setId)) fail('PURCHASE_ARCHIVE_INVALID');
    const key = `${streamlinedPurchaseKey(record.context)}:history:${encodeURIComponent(record.operationId)}:${record.revision}`;
    try {
      const prior = await get(key, null);
      if (prior !== null && !same(prior, record)) fail('PURCHASE_ARCHIVE_CONFLICT');
      assertHeld(); await set(key, structuredClone(record)); assertHeld();
      if (!same(record, await get(key, null))) fail('PURCHASE_JOURNAL_WRITE_FAILED');
      rows.push({ reason, at: Date.now(), record: structuredClone(record),
        ...(reason === 'user-isolated' ? { lookup: structuredClone(lookup) } : {}),
        ...(contributionJournal ? { contributionJournal: structuredClone(contributionJournal) } : {}) });
      assertHeld(); await set(streamlinedRetiredPurchaseKey(record.context), rows); assertHeld();
      if (!same(rows, await readRetired(record.context))) fail('PURCHASE_JOURNAL_WRITE_FAILED');
    } catch { fail('PURCHASE_JOURNAL_WRITE_FAILED'); }
  };
  return Object.freeze({ read, write, archive, retire, readRetired, retirementReason, isRetired, isRetiredContribution, reservedIds, isolatedVersions, assertAvailable, assertPlanAvailable });
}

export async function verifyStreamlinedPurchasedItem(get, context, item, challenge = null) {
  const proof = item?.purchaseReceipt;
  if (!proof || proof.itemId !== item.id || proof.definitionId !== item.definitionId) return false;
  const journal = createStreamlinedPurchaseJournal({ get });
  const record = await journal.read(context);
  if (!record || record.operationId !== proof.operationId || await journal.isRetired(record)) return false;
  if (!challenge || record.challenge.id !== challenge.id || record.challenge.setId !== challenge.setId
      || record.challenge.targetScore !== challenge.targetScore) return false;
  const entry = record.entries.find(row => row.itemId === item.id && row.definitionId === item.definitionId);
  return entry?.state === 'club' && entry.tradeId === proof.tradeId && entry.price === proof.price;
}
