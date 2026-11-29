import { assertStreamlinedPlan, pendingStreamlinedReplacement } from './plan.js';
import { same, integer, fail } from './contract.js';
import { projectStreamlinedReceipt } from './contribution.js';
import { hasStreamlinedRemainder, isUnsentStreamlinedJournal, canReplaceStreamlinedRemainder, streamlinedContributionRecovery, canRestartStreamlinedRejectedWave,
  canReplaceStreamlinedRejectedWave } from './journal.js';

// Adapter-neutral transaction driver. The production composition supplies a
// separately guarded writer; a read-only preview never grants approval.
export function createStreamlinedTransaction({ adapter, journal, lock, now = () => Date.now(), onDiagnostic = () => {} }) {
  let running = false, stopping = false;
  const safeReason = error => /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_TRANSACTION_UNCONFIRMED';
  const responseReason = reason => ['EA_CONTRIBUTION_RESPONSE_CONFLICT', 'EA_CONTRIBUTION_RESPONSE_UNVERIFIED',
    'EA_SQUAD_CONFLICT', 'EA_CONTRIBUTION_REJECTED'].includes(reason) ? `FC27_STREAMLINED_${reason}` : safeReason({ message: reason });
  const failureDetail = error => {
    const detail = { reason: safeReason(error) };
    if (integer(error?.httpStatus, 0, 599)) detail.httpStatus = error.httpStatus;
    if (typeof error?.localReason === 'string' && /^FC27_NATIVE_ERROR_\d{1,10}$/.test(error.localReason)) detail.localReason = error.localReason;
    if (detail.reason.startsWith('FC27_STREAMLINED_MATERIALIZE_')) {
      if (integer(error?.definitionId, 1)) detail.definitionId = error.definitionId;
      if (integer(error?.offset, 0, 29)) detail.offset = error.offset;
      if (['transfer', 'unassigned'].includes(error?.source)) detail.source = error.source;
    }
    for (const key of ['attempt', 'attemptLimit']) if (integer(error?.[key], 1, 3)) detail[key] = error[key];
    if (typeof error?.methodPath === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,159}$/.test(error.methodPath)) detail.methodPath = error.methodPath;
    if (typeof error?.observedHash === 'string' && (/^[a-f0-9]{64}$/.test(error.observedHash) || error.observedHash === 'oversized')) detail.observedHash = error.observedHash;
    if (typeof error?.expectedHash === 'string' && /^[a-f0-9]{64}$/.test(error.expectedHash)) detail.expectedHash = error.expectedHash;
    if (['completion-score-below-target', 'cycle-count-conflict', 'cycle-state-conflict', 'purchase-history-overlap'].includes(error?.mismatch)) detail.mismatch = error.mismatch;
    for (const key of ['cycleCountBefore', 'cycleCountAfter']) if (integer(error?.[key], 0, 1e9)) detail[key] = error[key];
    if (detail.reason === 'FC27_STREAMLINED_FRESH_ENTITY_UNVERIFIED'
        && error?.evidence?.phase === 'selected-club-read') {
      detail.mismatch = 'selected-club-read';
      for (const [source, target] of [['rows', 'responseCount'], ['unexpectedVersion', 'foreignCount'],
        ['wrongPile', 'wrongPileCount'], ['identityMismatch', 'identityMismatchCount'], ['factoryMismatch', 'factoryMismatchCount']]) {
        if (integer(error.evidence[source], 0, 250)) detail[target] = error.evidence[source];
      }
    }
    if (detail.reason === 'FC27_STREAMLINED_MATERIAL_MISSING'
        && ['selected-club-read', 'selected-storage-read'].includes(error?.evidence?.phase)) {
      detail.mismatch = error.evidence.phase;
      if (integer(error.evidence.definitionId, 1)) detail.definitionId = error.evidence.definitionId;
      for (const [source, target] of [['selectedCount', 'selectedCount'], ['missingCount', 'missingCount'],
        ['stockMissingCount', 'stockMissingCount'], ['purchasedMissingCount', 'purchasedMissingCount']]) {
        if (integer(error.evidence[source], 0, 250)) detail[target] = error.evidence[source];
      }
      if (error.evidence.exactFallback === true) detail.exactFallback = true;
    }
    return detail;
  };
  const diagnose = (phase, status, record, batch, detail = {}) => {
    // Fixed stages, codes and arithmetic only. Never pass plans, receipts,
    // physical identities or arbitrary exception text to the diagnostic sink.
    try { Promise.resolve(onDiagnostic({ phase, status, count: batch?.refs?.length,
      currentScore: record?.submittedScore, targetScore: record?.plan?.challenge?.targetScore,
      ...(typeof detail === 'function' ? detail() : detail) })).catch(() => {}); } catch { /* Diagnostic failures do not affect transactions. */ }
  };
  const observe = async (record, batch) => {
    let phase = 'readback', confirmed;
    try {
      const evidence = await adapter.reconcile(record, batch);
      const receipt = batch.receipt;
      // A repeated Challenge can reset to zero after granting its award. Only
      // independently verified cycle change plus our durable receipt supports
      // this case; a zero cache/page score alone proves nothing.
      const reset = receipt?.challengeCompleted === true && receipt.submittedScore >= record.plan.challenge.targetScore
        && evidence?.cycleResetConfirmed === true && evidence.submittedScore === 0;
      const submittedScore = reset ? receipt.submittedScore : evidence?.submittedScore;
      if (evidence?.fresh !== true || !same(evidence.context, record.context)
          || evidence.setId !== record.plan.challenge.setId || evidence.challengeId !== record.plan.challenge.id
          || !integer(evidence.observedAt) || now() < evidence.observedAt || now() - evidence.observedAt > 15000
          || !Array.isArray(evidence.absent) || !same(evidence.absent, batch.refs)
          || !integer(submittedScore) || submittedScore <= record.submittedScore
          || submittedScore > record.submittedScore + batch.refs.reduce((sum, ref) => sum + ref.points, 0)
          || receipt && receipt.submittedScore !== submittedScore
          || evidence.operationConfirmed !== true) fail('RECONCILIATION_REQUIRED');
      confirmed = { ...evidence, submittedScore, finalizationReason: null };
      // Cache/page maintenance follows authoritative readback, never precedes it.
      // A failed finalizer leaves the durable receipt recoverable and prevents
      // another batch. Recovery repeats only idempotent local maintenance.
      diagnose('readback', 'verified', record, batch, { currentScore: submittedScore,
        ...(['challenge-count', 'receipt-completed-state', 'receipt-reset-state'].includes(evidence.cycleResetProof)
          ? { mismatch: evidence.cycleResetProof, cycleCountBefore: receipt?.previousTimesCompleted, cycleCountAfter: evidence.timesCompleted } : {}) });
      phase = 'finalization';
      if (typeof adapter.finalize === 'function' && await adapter.finalize(record, batch, confirmed) !== true) fail('FINALIZATION_REQUIRED');
      return confirmed;
    } catch (error) {
      diagnose(phase, 'blocked', record, batch, () => ({ ...failureDetail(error),
        ...(confirmed ? { currentScore: confirmed.submittedScore } : {}) }));
      if (phase === 'finalization') return { ...confirmed, finalizationReason: safeReason(error) };
      throw error;
    }
  };
  const finalizationPending = (record, evidence) => ({
    status: 'recovery-required', reason: evidence.finalizationReason, record,
    // Display-only verified progress. The durable batch stays unknown until
    // local maintenance/checkpoint completes; this never authorizes more work.
    confirmation: { submittedScore: evidence.submittedScore, targetScore: record.plan.challenge.targetScore,
      completed: evidence.submittedScore >= record.plan.challenge.targetScore, finalizationPending: true },
  });
  const execute = async (plan, approval, { onProgress = () => {}, stopped = () => false, restartRejected = false } = {}) => {
    if (running) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
    running = true; stopping = false;
    const shouldStop = () => stopping || stopped();
    let release, record, activeBatch, phase = 'preflight';
    const report = (phase, index) => { try { onProgress({ phase, index, total: approval.batchIndices.length,
      submittedScore: record?.submittedScore ?? plan.challenge.submittedScore,
      targetScore: plan.challenge.targetScore }); } catch { /* display only */ } };
    try {
      assertStreamlinedPlan(plan);
      if (adapter?.capabilities?.contributionVerified !== true) fail('WRITE_CONTRACT_UNVERIFIED');
      if (approval?.approved !== true || approval.fingerprint !== plan.fingerprint
          || !Array.isArray(approval.batchIndices) || !approval.batchIndices.length
          || new Set(approval.batchIndices).size !== approval.batchIndices.length
          || approval.batchIndices.some((i, n) => !integer(i, 0, plan.batches.length - 1) || n && i <= approval.batchIndices[n - 1])
          || plan.status === 'partial' && approval.allowPartial !== true) fail('APPROVAL_REQUIRED');
      release = await lock.acquire(plan.context);
      if (typeof release !== 'function') fail('BUSY');
      record = await journal.read(plan.context);
      if (restartRejected === true && canRestartStreamlinedRejectedWave(record, plan)) {
        // This execute call already owns the mutation lock and a fresh explicit
        // approval. Archive the rejection before resetting this exact wave;
        // normal fresh entity/policy/progress validation still precedes send.
        record = await journal.begin(plan, { restartRejected: true, expectedRevision: record.revision });
      } else if (restartRejected === true && canReplaceStreamlinedRejectedWave(record, plan)) {
        // The approved outer run may add newly bought cards to its rejected
        // wave. Preserve its failed attempt before revalidating the new batch.
        record = await journal.begin(plan, { replaceRejected: true, expectedRevision: record.revision });
      }
      const replaceRemainder = record?.plan.fingerprint !== plan.fingerprint && canReplaceStreamlinedRemainder(record, plan);
      if (!record || record.plan.fingerprint !== plan.fingerprint
          && (isUnsentStreamlinedJournal(record) || !hasStreamlinedRemainder(record) && record.batches.every(b => ['confirmed', 'rejected'].includes(b.state)) || replaceRemainder)) {
        record = await journal.begin(plan, { replaceRemainder });
      }
      if (record.plan.fingerprint !== plan.fingerprint) {
        const foreign = record.plan.challenge.setId !== plan.challenge.setId || record.plan.challenge.id !== plan.challenge.id
          || record.plan.challenge.targetScore !== plan.challenge.targetScore;
        throw Object.assign(Error(foreign ? 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED' : 'FC27_STREAMLINED_RECOVERY_REQUIRED'),
          { recovery: streamlinedContributionRecovery(record) });
      }
      if (record.batches.some(b => ['pending', 'unknown'].includes(b.state))) fail('RECOVERY_REQUIRED');
      if (record.batches.some(b => b.progressChanged) && record.submittedScore < plan.challenge.targetScore) fail('PROGRESS_CHANGED');
      const finishReplacements = async index => {
        const batch = record.batches[index];
        if (shouldStop() || !pendingStreamlinedReplacement(record, batch)) return;
        phase = 'replacement';
        await adapter.replaceConsumed(record, batch, { stopped: shouldStop, onProgress: row => onProgress({
          ...row, index, total: approval.batchIndices.length, submittedScore: record.submittedScore, targetScore: plan.challenge.targetScore,
        }) });
        batch.replacementsConfirmed = true;
        record = await journal.write(plan.context, record, record.revision);
      };
      for (const index of approval.batchIndices) {
        let batch = record.batches[index];
        activeBatch = batch;
        if (batch.state === 'confirmed') { await finishReplacements(index); continue; }
        if (batch.state !== 'waiting') fail('REPLAN_REQUIRED');
        if (shouldStop() || record.submittedScore >= plan.challenge.targetScore) break;
        // verify must check exact current entities, guards, native rules, account,
        // expiry and progress after every batch. No save-squad operation exists.
        phase = 'validation';
        report('validation', index);
        if (await adapter.verify(plan, batch, record.submittedScore, {
          stopped: shouldStop, onProgress: row => { try { onProgress({ ...row, index, total: approval.batchIndices.length }); } catch { /* display only */ } },
        }) !== true) fail('MATERIAL_CHANGED');
        if (shouldStop()) break;
        phase = 'checkpoint';
        record.batches[index].state = 'pending';
        record.batches[index].startingScore = record.submittedScore;
        record = await journal.write(plan.context, record, record.revision);
        batch = record.batches[index];
        let reply;
        report('contribution', index);
        phase = 'dispatch';
        if (shouldStop()) {
          // The intent is durable, but the transport has not been invoked.
          // Restore the exact unsent state before releasing the mutation lock.
          record.batches[index].state = 'waiting';
          delete record.batches[index].startingScore;
          record = await journal.write(plan.context, record, record.revision);
          return { status: 'stopped', record };
        }
        try { reply = await adapter.contribute(plan, batch, { stopped: shouldStop }); }
        catch (error) {
          diagnose('dispatch', 'unknown', record, batch, () => failureDetail(error));
          reply = { status: 'unknown' };
        }
        diagnose('response', 'unknown', record, batch, () => ({
          status: ['accepted', 'rejected', 'unknown'].includes(reply?.status) ? reply.status : 'unknown',
          ...(integer(reply?.code, 100, 599) ? { httpStatus: reply.code } : {}),
          ...(reply?.reason ? { reason: responseReason(reply.reason) } : {}),
        }));
        if (reply?.status === 'rejected') {
          const cancelled = shouldStop() && reply.reason === 'FC27_STREAMLINED_CANCELLED';
          record.batches[index].state = cancelled ? 'waiting' : 'rejected';
          if (cancelled) delete record.batches[index].startingScore;
          record = await journal.write(plan.context, record, record.revision);
          if (cancelled) return { status: 'stopped', record };
          return { status: 'rejected', reason: reply.reason, record };
        }
        // Save the accepted receipt before any readback which can time out.
        // Restart recovery can then distinguish a completed/reset cycle from
        // an uncommitted request. Persistent failure leaves pending; any retry
        // below is local storage only, never another contribution request.
        phase = 'receipt';
        if (reply?.status === 'accepted' && reply.schema !== undefined) {
          try {
            record.batches[index].receipt = projectStreamlinedReceipt(reply, {
              setId: plan.challenge.setId, challengeId: plan.challenge.id, previousScore: record.submittedScore,
              maxScore: record.submittedScore + batch.refs.reduce((sum, ref) => sum + ref.points, 0),
              itemIds: batch.refs.map(ref => ref.id) });
          } catch {
            diagnose('receipt', 'invalid', record, batch, { reason: 'FC27_STREAMLINED_RECEIPT_INVALID' });
            record.batches[index].state = 'unknown';
            record = await journal.write(plan.context, record, record.revision);
            return { status: 'recovery-required', reason: 'FC27_STREAMLINED_RECEIPT_INVALID', record };
          }
          diagnose('receipt', 'verified', record, batch, { httpStatus: record.batches[index].receipt.code });
          phase = 'checkpoint';
          try { record = await journal.write(plan.context, record, record.revision); }
          catch (error) {
            if (error?.message !== 'FC27_STREAMLINED_JOURNAL_WRITE_FAILED') throw error;
            // Retry only this validated local receipt checkpoint, once. The
            // contribution request is never replayed. Revision guards still
            // prevent overwriting a checkpoint that actually succeeded.
            record = await journal.write(plan.context, record, record.revision);
          }
          batch = record.batches[index];
        }
        // Stop is deferred until this contribution's reconcile/writeback ends.
        phase = 'readback';
        try {
          report('reconciliation', index);
          const evidence = await observe(record, batch);
          if (evidence.finalizationReason) {
            record.batches[index].state = 'unknown';
            record = await journal.write(plan.context, record, record.revision);
            return finalizationPending(record, evidence);
          }
          const expected = record.submittedScore + batch.refs.reduce((sum, ref) => sum + ref.points, 0);
          record.batches[index].state = 'confirmed';
          record.batches[index].progressChanged = evidence.submittedScore !== expected;
          record.submittedScore = evidence.submittedScore;
          record.rewardState = evidence.rewardConfirmed === true ? 'confirmed' : 'unknown';
        } catch (error) {
          record.batches[index].state = 'unknown';
          record = await journal.write(plan.context, record, record.revision);
          return { status: 'recovery-required', ...failureDetail(error), record };
        }
        phase = 'checkpoint';
        record = await journal.write(plan.context, record, record.revision);
        report('confirmed', index);
        await finishReplacements(index);
        if (record.batches[index].progressChanged && record.submittedScore < plan.challenge.targetScore) {
          return { status: 'replan-required', reason: 'FC27_STREAMLINED_PROGRESS_CHANGED', record };
        }
      }
      return { status: shouldStop() ? 'stopped' : record.submittedScore >= plan.challenge.targetScore ? 'completed' : 'partial', record };
    } catch (error) {
      if (shouldStop() && phase === 'validation' && error?.message === 'FC27_STREAMLINED_CANCELLED') return { status: 'stopped', record };
      diagnose(phase, 'blocked', record, activeBatch, () => ({ ...failureDetail(error),
        ...(error.recovery ? error.recovery : {}) }));
      return { status: 'blocked', ...failureDetail(error), ...(error.recovery ? { recovery: error.recovery } : {}),
        ...(phase === 'validation' && error.message === 'FC27_STREAMLINED_MATERIAL_MISSING'
          && Array.isArray(error.missingStockIds) ? { missingStockIds: error.missingStockIds } : {}),
        ...(phase === 'replacement' ? { replacementPending: true } : {}),
        ...(['validation', 'replacement'].includes(phase) && record?.plan?.fingerprint === plan.fingerprint
          ? { record } : {}) };
    }
    finally { try { await release?.(); } finally { running = false; } }
  };
  const recover = async (context, target = null) => {
    if (running) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
    running = true; let release, record, batch;
    try {
      release = await lock.acquire(context);
      if (typeof release !== 'function') fail('BUSY');
      record = await journal.read(context);
      if (!record) return { status: 'absent' };
      if (target && (record.plan.challenge.setId !== target.setId || record.plan.challenge.id !== target.challengeId
          || target.targetScore !== undefined && record.plan.challenge.targetScore !== target.targetScore)) {
        // A page-local recovery must not reconcile or display another SBC's
        // account-wide journal. Login recovery has no target and can reconcile
        // that record with its own page-independent adapter.
        if (isUnsentStreamlinedJournal(record) || !hasStreamlinedRemainder(record) && record.batches.every(b => ['confirmed', 'rejected'].includes(b.state))) {
          return { status: 'absent' };
        }
        return { status: 'recovery-required', reason: 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED',
          recovery: streamlinedContributionRecovery(record) };
      }
      batch = record.batches.find(b => ['pending', 'unknown'].includes(b.state));
      if (!batch) return { status: 'observed', record };
      const evidence = await observe(record, batch);
      if (evidence.finalizationReason) return finalizationPending(record, evidence);
      batch.progressChanged = evidence.submittedScore !== record.submittedScore + batch.refs.reduce((sum, ref) => sum + ref.points, 0);
      batch.state = 'confirmed'; record.submittedScore = evidence.submittedScore;
      if (batch.progressChanged && record.submittedScore < record.plan.challenge.targetScore) {
        const saved = await journal.write(context, record, record.revision);
        return { status: 'replan-required', reason: 'FC27_STREAMLINED_PROGRESS_CHANGED', record: saved };
      }
      record.rewardState = evidence.rewardConfirmed === true ? 'confirmed' : 'unknown';
      return { status: 'recovered', record: await journal.write(context, record, record.revision) };
    } catch (error) {
      diagnose('recovery', 'recovery-required', record, batch, () => failureDetail(error));
      return { status: 'recovery-required', ...failureDetail(error) };
    }
    finally { try { await release?.(); } finally { running = false; } }
  };
  return Object.freeze({ execute, recover, stop: () => { stopping = true; } });
}
