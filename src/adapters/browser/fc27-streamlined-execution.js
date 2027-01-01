import { createFc27StreamlinedPersistence } from './fc27-streamlined-persistence.js';
import { reconcileExternalCancellation } from './fc27-streamlined-recovery.js';
import { isStreamlinedExternalSelection } from '../../streamlined/plan.js';
import { createFc27StreamlinedProvider } from '../ea/fc27-streamlined-provider.js';
import { createFc27StreamlinedPageMaintenance } from '../ea/fc27-streamlined-page.js';
import { readFc27Context } from '../ea/fc27-local-read.js';
import { createStreamlinedTransaction } from '../../streamlined/transaction.js';
import { fail, same } from '../../streamlined/contract.js';
import { traditionalJournalScope, normalizeTraditionalJournal, isTerminalTraditionalJournal } from '../../fc27/traditional-journal.js';
import { assertPuzzleBuyTargetAvailable } from '../../fc27/puzzle-buy-lifecycle.js';
import { maintainFc27PuzzlePurchases } from './fc27-puzzle-buy-lifecycle.js';
import { galleryPurchasePendingKey } from '../../gallery/purchase-session.js';
import { assertGalleryRelistSettled } from '../../gallery/relist-recovery.js';
import { createStreamlinedPurchaseJournal, verifyStreamlinedPurchasedItem, streamlinedPurchaseNeedsRecovery,
  streamlinedPurchaseAudit, canRetireStreamlinedPurchase, canRestartStreamlinedPurchase,
  canCancelStreamlinedPurchase, canIsolateStreamlinedPurchase } from '../../streamlined/purchase-journal.js';
import { createFc27StreamlinedProgressReader } from '../ea/fc27-streamlined-progress.js';
import { createFc27StreamlinedPurchaseAdapter } from '../ea/fc27-streamlined-purchase.js';
import { createStreamlinedProcurement } from '../../streamlined/procurement.js';
import { createFc27StreamlinedMaterializationRecovery } from '../ea/fc27-streamlined-materialize.js';
import { createStreamlinedMaterializationJournal } from '../../streamlined/materialization-journal.js';
import { assertStreamlinedRecoveryIsolation, isStreamlinedStockPlan, streamlinedPurchaseContributionPlan } from '../../streamlined/recovery-isolation.js';
import { projectStreamlinedPurchaseHandoff } from '../../streamlined/purchase-handoff.js';
import { createStreamlinedJournal, hasStreamlinedRemainder, isUnsentStreamlinedJournal, streamlinedContributionRetirementReason, streamlinedContributionRecovery,
  canReplaceStreamlinedRejectedWave } from '../../streamlined/journal.js';

export async function assertStreamlinedOtherTransactions(get, context) {
  const scope = traditionalJournalScope(context), raw = await get(scope, null);
  if (raw !== null && !isTerminalTraditionalJournal(normalizeTraditionalJournal(scope, raw))) throw Error('FC27_RECOVERY_REQUIRED');
  await assertPuzzleBuyTargetAvailable(get, scope, null, context);
  if (await get(galleryPurchasePendingKey(scope), null) !== null) throw Error('FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED');
  await assertGalleryRelistSettled(get, scope);
}

