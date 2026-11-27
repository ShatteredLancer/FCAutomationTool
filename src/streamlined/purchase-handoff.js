import { validateStreamlinedPurchase } from './purchase-journal.js';
import { validateStreamlinedJournal, isUnsentStreamlinedJournal } from './journal.js';
import { same, integer, fail } from './contract.js';
import { streamlinedPurchaseContributionPlan } from './recovery-isolation.js';

// Before replacing the single contribution journal, finish any matching outer
// purchase bookkeeping from its durable inner result. Otherwise a crash between
// the two checkpoints can leave an orphan marker after the proof is overwritten.
// This does not read EA, retry a transaction or infer an outcome from expiry.
export function projectStreamlinedPurchaseHandoff(purchase, previous) {
  if (!purchase?.contribution || !previous) return null;
  validateStreamlinedPurchase(purchase, previous.context);
  validateStreamlinedJournal(previous, previous.context);
  const marker = purchase.contribution, old = previous.plan.challenge;
  if (old.setId !== purchase.challenge.setId || old.id !== purchase.challenge.id) return null;
  const bound = streamlinedPurchaseContributionPlan(purchase);
  // A waiting-only contribution journal has never dispatched a native write.
  // When procurement has already rebuilt its current material batch, the old
  // unsent reservation may legitimately contain the same physical cards. It
  // is safe to replace that local reservation, and treating the overlap as a
  // foreign purchase leaves the recovered purchase journal permanently stuck.
  // Keep the existing handoff path when the marker still belongs to that
  // exact waiting batch, because that path clears the marker after replacement.
  if (isUnsentStreamlinedJournal(previous) && bound.fingerprint !== previous.plan.fingerprint) return null;
  if (bound.fingerprint !== previous.plan.fingerprint) {
    const reserved = new Set([...bound.items.map(item => item.id), ...purchase.entries
      .filter(entry => ['ready', 'buy-pending', 'bought', 'move-pending', 'club'].includes(entry.state)).map(entry => entry.itemId)]);
    const waiting = new Set(previous.batches.filter(batch => batch.state === 'waiting')
      .flatMap(batch => batch.refs.map(ref => ref.id)));
    const overlap = previous.plan.items.filter(item => reserved.has(item.id));
    // A mixed journal can contain a confirmed prefix followed by a waiting
    // remainder. The purchased material may be the exact remainder rebuilt
    // after recovery. Those entities were reserved locally but never sent to
    // EA, so replacing that reservation is safe. Any overlap with a confirmed
    // entity remains a hard stop because it could cause a duplicate
    // contribution. Pending and unknown states are kept behind the existing
    // journal guards and never qualify for this exception.
    const replaceableRemainder = overlap.length && previous.batches.some(batch => batch.state === 'waiting')
      && overlap.every(item => waiting.has(item.id))
      && previous.batches.every(batch => ['confirmed', 'waiting', 'rejected'].includes(batch.state));
    if (overlap.length && !replaceableRemainder) {
      const error = Error('FC27_STREAMLINED_PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED');
      error.mismatch = 'purchase-history-overlap'; throw error;
    }
    if (replaceableRemainder) return null;
    return null; // A disjoint stock cycle is not this marker's missing receipt.
  }
  if (previous.batches.length !== 1
      || !same(previous.plan.items, marker.material.map(row => row.item))
      || old.submittedScore !== purchase.submittedScore || old.targetScore !== purchase.challenge.targetScore) {
    fail('PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED');
  }
  const next = structuredClone(purchase), batch = previous.batches[0];
  if (isUnsentStreamlinedJournal(previous) || batch.state === 'rejected') {
    next.contribution = null;
    return validateStreamlinedPurchase(next, previous.context);
  }
  if (['pending', 'unknown'].includes(batch.state)) return null;
  const maximum = purchase.submittedScore + marker.material.reduce((sum, row) => sum + row.item.points, 0);
  if (batch.state !== 'confirmed' || batch.receipt?.status !== 'accepted'
      || batch.receipt.submittedScore !== previous.submittedScore
      || !integer(previous.submittedScore, purchase.submittedScore + 1, maximum)) fail('PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED');
  for (const row of marker.material) {
    const entry = next.entries.find(item => item.itemId === row.item.id && item.definitionId === row.item.definitionId);
    if (!entry || !['ready', 'club'].includes(entry.state) || next.consumedIds.includes(entry.itemId)) fail('PURCHASE_IDENTITY_CONFLICT');
    entry.state = 'consumed'; next.consumedIds.push(entry.itemId); next.fulfilled[row.groupIndex]++;
  }
  next.submittedScore = previous.submittedScore; next.contribution = null;
  next.completed = next.submittedScore >= next.challenge.targetScore;
  next.confirmedBatches = (next.confirmedBatches ?? 0) + 1;
  next.progressChanged = next.submittedScore !== maximum && !next.completed;
  return validateStreamlinedPurchase(next, previous.context);
}

// A purchase recovery can discard its local contribution marker only when the
// marker belongs to a never-dispatched remainder. Confirmed and rejected
// batches remain durable evidence. Pending or unknown batches never qualify.
export function canReplaceStreamlinedWaitingRemainder(purchase, previous) {
  if (!purchase?.contribution || !previous
      || previous.plan.fingerprint === purchase.contribution.batchPlan?.fingerprint) return false;
  if (isUnsentStreamlinedJournal(previous)) return true;
  if (previous.batches.some(batch => !['confirmed', 'waiting', 'rejected'].includes(batch.state))) return false;
  const bound = streamlinedPurchaseContributionPlan(purchase);
  const waiting = new Set(previous.batches.filter(batch => batch.state === 'waiting')
    .flatMap(batch => batch.refs.map(ref => ref.id)));
  if (!waiting.size) return false;
  const reserved = new Set([...bound.items.map(item => item.id), ...purchase.entries
    .filter(entry => ['ready', 'buy-pending', 'bought', 'move-pending', 'club'].includes(entry.state)).map(entry => entry.itemId)]);
  const overlap = previous.plan.items.filter(item => reserved.has(item.id));
  return overlap.length > 0 && overlap.every(item => waiting.has(item.id));
}
