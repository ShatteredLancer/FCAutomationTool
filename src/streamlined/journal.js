import { contextKey, createSeasonContext } from '../fc27/prelaunch-contract.js';
import { assertStreamlinedPlan, isStreamlinedExternalSelection, pendingStreamlinedReplacement } from './plan.js';
import { same, integer, fail, streamlinedDeadlineReprojection } from './contract.js';
import { projectStreamlinedReceipt } from './contribution.js';
import { createCompactStorage } from '../runtime/compact-storage.js';

export const STREAMLINED_JOURNAL_SCHEMA = 1;
// A waiting-only journal is a reservation created before any contribution
// request. Its captured score may be stale after native/manual progress, so
// score equality cannot turn it into a recovery record. Any dispatch marker,
// receipt, or progress change keeps the journal recoverable.
export const isUnsentStreamlinedJournal = record => record?.batches?.length > 0
  && record.batches.every(batch => batch.state === 'waiting' && batch.startingScore === undefined
    && batch.receipt === undefined && batch.progressChanged !== true);
export const hasStreamlinedRemainder = record => record?.batches.some(batch => batch.state === 'waiting'
  || pendingStreamlinedReplacement(record, batch)) === true;
// Explicitly abandoning a never-sent remainder does not undo confirmed work.
// External moves and procurement have separate journals: the execution layer
// must verify they are settled before offering or committing retirement.
export function streamlinedContributionRetirementReason(record) {
  const confirmed = record?.batches?.filter(batch => batch.state === 'confirmed') ?? [];
  if (record?.batches?.some(batch => ['pending', 'unknown'].includes(batch.state))) return 'FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING';
  if (!record || !confirmed.length) return 'FC27_STREAMLINED_HISTORY_NO_CONFIRMED';
  if (!record.plan.items.every(item => item.source === 'inventory' && ['club', 'storage', 'transfer', 'unassigned'].includes(item.pile) && !item.purchaseReceipt)
      || record.plan.execution?.purchaseScope || record.plan.route?.groups?.some(group => group.source === 'market')) return 'FC27_STREAMLINED_HISTORY_PURCHASE_MATERIAL';
  if (!confirmed.every(batch => batch.receipt?.status === 'accepted')
      || Math.max(...confirmed.map(batch => batch.receipt.submittedScore)) !== record.submittedScore) return 'FC27_STREAMLINED_HISTORY_RECEIPT_UNVERIFIED';
  if (record.batches.some(batch => batch.progressChanged)) return 'FC27_STREAMLINED_HISTORY_PROGRESS_CHANGED';
  if (!hasStreamlinedRemainder(record)) return 'FC27_STREAMLINED_HISTORY_NO_REMAINDER';
  if (!record.batches.every(batch => batch.state === 'confirmed' || batch.state === 'rejected'
      || batch.state === 'waiting' && batch.startingScore === undefined && batch.receipt === undefined)) return 'FC27_STREAMLINED_HISTORY_REMAINDER_DISPATCHED';
  return null;
}
export const canRetireStreamlinedContribution = record => streamlinedContributionRetirementReason(record) === null;
export const streamlinedContributionRecovery = record => ({
  setId: record.plan.challenge.setId, challengeId: record.plan.challenge.id,
  targetScore: record.plan.challenge.targetScore, currentScore: record.submittedScore,
  confirmedBatches: record.batches.filter(batch => batch.state === 'confirmed').length,
  waitingBatches: record.batches.filter(batch => batch.state === 'waiting').length,
  ...(record.batches.some(batch => pendingStreamlinedReplacement(record, batch)) ? { replacementPending: true } : {}),
  pendingWriteCount: record.batches.filter(batch => ['pending', 'unknown'].includes(batch.state)).length,
});
// A new explicit plan may replace only the never-dispatched remainder of a
// confirmed stock run, starting at exactly its durable score. Keep the whole
// old journal first; pending/unknown writes and purchased/external cards are
// not a cancellable planning reservation.
export function canReplaceStreamlinedRemainder(record, plan) {
  const stock = candidate => candidate.items.every(item => item.source === 'inventory'
    && ['club', 'storage'].includes(item.pile) && !item.purchaseReceipt && !item.replaceWith)
    && !candidate.execution?.purchaseScope && !candidate.route?.groups?.some(group => group.source === 'market');
  const confirmed = record?.batches?.filter(batch => batch.state === 'confirmed') ?? [];
  const consumed = new Set(confirmed.flatMap(batch => batch.refs.map(ref => ref.id)));
  return !!record && same(record.context, plan.context)
    && record.plan.challenge.setId === plan.challenge.setId && record.plan.challenge.id === plan.challenge.id
    && record.plan.challenge.targetScore === plan.challenge.targetScore
    && record.submittedScore === plan.challenge.submittedScore && record.submittedScore < plan.challenge.targetScore
    && confirmed.length > 0 && confirmed.every(batch => batch.receipt?.status === 'accepted')
    && Math.max(...confirmed.map(batch => batch.receipt.submittedScore)) === record.submittedScore
    && record.batches.some(batch => batch.state === 'waiting')
    && record.batches.every(batch => ['waiting', 'confirmed', 'rejected'].includes(batch.state) && !batch.progressChanged)
    && stock(record.plan) && stock(plan) && !plan.items.some(item => consumed.has(item.id));
}
const states = ['waiting', 'pending', 'confirmed', 'rejected', 'unknown'];
// Only the purchased single-wave bridge opts into a fresh explicit attempt.
// Rejected means the response was definitively non-committing; unknown and
// accepted receipts never qualify. Replacement keeps the exact target,
// policy and score; a same-fingerprint restart additionally keeps the wave.
export function canRestartStreamlinedRejectedWave(record, plan) {
  return record?.plan?.fingerprint === plan?.fingerprint && canReplaceStreamlinedRejectedWave(record, plan);
}
export function canReplaceStreamlinedRejectedWave(record, plan) {
  const batch = record?.batches?.[0];
  const previous = record?.plan?.challenge, next = plan?.challenge;
  // A definitive, receipt-free rejection can be archived under the existing
  // explicit execute/revalidation path after one reviewed deadline reprojection.
  // Never rewrite the old record or apply this exception to pending receipts.
  const sameChallenge = same(previous, next) || streamlinedDeadlineReprojection(previous?.endTime, next?.endTime)
    && same({ ...previous, endTime: next.endTime }, next);
  return record?.retired !== true && same(record?.context, plan?.context)
    && sameChallenge && same(record?.plan?.policy, plan?.policy)
    && record?.batches?.length === 1 && plan?.batches?.length === 1
    && batch.state === 'rejected' && batch.receipt === undefined && !batch.progressChanged
    && batch.startingScore === record.submittedScore && record.submittedScore === plan.challenge.submittedScore;
}
const refOf = item => ({ id: item.id, definitionId: item.definitionId, points: item.points, pile: item.pile,
  ...(item.executionPile ? { executionPile: item.executionPile } : {}) });