export async function createFc27StreamlinedExecution(root, { context, plan = null, get, set, lockManager, prices = null,
  canWrite = () => false, diagnosticLog = null, now = () => Date.now(), createMaintenance = createFc27StreamlinedPageMaintenance,
  createProvider = createFc27StreamlinedProvider, createPurchaseAdapter = createFc27StreamlinedPurchaseAdapter,
  candidateCatalog = null, localOnly = false } = {}) {
  // Local cancellation must remain available when an EA reader or a native
  // compatibility check cannot initialize. It never constructs a provider.
  if (!localOnly) {
    await maintainFc27PuzzlePurchases(root, { get, set });
    await assertStreamlinedOtherTransactions(get, context);
  }
  if (!same(readFc27Context(root), context)) fail('CONTEXT_CHANGED');
  const persistence = createFc27StreamlinedPersistence({ context, get, set, lockManager,
    readContext: () => readFc27Context(root), now,
    isArchivedContribution: record => marketJournal.isRetiredContribution(record),
    beforeBegin: plan => marketJournal.assertPlanAvailable(plan),
    beforeReplace: async (previous, next) => {
      const saved = await marketJournal.read(context);
      if (saved && await marketJournal.isRetired(saved)) return;
      // A new procurement may already own the outer slot while the single
      // inner slot still contains the archived run's exact snapshot. Its
      // released Club cards are not evidence of a second dispatch.
      if (saved?.contribution && await marketJournal.isRetiredContribution(previous)) return;
      // A known rejection committed no materials. Only the active procurement
      // marker can approve its replacement by a differently composed wave.
      // Unknown/confirmed overlaps still use the original handoff guards.
      if (activeProcurement && streamlinedPurchaseContributionPlan(saved)?.fingerprint === next.fingerprint
          && canReplaceStreamlinedRejectedWave(previous, next)) return;
      const settled = projectStreamlinedPurchaseHandoff(saved, previous);
      if (settled) await marketJournal.write(settled, saved.revision);
    } });
  const materializationStorage = { get, set: async (key, value) => {
    persistence.assertHeld();
    await set(key, value);
    persistence.assertHeld();
  } };
  const materializationJournal = createStreamlinedMaterializationJournal({ context, ...materializationStorage,
    assertCurrent: () => { if (!same(readFc27Context(root), context)) fail('CONTEXT_CHANGED'); } });
  const marketJournal = createStreamlinedPurchaseJournal({ get, set, assertHeld: persistence.assertHeld });
  let cancellation = null, cancelEpoch = 0;
  const cancellationTarget = (saved, challenge) => saved.challenge.id === challenge.id
    && saved.challenge.setId === challenge.setId && saved.challenge.targetScore === challenge.targetScore;
  const cancellationActions = {
    async inspectCancellation(challenge, failedLookup = null) {
      cancellation = null;
      const epoch = cancelEpoch;
      const saved = await marketJournal.read(context);
      const current = await persistence.journal.read(context);
      const preview = reason => ({ canCancel: false, reason, reserved: [
        ...(saved?.entries.filter(entry => ['consumed', 'missing', 'buy-pending', 'bought', 'move-pending'].includes(entry.state))
          .map(entry => entry.itemId) ?? []),
        ...(current?.batches.filter(batch => ['pending', 'unknown', 'confirmed'].includes(batch.state))
          .flatMap(batch => batch.refs.map(ref => ref.id)) ?? []),
      ] });
      const pending = current?.batches.find(batch => ['pending', 'unknown'].includes(batch.state));
      // Only an independent, manually selected inventory run can be closed
      // from another child. Never take ownership of a procurement handoff.
      if (current && isStreamlinedExternalSelection(current.plan) && !current.plan.execution
          && current.plan.items.every(item => item.source === 'inventory' && !item.purchaseReceipt)
          && (pending ? pending.receipt?.status === 'accepted' && !pending.receipt.challengeCompleted
            && pending.receipt.submittedScore < current.plan.challenge.targetScore
            : streamlinedContributionRetirementReason(current) === null)
          && (!saved || !streamlinedPurchaseNeedsRecovery(saved) || await marketJournal.isRetired(saved))) {
        await materializationJournal.assertSettled();
        await assertStreamlinedOtherTransactions(get, context);
        if (!same(readFc27Context(root), context)) fail('CONTEXT_CHANGED');
        if (epoch !== cancelEpoch) fail('CANCELLED');
        const external = { ...streamlinedContributionRecovery(current), foreign: !cancellationTarget(current.plan, challenge),
          receiptScore: pending?.receipt.submittedScore ?? current.submittedScore };
        const reserved = preview().reserved;
        cancellation = { saved, current, external, challenge };
        return { canCancel: true, external, reserved };
      }
      if (pending) {
        return preview('FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING');
      }
      if (!saved || !cancellationTarget(saved, challenge) || saved.completed) return null;
      const retired = await marketJournal.retirementReason(saved);
      if (retired) return retired === 'user-replanned' && challenge.submittedScore < saved.submittedScore
        ? preview('FC27_STREAMLINED_PROGRESS_CHANGED') : null;
      if (saved.contribution) return preview('FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING');
      if (failedLookup && same(saved, failedLookup.record)) {
        const lookup = failedLookup.missingPurchase;
        // A previous, finished SBC can occupy the shared inner slot. Never
        // include it in this archive; unresolved batches remain a hard stop.
        const own = current && cancellationTarget(current.plan, challenge) ? current : null;
        if ((!current || own || !hasStreamlinedRemainder(current)) && canIsolateStreamlinedPurchase(saved, own, lookup)) {
          await materializationJournal.assertSettled();
          await assertStreamlinedOtherTransactions(get, context);
          if (!same(readFc27Context(root), context)) fail('CONTEXT_CHANGED');
          if (epoch !== cancelEpoch) fail('CANCELLED');
          cancellation = { saved, current, lookup, own };
          return { canCancel: true, isolation: { phase: lookup.phase, definitionId: lookup.definitionId } };
        }
      }
      if (saved.entries.some(entry => ['buy-pending', 'move-pending', 'bought'].includes(entry.state))) {
        return preview('FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED');
      }
      if (!canCancelStreamlinedPurchase(saved, current)) {
        return preview('FC27_STREAMLINED_CANCEL_INDEPENDENT_PLAN');
      }
      await materializationJournal.assertSettled();
      await assertStreamlinedOtherTransactions(get, context);
      if (!same(readFc27Context(root), context)) fail('CONTEXT_CHANGED');
      if (epoch !== cancelEpoch) fail('CANCELLED');
      cancellation = { saved, current };
      return { canCancel: true, savedScore: saved.submittedScore,
        ...(current?.batches.some(batch => batch.state === 'confirmed') ? { contributionScore: current.submittedScore } : {}) };
    },
    async cancelPlan(challenge, checkTarget = () => {}) {
      if (!cancellation) fail('CANCEL_PLAN_CHANGED');
      const expected = cancellation, epoch = cancelEpoch;
      const release = await persistence.lock.acquire(context);
      if (typeof release !== 'function') fail('BUSY');
      try {
        const saved = await marketJournal.read(context), current = await persistence.journal.read(context);
        if (!same(saved, expected.saved) || !same(current, expected.current)) fail('CANCEL_PLAN_CHANGED');
        await assertStreamlinedOtherTransactions(get, context);
        await materializationJournal.assertSettled();
        // History copy and retirement index are separate, potentially
        // compressed writes. Check again after encoding, before each write.
        const check = () => {
          persistence.assertHeld();
          if (epoch !== cancelEpoch) fail('CANCELLED');
          checkTarget();
        };
        check();
        if (expected.external) {
          if (!cancellationTarget(expected, challenge)
              || saved && streamlinedPurchaseNeedsRecovery(saved) && !await marketJournal.isRetired(saved)) fail('CANCEL_PLAN_CHANGED');
          const journal = createStreamlinedJournal({ get, now, set: (key, value) => { check(); return set(key, value); } });
          let settled = current;
          if (expected.external.pendingWriteCount) {
            // Never project the previous SBC's score onto the open SBC.
            const refresh = !expected.external.foreign && challenge.submittedScore !== expected.external.receiptScore;
            const result = await reconcileExternalCancellation(root, { now, journal, check, expected: current, foreign: expected.external.foreign,
              maintenance: refresh ? await createMaintenance(root, { now }) : null });
            check();
            if (result.isolated) {
              cancellation = null;
              return { status: 'cancelled', isolated: true, reason: 'FC27_STREAMLINED_EXTERNAL_ISOLATED' };
            }
            settled = result.record;
          }
          check();
          if (hasStreamlinedRemainder(settled)) await journal.retire(settled);
          check();
          cancellation = null;
          return { status: 'cancelled', reason: 'FC27_STREAMLINED_PLAN_CANCELLED' };
        }
        if (!saved || await marketJournal.isRetired(saved) || !cancellationTarget(saved, challenge)) fail('CANCEL_PLAN_CHANGED');
        const guarded = createStreamlinedPurchaseJournal({ get, assertHeld: check,
          set: (key, value) => { check(); return set(key, value); } });
        if (expected.lookup) {
          await guarded.retire(saved, expected.own, 'user-isolated', expected.lookup);
          cancellation = null;
          return { status: 'cancelled', reason: 'FC27_STREAMLINED_PURCHASE_ISOLATED' };
        }
        if (!canCancelStreamlinedPurchase(saved, current)) fail('CANCEL_PLAN_CHANGED');
        await guarded.retire(saved, current, 'user-cancelled');
        cancellation = null;
        return { status: 'cancelled', reason: 'FC27_STREAMLINED_PLAN_CANCELLED' };
      } finally { await release(); }
    },
  };
  if (localOnly) return Object.freeze({ ...cancellationActions, stop() { cancelEpoch++; cancellation = null; } });
  const checkOtherTransactions = async (plan, batch) => {
    await assertStreamlinedOtherTransactions(get, context);
    await materializationJournal.assertSettled();
    await marketJournal.assertAvailable(context, plan.challenge, batch.refs);
    const saved = await marketJournal.read(context);
    if (saved && !await marketJournal.isRetired(saved)
        && (!activeProcurement || streamlinedPurchaseContributionPlan(saved)?.fingerprint !== plan.fingerprint)) {
      assertStreamlinedRecoveryIsolation(plan, batch.refs, saved);
    }
  };
  const maintenance = await createMaintenance(root, { now });
  const purchaseVerifier = async (item, proof, currentPlan = plan) => verifyStreamlinedPurchasedItem(get, context,
    { ...item, purchaseReceipt: proof },
    { id: currentPlan?.challenge?.id ?? 0, setId: currentPlan?.challenge?.setId ?? 0, targetScore: currentPlan?.challenge?.targetScore ?? 0 });
  let marketPurchase = null;
  let activeProcurement = null;
  let stopEpoch = 0;
  let historyToArchive = null;
  let contributionToArchive = null;
  const adapter = createProvider(root, { journal: persistence.journal, canWrite, now, maintenance,
    materializationStorage,
    onDiagnostic: row => contributionDiagnostic(row),
    checkOtherTransactions, purchaseVerifier });
  const contributionDiagnostic = row => {
    try { Promise.resolve(diagnosticLog?.record?.({ area: 'streamlined', event: 'contribution-transaction',
      phase: `contribution-${row.phase}`, status: row.status, reason: row.reason,
      definitionId: row.definitionId, source: row.source, offset: row.offset,
      localReason: row.localReason, attempt: row.attempt, attemptLimit: row.attemptLimit, waitMs: row.waitMs,
      methodPath: row.methodPath, observedHash: row.observedHash, expectedHash: row.expectedHash,
      mismatch: row.mismatch, cycleCountBefore: row.cycleCountBefore, cycleCountAfter: row.cycleCountAfter,
      responseCount: row.responseCount, foreignCount: row.foreignCount, wrongPileCount: row.wrongPileCount,
      identityMismatchCount: row.identityMismatchCount, factoryMismatchCount: row.factoryMismatchCount,
      selectedCount: row.selectedCount, missingCount: row.missingCount, stockMissingCount: row.stockMissingCount,
      purchasedMissingCount: row.purchasedMissingCount, exactFallback: row.exactFallback,
      httpStatus: row.httpStatus, count: row.count, currentScore: row.currentScore, targetScore: row.targetScore,
      setId: row.setId, challengeId: row.challengeId, confirmedBatches: row.confirmedBatches,
      waitingBatches: row.waitingBatches, pendingWriteCount: row.pendingWriteCount })).catch(() => {}); }
    catch { /* Diagnostic only. */ }
  };
  const transaction = createStreamlinedTransaction({ adapter, ...persistence, now, onDiagnostic: contributionDiagnostic });
  const createMarket = async plan => {
    if (!plan?.route?.groups?.some(group => group.source === 'market')) return null;
    await materializationJournal.assertSettled();
    const contribution = { adapter, journal: persistence.journal };
    const isolatedVersions = await marketJournal.isolatedVersions(context, plan.challenge);
    const native = await createPurchaseAdapter(root, { plan, persistence, canWrite, get, set, now, prices, candidateCatalog, isolatedVersions, contributionAdapter: contribution,
      onEvent: row => { try { Promise.resolve(diagnosticLog?.record?.({ area: 'streamlined',
        event: row.stage?.startsWith('contribution-') ? 'contribution-transaction' : 'purchase-native',
        phase: row.stage, status: row.status, currentScore: row.currentScore, targetScore: row.targetScore,
        attempt: row.attempt, attemptLimit: row.attemptLimit,
        methodPath: row.methodPath, observedHash: row.observedHash, expectedHash: row.expectedHash,
        mismatch: row.mismatch, cycleCountBefore: row.cycleCountBefore, cycleCountAfter: row.cycleCountAfter,
        definitionId: row.definitionId, maxBuy: row.maxBuy,
        referencePrice: row.stage === 'reference' ? row.price : undefined,
        actualPrice: row.stage === 'bid' ? row.price : undefined,
        requestedCount: row.requestedCount, responseCount: row.responseCount, acceptedCount: row.acceptedCount,
        foreignCount: row.foreignCount, unknownCount: row.unknownCount, offset: row.offset, reason: row.reason,
        selectedCount: row.selectedCount, missingCount: row.missingCount, stockMissingCount: row.stockMissingCount,
        purchasedMissingCount: row.purchasedMissingCount, exactFallback: row.exactFallback,
        localReason: row.localReason ?? (Number.isSafeInteger(row.errorCode) ? `FC27_NATIVE_ERROR_${row.errorCode}` : undefined),
        httpStatus: row.httpStatus, count: row.count, skippedCount: row.skippedCount })).catch(() => {}); } catch { /* diagnostic only */ } } });
    return Object.freeze({ ...native, async assertBudgetProgress(challenge) {
      const progress = await createFc27StreamlinedProgressReader(root, { now }).read(challenge);
      if (!progress.fresh || !same(progress.challenge, challenge)) fail('PROGRESS_CHANGED');
    }, async assertCurrent(record) {
      const current = await persistence.journal.read(context);
      if (current && current.plan.fingerprint !== streamlinedPurchaseContributionPlan(record)?.fingerprint
          && !isUnsentStreamlinedJournal(current)) {
        if (current.batches.some(batch => ['pending', 'unknown'].includes(batch.state))) fail('RECOVERY_REQUIRED');
        if (hasStreamlinedRemainder(current)) fail('PURCHASE_REMAINDER_RECOVERY_REQUIRED');
      }
      await native.assertCurrent(record);
    } });
  };
  return Object.freeze({ transaction, journal: persistence.journal,
    async inspectContributionHistory() {
      contributionToArchive = null;
      const record = await persistence.journal.read(context);
      if (!record || isUnsentStreamlinedJournal(record) || !hasStreamlinedRemainder(record)) return null;
      const recovery = streamlinedContributionRecovery(record);
      const unavailable = reason => ({ recovery, historyAction: { canArchive: false, kind: 'contribution', reason } });
      const reason = streamlinedContributionRetirementReason(record);
      if (reason) return unavailable(reason);
      // Pending moves/purchases must be handled by their existing recovery path.
      await materializationJournal.assertSettled();
      const purchase = await marketJournal.read(context);
      if (purchase && !await marketJournal.isRetired(purchase) && streamlinedPurchaseNeedsRecovery(purchase)) return unavailable('FC27_STREAMLINED_HISTORY_PURCHASE_MATERIAL');
      contributionToArchive = record;
      return { recovery: streamlinedContributionRecovery(record), historyAction: { canArchive: true, kind: 'contribution' } };
    },
    async archiveContributionHistory(challenge) {
      if (!contributionToArchive) fail('RECOVERY_REQUIRED');
      const expected = contributionToArchive;
      const release = await persistence.lock.acquire(context);
      if (typeof release !== 'function') fail('BUSY');
      try {
        await assertStreamlinedOtherTransactions(get, context);
        const candidate = await this.inspectContributionHistory(challenge);
        if (!candidate?.historyAction?.canArchive || !same(contributionToArchive, expected)) fail('JOURNAL_CHANGED');
        await persistence.journal.retire(expected); contributionToArchive = null;
        return { status: 'archived', reason: 'FC27_STREAMLINED_CONTRIBUTION_HISTORY_ARCHIVED' };
      } finally { await release(); }
    },
    async inspectInventoryRecovery(record) {
      const release = await persistence.lock.acquire(context);
      if (typeof release !== 'function') fail('BUSY');
      try {
        if (!same(record, await persistence.journal.read(context))) fail('JOURNAL_CHANGED');
        if (record.batches.some(batch => ['pending', 'unknown'].includes(batch.state))) fail('RECOVERY_REQUIRED');
        const refs = record.batches.filter(batch => batch.state === 'waiting').flatMap(batch => batch.refs);
        if (!refs.length) fail('RECOVERY_REQUIRED');
        await marketJournal.assertAvailable(context, record.plan.challenge, refs);
        const saved = await marketJournal.read(context);
        return saved && await marketJournal.isRetired(saved) ? true : assertStreamlinedRecoveryIsolation(record.plan, refs, saved);
      } finally { await release(); }
    },
    async recoverMaterialization() {
      const release = await persistence.lock.acquire(context);
      if (typeof release !== 'function') return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      try {
        const recovery = await createFc27StreamlinedMaterializationRecovery(root, {
          context, ...materializationStorage, assertCurrent: persistence.assertHeld,
        });
        return await recovery.recover();
      } finally { await release(); }
    },
    async recoverPurchase(challenge) {
      historyToArchive = null;
      const saved = await marketJournal.read(context);
      if (!saved || await marketJournal.isRetired(saved)) return { status: 'absent' };
      const current = await persistence.journal.read(context);
      const sameTarget = saved.challenge.setId === challenge.setId && saved.challenge.id === challenge.id;
      const independentStock = sameTarget && current && current.plan.challenge.setId === challenge.setId
        && current.plan.challenge.id === challenge.id && isStreamlinedStockPlan(current.plan)
        && current.plan.execution?.purchaseOperationId !== saved.operationId
        && streamlinedPurchaseContributionPlan(saved)?.fingerprint !== current.plan.fingerprint;
      if (!sameTarget || saved.challenge.targetScore !== challenge.targetScore || independentStock) {
        // Completion is not the settlement predicate: a stopped, fully settled
        // run can remain incomplete. Leave its history untouched. Unknown buys,
        // moves, contributions and unconsumed purchases still need recovery.
        const pending = streamlinedPurchaseNeedsRecovery(saved), audit = streamlinedPurchaseAudit(saved);
        const recovery = { kind: 'streamlined-purchase', setId: saved.challenge.setId,
          challengeId: saved.challenge.id, name: saved.challenge.name, ...audit };
        try { Promise.resolve(diagnosticLog?.record?.({ area: 'streamlined', event: 'purchase-recovery-state',
          phase: pending ? independentStock ? 'same-target-history' : 'other-target-pending' : 'settled-history', status: pending ? 'recovery-required' : 'ignored',
          setId: recovery.setId, challengeId: recovery.challengeId, ...audit })).catch(() => {}); } catch { /* diagnostic only */ }
        if (!pending) return { status: 'absent' };
        // Explicit retirement is only for another target, never an in-flight
        // buy/move or an unrelated unresolved inner contribution. A precisely
        // matching old contribution may be archived as unknown, never settled.
        let canArchive = false;
        try { canArchive = !sameTarget && canRetireStreamlinedPurchase(saved, current); }
        catch { /* Incomplete evidence must not offer retirement. */ }
        if (canArchive) historyToArchive = { saved: structuredClone(saved), current: structuredClone(current) };
        return { status: 'recovery-required', reason: 'FC27_STREAMLINED_OTHER_TARGET_PURCHASE_RECOVERY_REQUIRED',
          recovery, historyAction: { canArchive } };
      }
      if (saved.challenge.targetScore !== challenge.targetScore) fail('CONTEXT_CHANGED');
      if (!saved.plan) fail('PURCHASE_JOURNAL_INVALID');
      if (saved.completed) return { status: 'completed', record: saved };
      marketPurchase = await createMarket(saved.plan);
      if (!marketPurchase) fail('PURCHASE_ROUTE_UNVERIFIED');
      const driver = createStreamlinedProcurement({ journal: marketJournal, lock: persistence.lock, adapter: marketPurchase, now });
      // No fabricated approval: this path can only reconcile an existing
      // journal, persisting evidence locally without buy/move/contribution.
      activeProcurement = driver;
      try {
        const result = await driver.execute(saved.plan, null, { reconcileOnly: true });
        const inner = await persistence.journal.read(context);
        if (result.status === 'recovered' && canRestartStreamlinedPurchase(result.record, inner)) {
          historyToArchive = { saved: structuredClone(result.record), current: inner, restart: true };
          return { ...result, historyAction: { canArchive: true, kind: 'restart' } };
        }
        return result;
      }
      finally { activeProcurement = null; }
    },
    async archivePurchaseHistory(challenge) {
      if (!historyToArchive) fail('PURCHASE_RECOVERY_REQUIRED');
      const release = await persistence.lock.acquire(context);
      if (typeof release !== 'function') fail('BUSY');
      try {
        await assertStreamlinedOtherTransactions(get, context); await materializationJournal.assertSettled();
        const current = await persistence.journal.read(context), { saved, current: expected, restart } = historyToArchive;
        if (!same(current, expected)) fail('JOURNAL_CHANGED');
        if (restart) {
          if (saved.challenge.id !== challenge.id || saved.challenge.setId !== challenge.setId
              || saved.challenge.targetScore !== challenge.targetScore || !canRestartStreamlinedPurchase(saved, current)) fail('RECOVERY_REQUIRED');
          const progress = await createFc27StreamlinedProgressReader(root, { now }).read(challenge);
            if (!progress.fresh || !same(progress.challenge, challenge)
                || saved.inventoryReplanRequired && progress.challenge.submittedScore !== saved.submittedScore) fail('PROGRESS_CHANGED');
          await marketJournal.retire(saved, current, 'user-replanned'); historyToArchive = null;
            return { status: 'archived', reason: 'FC27_STREAMLINED_PURCHASE_RESTARTED',
              ...(saved.inventoryReplanRequired ? { planFreshInventory: true } : {}) };
        }
        if (saved.challenge.id === challenge.id && saved.challenge.setId === challenge.setId
            || !canRetireStreamlinedPurchase(saved, current)) fail('RECOVERY_REQUIRED');
        const ownInner = current?.plan.challenge.id === saved.challenge.id && current?.plan.challenge.setId === saved.challenge.setId;
        await marketJournal.retire(saved, ownInner ? current : null); historyToArchive = null;
        return { status: 'archived', reason: 'FC27_STREAMLINED_PURCHASE_HISTORY_ARCHIVED' };
      } finally { await release(); }
    },
    async purchase(plan, approval = {}, callbacks = {}) {
      // A purchase adapter owns request cancellation state. Recreate it for
      // every run so a stopped/recovered buyer cannot leak its closed state.
      const epoch = stopEpoch;
      marketPurchase = await createMarket(plan);
      if (!marketPurchase) fail('PURCHASE_ROUTE_UNVERIFIED');
      if (epoch !== stopEpoch) {
        marketPurchase.cancel?.();
        return { status: 'stopped', reason: 'FC27_STREAMLINED_STOPPED', record: await marketJournal.read(context) };
      }
      const runPlan = { ...plan, route: plan.route ?? { groups: [] } };
      const driver = createStreamlinedProcurement({ journal: marketJournal, lock: persistence.lock,
        adapter: marketPurchase, operationId: () => root.crypto.randomUUID(), now });
      activeProcurement = driver;
      try {
      return await driver.execute(runPlan, { ...approval,
          budget: approval.budget ?? runPlan.route.groups.filter(group => group.source === 'market').reduce((sum, group) => sum
            + group.quantity * Math.max(...group.items.map(item => item.purchaseMaxBuy ?? item.price)), 0),
          attempts: runPlan.execution?.purchaseAttempts ?? 3,
          idleMs: runPlan.execution?.partialWaitMs ?? 60000,
          expiresAt: approval.expiresAt ?? now() + 30 * 60 * 1000 }, callbacks);
      } finally { activeProcurement = null; }
    },
    prepare(plan) {
      if (canWrite() !== true) fail('WRITE_CONTRACT_UNVERIFIED');
      if (!persistence.inspect().supported) fail('EXCLUSIVE_ACCESS_REQUIRED');
      if (plan.challenge.status !== 'IN_PROGRESS') fail('INITIATION_UNVERIFIED');
      if (plan.items.some(item => item.source === 'inventory'
          && (!['club', 'storage', 'unassigned', 'transfer'].includes(item.pile)
            || ['unassigned', 'transfer'].includes(item.pile) && item.executionPile !== 'club'))) fail('PILE_UNVERIFIED');
      if (plan.items.some(item => item.source === 'market') && !plan.route?.groups?.some(group => group.source === 'market')) fail('PURCHASE_ROUTE_UNVERIFIED');
      maintenance.prepare(plan.items.filter(item => item.source === 'inventory'));
      return true;
    },
    stop() { stopEpoch++; activeProcurement?.stop(); transaction.stop(); },
  });
}