export function streamlinedJournalKey(context) { return contextKey(context, 'streamlined-contribution'); }
export function validateStreamlinedJournal(record, context) {
  if (record?.schema !== 1 || !same(record.context, createSeasonContext(context)) || !integer(record.revision, 1)
      || !integer(record.updatedAt) || !integer(record.submittedScore)
      || !Array.isArray(record.batches) || !integer(record.plan?.challenge?.selectionLimit, 1, 1000)) fail('JOURNAL_INVALID');
  assertStreamlinedPlan(record.plan);
  if (record.retired !== undefined && (record.retired !== true || !canRetireStreamlinedContribution(record))) fail('JOURNAL_INVALID');
  if (!same(record.context, record.plan.context) || record.batches.length !== record.plan.batches.length
        || record.batches.some((batch, i) => !states.includes(batch.state) || batch.index !== i
        || !same(batch.refs, record.plan.batches[i].map(refOf)))
      || record.batches.filter(b => ['pending', 'unknown'].includes(b.state)).length > 1) fail('JOURNAL_INVALID');
  let previousScore = record.plan.challenge.submittedScore;
  for (const batch of record.batches) {
    if (batch.replacementsConfirmed !== undefined && (batch.replacementsConfirmed !== true
        || batch.state !== 'confirmed' || !record.plan.batches[batch.index].some(item => item.replaceWith))) fail('JOURNAL_INVALID');
    // Selected batches can be executed out of plan order across approvals.
    // Bind each receipt to its durable pre-dispatch score, not its UI index.
    if (batch.startingScore !== undefined && (!integer(batch.startingScore, record.plan.challenge.submittedScore,
      record.submittedScore) || batch.state === 'waiting')) fail('JOURNAL_INVALID');
    const start = batch.startingScore ?? previousScore;
    const maxScore = start + batch.refs.reduce((sum, ref) => sum + ref.points, 0);
    if (batch.receipt !== undefined) {
      const projected = projectStreamlinedReceipt(batch.receipt, { challengeId: record.plan.challenge.id,
        setId: record.plan.challenge.setId, previousScore: start, maxScore, itemIds: batch.refs.map(ref => ref.id) });
      if (!['pending', 'unknown', 'confirmed'].includes(batch.state) || !same(projected, batch.receipt)) fail('JOURNAL_INVALID');
    }
    if (batch.state === 'confirmed') previousScore = batch.receipt?.submittedScore ?? maxScore;
  }
  return record;
}

const isolationKey = context => `${streamlinedJournalKey(context)}:isolated`;
function canIsolateExternal(record) {
  const pending = record?.batches.find(batch => ['pending', 'unknown'].includes(batch.state));
  return pending?.receipt?.status === 'accepted' && pending.receipt.code === 200 && !pending.receipt.transportWarning
    && !pending.receipt.challengeCompleted && pending.receipt.submittedScore < record.plan.challenge.targetScore
    && isStreamlinedExternalSelection(record.plan) && !record.plan.execution
    && record.plan.items.every(item => item.source === 'inventory' && !item.purchaseReceipt);
}

// Isolated contributions remain unresolved. Keep exact snapshots so the old
// target and physical identities stay reserved even after the slot is reused.
export async function readIsolatedContributions(get, context) {
  const rows = await get(isolationKey(context), []) ?? [];
  if (!Array.isArray(rows) || rows.length > 50 || rows.some(row => !canIsolateExternal(validateStreamlinedJournal(row, context)))) {
    fail('JOURNAL_INVALID');
  }
  return structuredClone(rows);
}

export function createStreamlinedJournal({ get, set, now = () => Date.now(), canReplaceArchived = async () => false } = {}) {
  ({ get, set } = createCompactStorage({ get, set }));
  let tail = Promise.resolve();
  const read = async context => {
    let record;
    try { record = await get(streamlinedJournalKey(context), null); } catch { fail('JOURNAL_READ_FAILED'); }
    return record == null ? null : structuredClone(validateStreamlinedJournal(record, context));
  };
  const write = (context, record, previousRevision = 0) => {
    const task = tail.then(async () => {
      const current = await read(context);
      if ((current?.revision ?? 0) !== previousRevision) fail('JOURNAL_CHANGED');
      const next = validateStreamlinedJournal({ ...structuredClone(record), revision: previousRevision + 1, updatedAt: now() }, context);
      try {
        await set(streamlinedJournalKey(context), next);
        if (!same(await get(streamlinedJournalKey(context), null), next)) fail('JOURNAL_READBACK_FAILED');
      } catch { fail('JOURNAL_WRITE_FAILED'); }
      return structuredClone(next);
    });
    tail = task.catch(() => {}); return task;
  };
  const isolated = context => readIsolatedContributions(get, context);
  const isIsolated = async record => canIsolateExternal(record)
    && (await isolated(record.context)).some(row => same(row, record));
  return Object.freeze({ read: async context => {
    const record = await read(context);
    return record?.retired || await isIsolated(record) ? null : record;
  }, write, isolated,
    async isolate(expected) {
      const prior = await read(expected.context);
      if (!same(prior, expected) || !canIsolateExternal(prior)) fail('JOURNAL_CHANGED');
      const rows = await isolated(expected.context);
      if (rows.length >= 50 || rows.some(row => row.revision === prior.revision)) fail('JOURNAL_ARCHIVE_CONFLICT');
      rows.push(prior);
      await set(isolationKey(prior.context), rows);
      if (!same(rows, await isolated(prior.context))) fail('JOURNAL_ARCHIVE_FAILED');
    },
    async retire(expected) {
      const task = tail.then(async () => {
        const prior = await read(expected.context);
        if (!same(prior, expected)) fail('JOURNAL_CHANGED');
        if (!canRetireStreamlinedContribution(prior)) fail('RECOVERY_REQUIRED');
        const key = `${streamlinedJournalKey(expected.context)}:history:${prior.revision}`;
        try {
          const saved = await get(key, null);
          if (saved != null && !same(saved, prior)) fail('JOURNAL_ARCHIVE_CONFLICT');
          if (saved == null) await set(key, structuredClone(prior));
          if (!same(await get(key, null), prior)) fail('JOURNAL_ARCHIVE_FAILED');
        } catch { fail('JOURNAL_ARCHIVE_FAILED'); }
        // Keep the revision so later history keys cannot collide after retirement.
        const retired = validateStreamlinedJournal({ ...prior, retired: true, revision: prior.revision + 1, updatedAt: now() }, expected.context);
        try {
          await set(streamlinedJournalKey(expected.context), retired);
          if (!same(await get(streamlinedJournalKey(expected.context), null), retired)) fail('JOURNAL_READBACK_FAILED');
        } catch { fail('JOURNAL_WRITE_FAILED'); }
      });
      tail = task.catch(() => {}); return task;
    }, async begin(plan, { replaceRemainder = false, restartRejected = false, replaceRejected = false, expectedRevision = null } = {}) {
    assertStreamlinedPlan(plan);
    if (plan.items.some(item => item.source !== 'inventory')) fail('PURCHASE_PENDING');
    const prior = await read(plan.context);
    const restart = prior?.revision === expectedRevision && (restartRejected && canRestartStreamlinedRejectedWave(prior, plan)
      || replaceRejected && canReplaceStreamlinedRejectedWave(prior, plan));
    if ((restartRejected || replaceRejected) && !restart) fail('RECOVERY_REQUIRED');
    const replacement = replaceRemainder && prior?.plan.fingerprint !== plan.fingerprint
      && canReplaceStreamlinedRemainder(prior, plan);
    if (replaceRemainder && !replacement) fail('RECOVERY_REQUIRED');
    if (prior && !prior.retired && !isUnsentStreamlinedJournal(prior)
        && (hasStreamlinedRemainder(prior) || prior.batches.some(b => ['pending', 'unknown'].includes(b.state))) && !replacement
        && !await isIsolated(prior) && !await canReplaceArchived(prior)) fail('RECOVERY_REQUIRED');
    if (replacement || restart) {
      const key = `${streamlinedJournalKey(plan.context)}:history:${prior.revision}`;
      try {
        const saved = await get(key, null);
        if (saved != null && !same(saved, prior)) fail('JOURNAL_ARCHIVE_CONFLICT');
        if (saved == null) await set(key, structuredClone(prior));
        if (!same(await get(key, null), prior)) fail('JOURNAL_ARCHIVE_FAILED');
      } catch { fail('JOURNAL_ARCHIVE_FAILED'); }
    }
    return write(plan.context, { schema: 1, context: plan.context, plan, submittedScore: plan.challenge.submittedScore,
      rewardState: 'unknown', batches: plan.batches.map((batch, index) => ({ index, state: 'waiting',
      refs: batch.map(refOf) })) }, prior?.revision ?? 0);
  } });
}
