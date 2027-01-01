import { normalizeStreamlinedSettings, createStreamlinedSettings } from '../../streamlined/settings.js';
import { filterStreamlinedItems } from '../../streamlined/eligibility.js';
import { runStreamlinedPlan } from '../../streamlined/planner.js';
import { createStreamlinedPlan, isStreamlinedExternalSelection, pendingStreamlinedReplacement } from '../../streamlined/plan.js';
import { same, fail, integer, STREAMLINED_MIN_BUY_PRICE } from '../../streamlined/contract.js';
import { runStreamlinedRoutes, expandStreamlinedRoute } from '../../streamlined/routes.js';
import { streamlinedQuoteFailure, streamlinedQuoteCoverage, validStreamlinedQuote, fatalStreamlinedQuoteFailure, STREAMLINED_QUOTE_BUDGET_MS } from '../../streamlined/quotes.js';
import { normalizeStreamlinedProtectionFailure } from '../../streamlined/protection.js';
import { createStreamlinedPurchaseScope } from '../../streamlined/purchase-scope.js';
import { cancelledStreamlinedPurchase, carriesStreamlinedPurchaseBudget, streamlinedBudgetAdditionOffer, streamlinedTotalPurchaseSpent,
  streamlinedPurchaseAudit, streamlinedPurchaseNeedsRecovery, createStreamlinedPurchaseJournal,
  streamlinedSupplyExclusions } from '../../streamlined/purchase-journal.js';
import { readStreamlinedExternalRows, planStreamlinedExternalSelection } from '../../streamlined/external-selection.js';

// Execution is optional and only entered through the separate contribution action.
// Public quotes are read only on Solve,
// deduplicated by version, using the account's single purchase price source.
export function createFc27StreamlinedSession({ inspect, readInputs, refreshSquad = null, refreshTransfer, readTransferClubConflicts,
  reloadInventory, readClubForReplan, readProgressForReplan, readMarketCandidates = null, get, set, prices, diagnosticLog = null,
  now = () => Date.now(), schedule, createExecution = null, createCancellation = null } = {}) {
  const settings = createStreamlinedSettings({ get, set });
  let busy = false, stopRequested = false, preview = null, activeExecution = null, routePreview = null, planningRun = 0;
  let history = null, externalView = null, cancellation = null, detached = null, failedLookup = null;
  const purchaseJournal = createStreamlinedPurchaseJournal({ get });
  const safeReason = error => /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_EXECUTION_UNAVAILABLE';
  const executionEvidence = error => {
    if (!error || typeof error !== 'object') return {};
    const evidence = {};
    if (typeof error.methodPath === 'string' && /^[A-Za-z][A-Za-z0-9_.]{0,159}$/.test(error.methodPath)) evidence.methodPath = error.methodPath;
    if (typeof error.observedHash === 'string' && (/^[a-f0-9]{64}$/.test(error.observedHash) || error.observedHash === 'oversized')) evidence.observedHash = error.observedHash;
    if (typeof error.expectedHash === 'string' && /^[a-f0-9]{64}$/.test(error.expectedHash)) evidence.expectedHash = error.expectedHash;
    return evidence;
  };
  const log = row => { try { Promise.resolve(diagnosticLog?.record?.({ area: 'streamlined', event: 'plan', ...row })).catch(() => {}); } catch { /* diagnostic only */ } };
  const externalFailure = (error, event) => {
    const reason = safeReason(error), protectionFailure = reason === 'FC27_STREAMLINED_PROTECTION_UNVERIFIED'
      ? normalizeStreamlinedProtectionFailure(error?.evidence) : null;
    log({ event, status: 'blocked', reason, ...protectionFailure });
    return { status: 'blocked', reason, liveExecutionEnabled: false, ...(protectionFailure ? { protectionFailure } : {}) };
  };
  const logRoute = (route, phase = 'selected') => {
    if (!route) return;
    log({ event: 'route-summary', phase, currentScore: route.score, count: route.count,
      estimatedCost: route.purchaseCost, materialValue: route.materialValue, totalValue: route.totalValue,
      routeInventoryCount: route.inventoryCount, routeMarketCount: route.marketCount,
      minBatches: route.minBatches, repeatPurchaseCount: route.repeatPurchaseCount });
    if (phase !== 'selected') return;
    for (const group of route.groups.slice(0, 16)) log({ event: 'route-group', source: group.source,
      phase: group.item.pile ?? 'market', definitionId: group.item.definitionId, rating: group.item.rating,
      unitScore: group.item.points, count: group.quantity, requestedCount: group.items.length,
      referencePrice: group.item.price, maxBuy: group.item.purchaseMaxBuy });
  };
  const capture = () => {
    const value = inspect();
    if (!value?.context || !value.challenge) fail('PAGE_UNAVAILABLE');
    // Parent Set metadata is display-only.  Keep it out of the executable
    // origin so progress changes in another child cannot invalidate the
    // current challenge's frozen plan or journal.
    const { setOverview: _setOverview, ...stable } = value;
    return stable;
  };
  const readSetOverview = () => {
    const value = inspect();
    if (!value?.context || !value.challenge) fail('PAGE_UNAVAILABLE');
    return value.setOverview ?? null;
  };
  const unchanged = origin => { const current = capture(); if (!same(current, origin)) fail('CONTEXT_CHANGED'); };
  // Cancelling a settled local plan is deliberately independent of EA's
  // current submitted-score read. The score may be different because the
  // previous contribution was already accepted. Keep the account and exact
  // child challenge bound, while allowing the live score/status to change.
  const sameChild = (current, origin) => !!origin && same(current.context, origin.context)
    && current.challenge.id === origin.challenge.id && current.challenge.setId === origin.challenge.setId
    && current.challenge.targetScore === origin.challenge.targetScore;
  const unchangedCancellation = origin => {
    const current = capture();
    if (!sameChild(current, origin)) fail('CONTEXT_CHANGED');
    return current.challenge;
  };
  const pendingRosterChecks = new Set();
  const withRosterRefresh = async (origin, read) => {
    const key = JSON.stringify(origin.context);
    if (!pendingRosterChecks.has(key)) {
      try { return read(); } catch (error) {
        const evidence = error?.evidence;
        const inactive = evidence?.phase === 'protection-active-state' && evidence.mismatch === 'inactive';
        const unloaded = evidence?.phase === 'protection-slot-list' && evidence.count === 0 && evidence.mismatch === 'length';
        if (!refreshSquad || error?.message !== 'FC27_STREAMLINED_PROTECTION_UNVERIFIED' || !(inactive || unloaded)) throw error;
      }
    }
    // EA may update the active flag before the detail read fails. Retry both
    // reads on the next explicit preview instead of trusting that partial update.
    pendingRosterChecks.add(key);
    const check = () => { unchanged(origin); if (stopRequested) fail('CANCELLED'); };
    check();
    await refreshSquad(check);
    check();
    pendingRosterChecks.delete(key);
    const result = read();
    log({ event: 'planning-read', phase: 'protection-squad-detail', status: 'verified' });
    return result;
  };
  const foreignContributionHistory = async (execution, origin) => {
    if (typeof execution?.inspectContributionHistory !== 'function') return null;
    const candidate = await execution.inspectContributionHistory(origin.challenge);
    unchanged(origin);
    const old = candidate?.recovery;
    if (!old || old.setId === origin.challenge.setId && old.challengeId === origin.challenge.id
        && old.targetScore === origin.challenge.targetScore) return null;
    return { ...candidate, status: 'blocked', reason: 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED' };
  };
  const confirmedCompletion = record => record?.submittedScore >= record?.plan?.challenge.targetScore
    && Array.isArray(record.batches) && record.batches.length > 0
    && record.batches.every(batch => batch.state === 'confirmed' && batch.receipt?.status === 'accepted')
    && record.batches.some(batch => batch.receipt.challengeCompleted === true
      && batch.receipt.submittedScore >= record.plan.challenge.targetScore);
  // Shared read-only recovery. Both entry points hold the session busy guard.
  const recoverCurrent = async () => {
    failedLookup = null;
    preview = null; routePreview = null; history = null; externalView = null;
    if (typeof createExecution !== 'function') return { status: 'blocked', reason: 'FC27_STREAMLINED_WRITE_CONTRACT_UNVERIFIED' };
    try {
      const origin = capture(); activeExecution = await createExecution(origin.context); unchanged(origin);
      const materialization = typeof activeExecution.recoverMaterialization === 'function'
        ? await activeExecution.recoverMaterialization(origin.context) : { status: 'absent' };
      if (['recovery-required', 'blocked', 'replan-required'].includes(materialization.status)) {
        log({ event: 'recovery', status: materialization.status, reason: materialization.reason });
        return materialization;
      }
      let contribution, warning, purchaseRecovery;
      let purchase = typeof activeExecution.recoverPurchase === 'function'
        ? await activeExecution.recoverPurchase(origin.challenge) : { status: 'absent' };
      if (purchase.historyAction?.canArchive === true && typeof activeExecution.archivePurchaseHistory === 'function') {
        history = { origin, execution: activeExecution, kind: purchase.historyAction.kind };
      }
      if (purchase.record?.inventoryReplanRequired && !purchase.missingPurchase) {
        const result = history?.kind === 'restart'
          ? { ...purchase, status: 'replan-required', reason: 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED' }
          : { ...purchase, status: 'recovery-required', reason: 'FC27_STREAMLINED_PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED' };
        log({ event: 'recovery', status: result.status, reason: result.reason, ...streamlinedPurchaseAudit(result.record),
          setId: origin.challenge.setId, challengeId: origin.challenge.id, currentScore: result.record.submittedScore,
          targetScore: origin.challenge.targetScore });
        return result;
      }
      if (['recovery-required', 'blocked', 'replan-required'].includes(purchase.status)) {
        if (purchase.reason === 'FC27_STREAMLINED_OTHER_TARGET_PURCHASE_RECOVERY_REQUIRED') {
          // Recover this target independently. A separate exact-identity
          // proof may isolate stock-only work; it never settles the foreign
          // purchase or approves its buys/moves/contributions.
          contribution = await activeExecution.transaction.recover(origin.context,
            { setId: origin.challenge.setId, challengeId: origin.challenge.id, targetScore: origin.challenge.targetScore });
          const current = capture(), record = contribution.record;
          if (!same(current.context, origin.context) || current.challenge.id !== origin.challenge.id
              || current.challenge.setId !== origin.challenge.setId) fail('CONTEXT_CHANGED');
          const ownRecord = record && same(record.context, origin.context)
            && record.plan?.challenge.id === origin.challenge.id && record.plan.challenge.setId === origin.challenge.setId
            && record.plan.challenge.targetScore === origin.challenge.targetScore;
          const completedHistory = ownRecord && ['observed', 'recovered'].includes(contribution.status) && confirmedCompletion(record);
          let isolationReason;
          if (!completedHistory && ownRecord && ['observed', 'recovered'].includes(contribution.status)
              && typeof activeExecution.inspectInventoryRecovery === 'function') {
            try {
              if (await activeExecution.inspectInventoryRecovery(record) === true) {
                warning = { reason: 'FC27_STREAMLINED_FOREIGN_PURCHASE_ISOLATED', recovery: purchase.recovery };
              }
            } catch (error) { isolationReason = safeReason(error); }
          }
          const result = { ...purchase, ...(isolationReason ? { reason: isolationReason } : {}),
            contributionRecovery: contribution, ...(ownRecord ? { record } : {}) };
          log({ event: 'recovery', status: completedHistory || warning ? 'observed' : result.status, reason: completedHistory
            ? current.challenge.submittedScore < record.submittedScore ? 'FC27_STREAMLINED_PREVIOUS_CYCLE_COMPLETED' : 'FC27_STREAMLINED_COMPLETED'
            : warning?.reason ?? result.reason,
            setId: purchase.recovery?.setId, challengeId: purchase.recovery?.challengeId,
            pendingWriteCount: purchase.recovery?.pendingWriteCount,
            unconsumedPurchaseCount: purchase.recovery?.unconsumedPurchaseCount,
            contributedCount: purchase.recovery?.contributedCount, purchasesSettled: purchase.recovery?.purchasesSettled,
            currentScore: ownRecord ? record.submittedScore : undefined,
            targetScore: ownRecord ? record.plan.challenge.targetScore : undefined });
          if (!warning && !completedHistory) return result;
          purchaseRecovery = purchase; purchase = { status: 'absent' };
          if (warning) log({ event: 'recovery-isolation', status: 'verified', reason: warning.reason,
            setId: origin.challenge.setId, challengeId: origin.challenge.id, currentScore: record.submittedScore });
        } else {
          const lookup = purchase.missingPurchase;
          if (lookup && purchase.record && purchase.reason === 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED') {
            unchanged(origin);
            failedLookup = { record: purchase.record, missingPurchase: lookup };
          }
          log({ event: 'recovery', status: purchase.status, reason: purchase.reason,
            setId: origin.challenge.setId, challengeId: origin.challenge.id, currentScore: origin.challenge.submittedScore,
            targetScore: origin.challenge.targetScore, ...streamlinedPurchaseAudit(purchase.record),
            ...(lookup ? { phase: lookup.phase, definitionId: lookup.definitionId, mismatch: 'purchase-location' } : {}) });
          return purchase;
        }
      }
      contribution ??= await activeExecution.transaction.recover(origin.context,
        { setId: origin.challenge.setId, challengeId: origin.challenge.id, targetScore: origin.challenge.targetScore });
      if (!history && (contribution.reason === 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED'
          || ['observed', 'recovered'].includes(contribution.status))
          && typeof activeExecution.inspectContributionHistory === 'function') {
        // Reconciliation may just have refreshed the native child. Bind the
        // archive action to that exact post-readback page, not the stale one.
        const refreshed = capture();
        if (!sameChild(refreshed, origin) || !same(refreshed, origin)
            && !(contribution.status === 'recovered' && refreshed.challenge.submittedScore === contribution.record?.submittedScore
              && same(refreshed, { ...origin, challenge: { ...origin.challenge, status: refreshed.challenge.status,
                submittedScore: refreshed.challenge.submittedScore, remainingScore: refreshed.challenge.remainingScore } }))) fail('CONTEXT_CHANGED');
        const candidate = await activeExecution.inspectContributionHistory(refreshed.challenge);
        unchanged(refreshed);
        if (candidate) {
          contribution = { ...contribution, ...candidate };
          if (candidate.historyAction?.canArchive) history = { origin: refreshed, execution: activeExecution, kind: 'contribution' };
        }
      }
      let result = ['recovery-required', 'blocked', 'replan-required'].includes(contribution.status) || purchase.status === 'absent'
        ? contribution : { ...purchase, contributionRecovery: contribution };
      if (purchaseRecovery) result = { ...result, ...(warning ? { warning } : {}), purchaseRecovery,
        ...(history ? { historyAction: { canArchive: true } } : {}) };
      if (materialization.status !== 'absent') {
        result = { ...result, materializationRecovery: materialization };
        if (result.status === 'absent' && materialization.status === 'recovered') {
          result = { ...materialization, ...result, status: 'recovered', materializationRecovery: materialization };
        }
      }
      const current = capture();
      if (!same(current.context, origin.context) || current.challenge.id !== origin.challenge.id
          || current.challenge.setId !== origin.challenge.setId) fail('CONTEXT_CHANGED');
      if (!['recovery-required', 'replan-required', 'blocked'].includes(result.status) && confirmedCompletion(result.record)
          && result.record.plan.challenge.targetScore === current.challenge.targetScore
          && current.challenge.submittedScore < result.record.submittedScore) {
        result = { ...result, status: 'completed', reason: 'FC27_STREAMLINED_PREVIOUS_CYCLE_COMPLETED' };
      }
      log({ event: 'recovery', status: result.status, reason: result.reason, localReason: result.historyAction?.reason, currentScore: result.record?.submittedScore,
        targetScore: result.record?.challenge?.targetScore ?? result.record?.plan?.challenge.targetScore, ...streamlinedPurchaseAudit(result.record),
        setId: origin.challenge.setId, challengeId: origin.challenge.id,
        ...(result.recovery ? { setId: result.recovery.setId, challengeId: result.recovery.challengeId,
          currentScore: result.recovery.currentScore, targetScore: result.recovery.targetScore,
          confirmedBatches: result.recovery.confirmedBatches, waitingBatches: result.recovery.waitingBatches,
          pendingWriteCount: result.recovery.pendingWriteCount } : {}) });
      const record = result.record;
      if (record && !['recovery-required', 'replan-required', 'blocked'].includes(result.status)) {
        if (!same(current.context, record.context) || current.challenge.id !== record.plan.challenge.id
            || current.challenge.setId !== record.plan.challenge.setId) fail('CONTEXT_CHANGED');
        const needsReplacement = record.batches?.some(batch => pendingStreamlinedReplacement(record, batch));
        const completed = record.submittedScore >= record.plan.challenge.targetScore && !needsReplacement;
        // Manual external plans use the existing inventory-first objective
        // without an economic route. Recover the ordering rule from frozen
        // contents without adding fields to the durable Journal schema.
        const externalSelection = isStreamlinedExternalSelection(record.plan);
        if (externalSelection && !record.plan.execution && !record.plan.items.some(item => item.replaceWith)) {
          const clubs = new Set(record.plan.items.filter(item => item.pile === 'club').map(item => item.definitionId));
          if (record.batches.some(batch => batch.state === 'waiting' && batch.refs.some(ref =>
            ['transfer', 'unassigned'].includes(ref.pile) && clubs.has(ref.definitionId)))) {
            return { ...result, status: 'blocked', reason: 'FC27_STREAMLINED_EXTERNAL_SELECTION_LEGACY' };
          }
        }
        let input;
        try {
          input = await withRosterRefresh(current, () => {
            if (!completed) activeExecution.prepare(record.plan);
            return readInputs({ maxRating: record.plan.policy.maxRating,
              marketMaxRating: record.plan.policy.marketMaxRating ?? record.plan.policy.maxRating,
              ...(externalSelection ? { sources: ['club', 'transfer', 'unassigned'] } : {}) });
          });
        } catch (error) {
          unchanged(current);
          if (result.historyAction?.kind !== 'restart' || stopRequested) throw error;
          return { ...result, status: 'blocked', reason: safeReason(error) };
        }
        unchanged(current);
        preview = completed ? null : { origin: current, input, items: record.plan.items, plan: record.plan, execution: activeExecution, externalSelection };
        return { ...result, preview: { ...record.plan, plan: record.plan, liveExecutionEnabled: !completed,
          quoteSource: record.plan.items.find(item => item.quote)?.quote?.source ?? 'unknown', externalSelection, record } };
      }
      return result;
    } catch (error) {
      preview = null;
      const protectionFailure = normalizeStreamlinedProtectionFailure(error?.evidence);
      const result = { status: 'recovery-required', reason: safeReason(error), ...(protectionFailure ? { protectionFailure } : {}) };
      log({ event: 'recovery', status: result.status, reason: result.reason, ...protectionFailure });
      return result;
    }
    finally { activeExecution = null; }
  };
  return Object.freeze({
    readSetOverview() {
      const origin = capture(), overview = readSetOverview();
      unchanged(origin);
      return overview;
    },
    async readSettings(global = false) { const origin = capture(); const value = await settings.read(origin.context, global ? null : origin.challenge.id); unchanged(origin); return { ...origin, settings: value }; },
    async saveSettings(value, global = false) { const origin = capture(); const result = await settings.save(origin.context, global ? null : origin.challenge.id, value); unchanged(origin); return result; },
    stop() {
      stopRequested = true; cancellation = null;
      if (typeof activeExecution?.stop === 'function') activeExecution.stop();
      else activeExecution?.transaction?.stop?.();
    },
    clearPreview() { preview = null; routePreview = null; history = null; externalView = null; cancellation = null; },
    resolveDisplayItem(ref) {
      const view = preview ?? (externalView && { ...externalView, items: externalView.snapshot.rows.map(row => row.item) });
      if (!view) return null;
      if (!view.items.some(item => item.key === ref?.key && item.source === ref?.source
          && item.id === ref?.id && item.definitionId === ref?.definitionId)) return null;
      try { unchanged(view.origin); return view.input.resolveDisplayItem?.(ref) ?? null; }
      catch { return null; }
    },
    async readExternalInventory(value) {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      busy = true; stopRequested = false; preview = null; routePreview = null; history = null; externalView = null;
      const run = ++planningRun;
      try {
        const config = { ...normalizeStreamlinedSettings(value), sources: ['club', 'transfer', 'unassigned'] }, origin = capture();
        const input = await withRosterRefresh(origin, () => readInputs(config)); input.assertCurrent();
        const reservedIds = [...await purchaseJournal.reservedIds(origin.context),
          ...(sameChild(origin, detached) ? detached.reserved : [])];
        unchanged(origin); input.assertCurrent();
        if (stopRequested || run !== planningRun) fail('CANCELLED');
        if (!same(input.context, origin.context) || !same(input.challenge, origin.challenge)) fail('CONTEXT_CHANGED');
        const snapshot = readStreamlinedExternalRows({ ...input, reservedIds });
        if (snapshot.status === 'observed') externalView = { origin, config, input, snapshot };
        return snapshot;
      } catch (error) { return externalFailure(error, 'external-read'); }
      finally { busy = false; }
    },
    async planExternalSelection(keys) {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      const saved = externalView;
      if (!saved) return { status: 'blocked', reason: 'FC27_STREAMLINED_EXTERNAL_SELECTION_CHANGED' };
      busy = true; stopRequested = false; preview = null; externalView = null;
      const run = ++planningRun;
      try {
        unchanged(saved.origin);
        const input = await withRosterRefresh(saved.origin, () => readInputs(saved.config)); input.assertCurrent();
        const previewOnly = sameChild(saved.origin, detached);
        if (!previewOnly) await purchaseJournal.assertAvailable(saved.origin.context, saved.origin.challenge);
        const reservedIds = [...await purchaseJournal.reservedIds(saved.origin.context),
          ...(previewOnly ? detached.reserved : [])];
        const check = () => {
          unchanged(saved.origin); input.assertCurrent();
          if (stopRequested || run !== planningRun) fail('CANCELLED');
        };
        check();
        const snapshot = readStreamlinedExternalRows({ ...input, reservedIds });
        const before = new Map(saved.snapshot.rows.map(row => [row.item.key, row]));
        const after = new Map(snapshot.rows?.map(row => [row.item.key, row]) ?? []);
        if (!same(input.context, saved.origin.context) || !same(snapshot.policy, saved.snapshot.policy) || !same(snapshot.challenge, saved.snapshot.challenge)
            || !Array.isArray(keys) || keys.some(key => !before.has(key) || !same(before.get(key), after.get(key)))) fail('EXTERNAL_SELECTION_CHANGED');
        const result = planStreamlinedExternalSelection(snapshot, keys);
        if (!['ready', 'partial'].includes(result.status)) return result;
        const plan = createStreamlinedPlan({ context: input.context, challenge: input.challenge, policy: input.policy,
          result, objective: 'inventory-first' });
        let execution = null, executionReason = 'FC27_STREAMLINED_WRITE_CONTRACT_UNVERIFIED', executionRecovery = null;
        if (previewOnly) executionReason = 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY';
        else if (typeof createExecution === 'function') {
          try { execution = await createExecution(saved.origin.context, plan); check(); execution.prepare(plan); executionReason = null; }
          catch (error) { execution = null; executionReason = safeReason(error); executionRecovery = error?.recovery ?? null; }
          check();
        }
        const blocked = execution ? await foreignContributionHistory(execution, saved.origin) : null;
        check();
        if (blocked?.historyAction?.canArchive) history = { origin: saved.origin, execution, kind: 'contribution' };
        preview = blocked ? null : { origin: saved.origin, input, items: result.items, plan, execution, externalSelection: true };
        log({ phase: 'external-selection', status: blocked?.status ?? result.status, reason: blocked?.reason,
          localReason: blocked?.historyAction?.reason, count: result.items.length,
          currentScore: result.score, targetScore: input.challenge.targetScore });
        return { ...result, plan, policy: input.policy, inventoryStats: input.inventoryStats,
          ...blocked, executionReason: blocked?.reason ?? executionReason, executionRecovery: blocked?.recovery ?? executionRecovery,
          liveExecutionEnabled: !!execution && !blocked };
      } catch (error) { return externalFailure(error, 'external-selection'); }
      finally { busy = false; }
    },
    async plan(value, { onProgress = () => {}, additionalBudget } = {}) {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      busy = true; stopRequested = false; preview = null; routePreview = null;
      history = null; externalView = null;
      const run = ++planningRun;
      const progress = row => { try { onProgress(row); } catch { /* display only */ } };
      try {
        const config = normalizeStreamlinedSettings(value), origin = capture();
        // An unresolved or unreadable transaction cannot grant a new
        // execution. Let the user calculate a separate quote-only preview.
        const previewOnly = sameChild(origin, detached);
        const saved = previewOnly ? null : await purchaseJournal.read(origin.context);
        unchanged(origin);
        const sameTarget = saved && saved.challenge.setId === origin.challenge.setId && saved.challenge.id === origin.challenge.id
          && saved.challenge.targetScore === origin.challenge.targetScore;
        const retired = sameTarget ? await purchaseJournal.retirementReason(saved) : null;
        const cancelledPurchase = cancelledStreamlinedPurchase(retired);
        const priorBudget = sameTarget && !cancelledPurchase && carriesStreamlinedPurchaseBudget(saved) ? saved.budget - saved.spent : null;
        const priorPurchaseSpent = priorBudget === null ? undefined : streamlinedTotalPurchaseSpent(saved);
        const budgetOffer = sameTarget && config.mode !== 'inventory' && origin.challenge.remainingScore > 0
          ? streamlinedBudgetAdditionOffer(saved, retired) : null;
        let budgetAddition;
        if (additionalBudget !== undefined) {
          if (!budgetOffer) fail('BUDGET_ADDITION_UNAVAILABLE');
          if (!integer(additionalBudget, 1) || !integer(budgetOffer.remaining + budgetOffer.spent + additionalBudget)) fail('BUDGET_ADDITION_INVALID');
          budgetAddition = { amount: additionalBudget, priorRevision: saved.revision, priorRemaining: budgetOffer.remaining };
        }
        const replanBudget = priorBudget === null ? null : priorBudget + (budgetAddition?.amount ?? 0);
        const belowMinimumBuyPrice = replanBudget !== null && replanBudget < STREAMLINED_MIN_BUY_PRICE;
        unchanged(origin);
        if (stopRequested || run !== planningRun) fail('CANCELLED');
        if (sameTarget && streamlinedPurchaseNeedsRecovery(saved) && !retired) {
          // Solve must not replace an acquired run with a new fingerprint.
          // Reuse the full read-only recovery path; execution still needs a click.
          const recovered = await recoverCurrent();
          if (stopRequested || run !== planningRun) { preview = null; fail('CANCELLED'); }
          return { ...recovered.preview, ...recovered, recoveryAttempted: true, resumedPurchase: !!recovered.preview };
        }
        if (replanBudget !== null && origin.challenge.submittedScore < saved.submittedScore) fail('PROGRESS_CHANGED');
        const checkRun = () => { unchanged(origin); if (stopRequested || run !== planningRun) fail('CANCELLED'); };
        if (retired === 'user-isolated') {
          progress({ phase: 'replan-progress' });
          if (typeof readProgressForReplan !== 'function') fail('PROGRESS_READ_UNVERIFIED');
          const fresh = await readProgressForReplan(origin.challenge, () => stopRequested || run !== planningRun);
          checkRun();
          if (!fresh?.fresh || !same(fresh.challenge, origin.challenge)) fail('REPLAN_PROGRESS_CHANGED');
          if (config.mode !== 'market' && config.sources.includes('storage')) {
            progress({ phase: 'replan-storage' });
            if (!reloadInventory) fail('INVENTORY_RELOAD_FAILED');
            await reloadInventory(checkRun);
            checkRun();
          }
        }
        const transferSelected = config.mode !== 'market' && config.sources.includes('transfer');
        const readInventory = async () => {
          let freshClub;
          if ((retired === 'user-replanned' || cancelledPurchase) && config.sources.includes('club') && config.mode !== 'market') {
            progress({ phase: 'replan-club', completed: 0, total: 0 });
            freshClub = await readClubForReplan(checkRun, (completed, total) => progress({ phase: 'replan-club', completed, total }));
            checkRun();
          }
          if (transferSelected && refreshTransfer) {
            progress({ phase: 'transfer-inventory' });
            await refreshTransfer(checkRun);
            checkRun();
          }
          return withRosterRefresh(origin, () => readInputs(config, freshClub));
        };
        let rawInput;
        try { rawInput = await readInventory(); }
        catch (error) {
          const conflict = error?.inventoryConflict;
          if (error?.message !== 'FC27_STREAMLINED_IDENTITY_CONFLICT' || !conflict || !reloadInventory
              || ![conflict.source, conflict.phase].every(pile => ['club', 'storage'].includes(pile))) throw error;
          const target = { setId: origin.challenge.setId, challengeId: origin.challenge.id };
          log({ event: 'inventory-reload', status: 'started', ...target, ...conflict });
          progress({ phase: 'inventory-reload' });
          checkRun();
          await reloadInventory(checkRun);
          checkRun();
          rawInput = await readInventory();
          log({ event: 'inventory-reload', status: 'verified', ...target });
        }
        rawInput.assertCurrent();
        if (!previewOnly) await purchaseJournal.assertAvailable(origin.context, origin.challenge);
        const reserved = new Set(previewOnly ? detached.reserved : await purchaseJournal.reservedIds(origin.context));
        if (previewOnly) {
          try { for (const id of await purchaseJournal.reservedIds(origin.context)) reserved.add(id); }
          catch { /* Damaged history can only produce a non-executable estimate. */ }
          checkRun();
        }
        // Exclude exact copies already consumed or verified missing. A
        // different copy of the same version can still qualify.
        if (replanBudget !== null) {
          for (const id of saved.consumedIds) reserved.add(id);
          for (const entry of saved.entries) if (entry.state === 'missing') reserved.add(entry.itemId);
        }
        const input = { ...rawInput, inventory: rawInput.inventory.filter(item => !reserved.has(item.id)) };
        unchanged(origin); input.assertCurrent();
        if (input.inventory.length !== rawInput.inventory.length) log({ event: 'inventory-exclusion', phase: 'history-reserved',
          count: rawInput.inventory.length - input.inventory.length });
        const check = () => { unchanged(origin); input.assertCurrent(); if (stopRequested || run !== planningRun) fail('CANCELLED'); };
        // Wait locally: shared quote requests remain owned by the price service.
        // A stopped/closed preview must not wait for hundreds of queued reads.
        const waitRead = async (read, initial, progressStartedAt = null) => {
          const started = now(); let last = initial, active = true;
          const report = row => { if (active) { last = row; progress({ ...row, elapsedMs: now() - (progressStartedAt ?? started) }); } };
          report(initial);
          let timer, outcome = 'completed', reason = null;
          try {
            return await Promise.race([
              Promise.resolve().then(() => read(report)),
              new Promise((_resolve, reject) => {
                timer = setInterval(() => {
                  try { check(); report(last); } catch (error) { reject(error); }
                }, 250);
              }),
            ]);
          } catch (error) { outcome = 'failed'; reason = safeReason(error); throw error; }
          finally {
            active = false; clearInterval(timer);
            // Completion of a read is not evidence that every quote is usable.
            // Quote phases emit one validated coverage summary below instead.
            if (initial.phase !== 'quotes') log({ event: 'planning-read', phase: 'market-candidates', source: last.source, status: outcome, reason,
              durationMs: Math.max(0, now() - started), count: last.completed, requestedCount: last.total });
          }
        };
        let filtered = filterStreamlinedItems(input.inventory, input);
        if (filtered.status !== 'observed') return filtered;
        const transferIds = new Set(transferSelected ? filtered.items.filter(item => item.pile === 'transfer').map(item => item.definitionId) : []);
        let transferClubConflicts = new Set(), conflictCount = 0;
        if (transferIds.size) {
          const report = (completed, total) => progress({ phase: 'transfer-club-check', completed, total });
          report(0, transferIds.size);
          try {
            check();
            const held = await readTransferClubConflicts?.([...transferIds], check, report);
            check();
            if (!Array.isArray(held) || held.length > transferIds.size || held.some(id => !transferIds.has(id))
                || new Set(held).size !== held.length) fail('TRANSFER_CLUB_READ_UNVERIFIED');
            transferClubConflicts = new Set(held);
          } catch (error) {
            check();
            log({ event: 'planning-read', phase: 'transfer-club-check', source: 'transfer', status: 'failed',
              requestedCount: transferIds.size, localReason: safeReason(error) });
            fail('TRANSFER_CLUB_READ_UNVERIFIED');
          }
          const conflicts = filtered.items.filter(item => item.pile === 'transfer' && transferClubConflicts.has(item.definitionId));
          conflictCount = conflicts.length;
          if (conflictCount) {
            const keys = new Set(conflicts.map(item => item.key));
            filtered = { ...filtered, items: filtered.items.filter(item => !keys.has(item.key)),
              excluded: { ...filtered.excluded, 'transfer-club-conflict': conflictCount },
              excludedRows: [...(filtered.excludedRows ?? []), ...conflicts.map(({ key }) => ({ key, reason: 'transfer-club-conflict' }))] };
          }
          log({ event: 'planning-read', phase: 'transfer-club-check', source: 'transfer', status: 'completed',
            requestedCount: transferIds.size, count: transferClubConflicts.size });
        }
        const quoteDeadlineAt = now() + STREAMLINED_QUOTE_BUDGET_MS;
        // Explain exclusions without retaining physical or account identities.
        const inventoryByKey = new Map(input.inventory.map(item => [item.key, item]));
        const exclusionBuckets = new Map();
        for (const row of filtered.excludedRows ?? []) {
          const item = inventoryByKey.get(row.key);
          const key = JSON.stringify([row.reason, item?.pile ?? 'unknown', item?.rating ?? null]);
          const bucket = exclusionBuckets.get(key) ?? { reason: row.reason, pile: item?.pile ?? 'unknown', rating: item?.rating ?? null, count: 0 };
          bucket.count++;
          exclusionBuckets.set(key, bucket);
        }
        const inventoryReservedCount = rawInput.inventory.length - input.inventory.length;
        const inventorySelection = { readCount: input.inventory.length, reservedCount: inventoryReservedCount, eligibleCount: filtered.items.length,
          excluded: { ...filtered.excluded }, buckets: [...exclusionBuckets.values()]
            .sort((a, b) => b.count - a.count || String(a.reason).localeCompare(String(b.reason))).slice(0, 24) };
        if (config.mode !== 'market') {
          inventorySelection.transfer = { selected: transferSelected,
            readCount: transferSelected ? input.inventoryStats?.byPile?.transfer ?? 0 : 0,
            eligibleCount: transferSelected ? filtered.items.filter(item => item.pile === 'transfer').length : 0,
            ...(conflictCount ? { clubConflicts: conflictCount } : {}) };
          log({ event: 'planning-read', phase: 'transfer-inventory', source: 'transfer', status: transferSelected ? 'completed' : 'skipped',
            count: inventorySelection.transfer.readCount, eligibleInventoryCount: inventorySelection.transfer.eligibleCount });
        }
        for (const bucket of inventorySelection.buckets) {
          log({ event: 'inventory-exclusion', phase: bucket.reason, source: bucket.pile,
            rating: bucket.rating ?? undefined, count: bucket.count,
            inventoryMaxRating: input.policy.maxRating, fsuGoldMin: input.policy.goldRange[0],
            fsuGoldMax: input.policy.goldRange[1], onlyUntradeable: input.policy.onlyUntradeable });
        }
        const inventoryFirst = config.objective === 'inventory-first';
        const marketNeeded = config.mode === 'market' || !inventoryFirst
          || filtered.items.reduce((sum, item) => sum + item.points, 0) < input.challenge.remainingScore;
        const ids = [...new Set(filtered.items.map(i => i.definitionId))];
        const references = {}; let quoteSource = 'futgg', quoteReadError = null, purchaseAttempts = 3;
        if (prices && config.mode !== 'market' && !inventoryFirst && !belowMinimumBuyPrice) {
          const inventoryQuotesStartedAt = now();
          for (let offset = 0; offset < ids.length; offset += 250) {
            check();
            try {
              const batch = ids.slice(offset, offset + 250);
              const snapshot = await waitRead(report => prices.load(batch, { purpose: 'puzzle', rows: input.priceRows, futbinBatch: true, deadlineAt: quoteDeadlineAt,
                onProgress: p => report({ phase: 'quotes', source: p.source, completed: offset + p.index, total: ids.length }),
                isCurrent: () => { check(); return true; } }), { phase: 'quotes', completed: offset, total: ids.length }, inventoryQuotesStartedAt);
              if (offset && snapshot.policy.source !== quoteSource) fail('PRICE_POLICY_CHANGED');
              quoteSource = snapshot.policy.source; purchaseAttempts = snapshot.policy.purchaseAttempts ?? 3;
              Object.assign(references, snapshot.references);
              const failure = streamlinedQuoteFailure(snapshot.references, quoteSource, batch, now(), { requireFresh: false });
              if (fatalStreamlinedQuoteFailure(failure)) throw Error(failure);
              quoteReadError ??= failure ?? (snapshot.budgetExpired ? 'FC27_STREAMLINED_QUOTE_BUDGET' : null);
              progress({ phase: 'quotes', source: quoteSource, completed: offset + batch.length, total: ids.length });
            } catch (error) { quoteReadError = /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_QUOTES_UNAVAILABLE'; break; }
          }
          const coverage = streamlinedQuoteCoverage(references, quoteSource, ids, now());
          log({ event: 'planning-read', phase: 'inventory-quotes', status: coverage.valid === ids.length ? 'success' : coverage.valid ? 'partial' : 'failed',
            source: quoteSource, reason: quoteReadError, durationMs: Math.max(0, now() - inventoryQuotesStartedAt),
            count: coverage.valid, unknownCount: coverage.failed + coverage.missing, requestedCount: ids.length });
        }
        check();
        if (fatalStreamlinedQuoteFailure(quoteReadError)) throw Error(quoteReadError);
        let market = [], marketError = null, marketCoverage = null;
        const marketRequested = marketNeeded && config.mode !== 'inventory';
        const canLookUpMarket = marketRequested && !belowMinimumBuyPrice && typeof readMarketCandidates === 'function';
        if (canLookUpMarket) {
          try {
            check(); const data = await waitRead(report => readMarketCandidates({ input, ids, quoteSource, references, check,
              quoteDeadlineAt, allowPartialQuotes: true,
              onProgress: report }), { phase: 'catalog', completed: 0, total: 0 });
            market = Array.isArray(data) ? data : data.market;
            marketCoverage = data.quoteCoverage ?? null;
            quoteReadError ??= data.quoteReadError ?? null;
            if (!Array.isArray(market)) fail('MARKET_CANDIDATES_UNVERIFIED');
            if (data.pricePolicy) {
              if (Object.keys(references).length && data.pricePolicy.source !== quoteSource) fail('PRICE_POLICY_CHANGED');
              quoteSource = data.pricePolicy.source;
              purchaseAttempts = data.pricePolicy.purchaseAttempts ?? 3;
            }
            // Reuse newer exact-version quotes already read by the market
            // provider, so a stock copy and its concept share one valuation.
            // Preserve the provider timestamp; this is not a cache renewal.
            const at = now();
            for (const id of ids) {
              const q = data.references?.[id]?.quotes?.[quoteSource];
              const old = references[id]?.quotes?.[quoteSource];
              if (q?.source === quoteSource && q.definitionId === id && !q.error
                  && Number.isSafeInteger(q.price) && q.price > 0 && q.price <= 15000000
                  && Number.isSafeInteger(q.fetchedAt) && q.fetchedAt <= at
                  && Number.isSafeInteger(q.expiresAt) && q.expiresAt > at
                  && (!old || q.fetchedAt > old.fetchedAt)) {
                references[id] = { ...references[id], quotes: { ...references[id]?.quotes, [quoteSource]: q } };
              }
            }
          } catch (error) { marketError = safeReason(error); market = []; }
        }
        check();
        // Catalog/identity failure is still a hard stop. A verified market
        // pool with no usable quotes can only yield a visibly quote-limited
        // stock preview under the new explicit acknowledgement contract.
        const marketProvider = typeof readMarketCandidates === 'function';
        const marketQuoteLimited = marketCoverage?.requested > 0 && marketCoverage.valid < marketCoverage.requested;
        if (canLookUpMarket && (!market.length && !marketQuoteLimited || marketError)) {
          const reason = 'FC27_STREAMLINED_MARKET_UNAVAILABLE';
          const unavailable = {
            status: 'blocked', reason, marketError: marketError ?? 'FC27_STREAMLINED_MARKET_EMPTY',
            marketAvailable: true, marketPending: true, plan: null, liveExecutionEnabled: false,
            policy: input.policy, inventoryStats: input.inventoryStats ?? null, inventorySelection, budgetOffer, budgetAddition,
            quoteSource, quoteReadError,
          };
          log({ status: unavailable.status, reason, localReason: unavailable.marketError,
            marketRequested: true, inventoryCount: input.inventoryStats?.count });
          return unavailable;
        }
        check();
        const isolatedVersions = !previewOnly && market.length
          ? await purchaseJournal.isolatedVersions(origin.context, origin.challenge) : new Set();
        check(); const quoteAt = now();
        market = market.filter(item => !transferClubConflicts.has(item.definitionId) && !isolatedVersions.has(item.definitionId));
        const pricedCount = market.length;
        if (replanBudget !== null) market = market.filter(item => (item.purchaseMaxBuy ?? item.price) <= replanBudget);
        const marketBudgetLimited = marketRequested && (belowMinimumBuyPrice || pricedCount > 0 && !market.length);
        const carriedSupplyMisses = marketRequested && sameTarget && !cancelledPurchase
          ? streamlinedSupplyExclusions(saved, quoteAt) : [];
        const beforeSupplyFilter = market.length;
        if (carriedSupplyMisses.length) {
          const missed = new Map(carriedSupplyMisses.map(row => [row.definitionId, row.cap]));
          market = market.filter(item => (item.purchaseMaxBuy ?? item.price) > (missed.get(item.definitionId) ?? 0));
        }
        const excludedNoSupply = beforeSupplyFilter - market.length;
        if (fatalStreamlinedQuoteFailure(quoteReadError)) throw Error(quoteReadError);
        if (!inventoryFirst && !belowMinimumBuyPrice) quoteReadError ??= streamlinedQuoteFailure(references, quoteSource, ids, quoteAt, { requireFresh: false });
        const inventoryCoverage = streamlinedQuoteCoverage(references, quoteSource, belowMinimumBuyPrice ? [] : ids, quoteAt);
        const quoteCoverage = { inventory: inventoryCoverage, market: marketCoverage,
          limited: !!quoteReadError || !inventoryFirst && !!prices && config.mode !== 'market' && inventoryCoverage.valid < inventoryCoverage.requested
            || !!marketCoverage && marketCoverage.valid < marketCoverage.requested };
        const inventory = input.inventory.filter(item => item.pile !== 'transfer' || !transferClubConflicts.has(item.definitionId)).map(item => {
          const q = references[item.definitionId]?.quotes?.[quoteSource];
          const valid = validStreamlinedQuote(q, quoteSource, item.definitionId, quoteAt);
          return { ...item, price: valid ? q.price : null, quote: valid ? q : null };
        }).filter(item => inventoryFirst || !quoteCoverage.limited || item.quote !== null);
        const eligibleKeys = new Set(filtered.items.map(item => item.key)), buckets = new Map();
        for (const item of [...inventory.filter(item => eligibleKeys.has(item.key)), ...market]) {
          const key = JSON.stringify([item.source, item.pile, item.rating, item.points]);
          let bucket = buckets.get(key);
          if (!bucket) {
            bucket = { event: 'candidate-bucket', source: item.source, phase: item.pile ?? 'market',
              rating: item.rating, unitScore: item.points, count: 0, quotedCount: 0,
              cheapestPrice: null, bestPrice: null };
            buckets.set(key, bucket);
          }
          bucket.count++;
          if (item.price != null) {
            bucket.quotedCount++;
            bucket.cheapestPrice = Math.min(bucket.cheapestPrice ?? Infinity, item.price);
            bucket.bestPrice = Math.max(bucket.bestPrice ?? 0, item.price);
          }
        }
        // Aggregate values only: never raw inventory, account IDs or item IDs.
        for (const source of ['inventory', 'market']) for (const bucket of [...buckets.values()]
          .filter(row => row.source === source).sort((a, b) => b.count - a.count || b.unitScore - a.unitScore).slice(0, 16)) log(bucket);
        const options = { onProgress: p => { check(); progress(p); },
          stopped: () => { unchanged(origin); input.assertCurrent(); return stopRequested; }, schedule };
        let result, routes = [];
        if (market.length) {
          const output = await runStreamlinedRoutes({ ...input, inventory, market, mode: config.mode,
            objective: config.objective, quoteSource, quoteAt }, { ...options, now, budget: replanBudget,
            allowBudgetPartial: replanBudget !== null });
          routes = replanBudget === null ? output.routes : output.routes.filter(route => route.purchaseCost <= replanBudget);
          if (routes.length && output.status !== 'cancelled') {
            const selected = config.objective === 'fewest-cards' ? routes.reduce((a,b) => a.count <= b.count ? a : b) : routes[0];
            result = { ...output, ...expandStreamlinedRoute(selected, input.challenge), route: selected, routes, selectedRoute: selected.id };
          } else if (replanBudget !== null && output.status !== 'cancelled' && config.mode !== 'market') {
            result = await runStreamlinedPlan({ ...input, inventory, market: [], mode: 'inventory', objective: config.objective,
              quoteSource, quoteAt, now }, options);
          } else result = output;
        } else {
          result = await runStreamlinedPlan({ ...input, inventory, market, mode: config.mode, objective: config.objective,
            quoteSource, quoteAt, now }, options);
          routes = result.routes ?? [];
        }
        check();
        if (!result.items?.length && marketBudgetLimited && (!marketQuoteLimited || belowMinimumBuyPrice)) {
          result = { ...result, status: 'unavailable', reason: 'FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT' };
        } else if (!result.items?.length && excludedNoSupply && !market.length && !quoteCoverage.limited) {
          result = { ...result, status: 'unavailable', reason: 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY' };
        }
        if (!result.items?.length && quoteCoverage.limited && result.reason !== 'FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT') {
          return { ...result, status: 'blocked', reason: 'FC27_STREAMLINED_QUOTES_UNAVAILABLE', quoteSource, quoteReadError, inventorySelection,
            quoteCoverage, budgetOffer, budgetAddition, excludedNoSupply, plan: null, liveExecutionEnabled: false };
        }
        const purchaseScope = market.length && config.mode !== 'inventory'
          ? createStreamlinedPurchaseScope({ ...input, market, quoteSource, quoteAt }) : null;
        const plan = ['ready', 'partial'].includes(result.status)
          ? createStreamlinedPlan({ context: input.context, challenge: input.challenge, policy: input.policy, result, objective: config.objective,
            execution: { purchaseAttempts, partialWaitMs: config.partialWaitMs,
              ...(replanBudget !== null || retired === 'user-replanned' || cancelledPurchase ? { replannedAfter: saved.operationId } : {}),
              ...(replanBudget !== null ? { replanBudget, priorPurchaseSpent } : {}),
              ...(budgetAddition ? { budgetAddition } : {}),
              ...(carriedSupplyMisses.length ? { carriedSupplyMisses } : {}),
              ...(result.route?.budgetPartial ? { budgetPartial: true } : {}),
              ...(purchaseScope ? { purchaseScope } : {}),
              ...(quoteCoverage.limited ? { quoteLimited: true } : {}) } }) : null;
        let execution = null, executionReason = plan ? 'FC27_STREAMLINED_WRITE_CONTRACT_UNVERIFIED' : null;
        let executionRecovery = null, executionError = null;
        if (plan && previewOnly) executionReason = 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY';
        else if (plan && typeof createExecution === 'function') {
          try {
            execution = await createExecution(origin.context, plan); check();
            execution.prepare(plan); executionReason = null;
          } catch (error) { execution = null; executionError = error; executionReason = safeReason(error); executionRecovery = error?.recovery ?? null; }
          check();
        }
        if (plan) preview = { origin, input, items: result.items, plan, execution };
        if (plan && routes.length) routePreview = { origin, input, config, routes, result, quoteSource, marketError, budgetOffer, budgetAddition, excludedNoSupply, previewOnly,
          inventorySelection, remainingBudget: replanBudget ?? undefined, belowMinimumBuyPrice, marketBudgetLimited,
          quoteCoverage, quoteReadError, execution: plan.execution };
        const inventoryStats = input.inventoryStats ?? {};
        const excluded = result.excluded ?? {};
        const filteredInventoryCount = Object.values(filtered.excluded ?? {})
          .reduce((sum, count) => sum + (Number.isSafeInteger(count) ? count : 0), 0);
        log({ status: result.status, evaluations: result.nodes, currentScore: result.score, safeCandidates: result.candidateCount,
          initialScore: input.challenge.submittedScore, targetScore: input.challenge.targetScore, plannedScore: result.score,
          durationMs: result.wallElapsedMs, processingMs: result.processingMs, schedulingMs: result.schedulingMs,
          count: result.batches?.length, estimatedCost: result.purchaseCost, unknownCount: result.unknownValueCount,
          objective: config.objective, priceSource: quoteSource, materialValue: result.materialValue,
          totalValue: result.materialValue == null ? null : result.purchaseCost + result.materialValue,
          onlyUntradeable: input.policy.onlyUntradeable,
          searchComplete: result.searchComplete,
          inventoryCount: inventoryStats.count, inventoryClubCount: inventoryStats.byPile?.club,
          inventoryStorageCount: inventoryStats.byPile?.storage,
          inventoryRawClubCount: inventoryStats.rawByPile?.club,
          inventoryRawStorageCount: inventoryStats.rawByPile?.storage,
          inventorySkippedNonPlayerCount: Object.values(inventoryStats.skippedNonPlayerByPile ?? {}).reduce((sum, count) => sum + count, 0),
          inventoryTradeableCount: inventoryStats.tradeability?.tradeable,
          inventoryUntradeableCount: inventoryStats.tradeability?.untradeable,
          inventoryTradeabilityUnknown: inventoryStats.tradeability?.unknown,
          eligibleInventoryCount: filtered.items.length,
          filteredInventoryCount,
          inventoryReservedCount, inventoryExclusions: inventorySelection.excluded,
          acceptedInventoryCount: result.items?.filter(item => item.source === 'inventory').length,
          routeInventoryCount: result.items?.filter(item => item.source === 'inventory').length,
          routeMarketCount: result.items?.filter(item => item.source === 'market').length,
          routeMaterialValue: result.materialValue,
          excludedTradeCount: excluded.trade,
          excludedPileCount: excluded.pile,
          excludedEligibilityCount: Object.entries(filtered.excluded)
            .filter(([key]) => key.startsWith('eligibility-'))
            .reduce((sum, [, count]) => sum + count, 0),
          excludedGoldRangeCount: filtered.excluded?.['fsu-gold-range'],
          fsuGoldMax: input.policy.goldRange?.[1],
          remainingBudget: replanBudget ?? undefined, excludedUnavailable: excludedNoSupply, reason: result.reason });
        logRoute(result.route);
        for (const route of routes.filter(row => row.id !== result.route?.id).slice(0, 12)) logRoute(route, 'alternative');
        if (executionReason) log({ event: 'execution-preflight', status: 'blocked', reason: executionReason,
          ...executionEvidence(executionError), setId: executionRecovery?.setId, challengeId: executionRecovery?.challengeId,
          phase: executionRecovery?.phase });
        if (executionRecovery?.kind === 'puzzle-purchase') {
          for (const [phase, count] of Object.entries(executionRecovery.states ?? {})) {
            if (['waiting', 'buy-pending', 'bought', 'move-pending', 'move-rejected', 'club'].includes(phase)
                && Number.isSafeInteger(count) && count > 0 && count <= 32) {
              log({ event: 'purchase-recovery-state', phase, count,
                setId: executionRecovery.setId, challengeId: executionRecovery.challengeId });
            }
          }
        }
        return { ...result, plan, quoteSource, quoteReadError, quoteCoverage, marketError, marketAvailable: marketProvider,
          remainingBudget: replanBudget ?? undefined, belowMinimumBuyPrice, marketBudgetLimited, budgetOffer, budgetAddition, excludedNoSupply,
          marketPending: marketRequested && !marketBudgetLimited && !excludedNoSupply && !market.length && !marketQuoteLimited, policy: input.policy,
          inventoryStats: input.inventoryStats ?? null,
          inventorySelection,
          liveExecutionEnabled: !!execution, executionReason, executionRecovery };
      } catch (error) {
        const reason = /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_PLAN_UNAVAILABLE';
        const protectionFailure = reason === 'FC27_STREAMLINED_PROTECTION_UNVERIFIED'
          ? normalizeStreamlinedProtectionFailure(error.evidence) : null;
        log({ status: 'blocked', reason, ...protectionFailure, ...error?.inventoryConflict });
        return { status: stopRequested ? 'cancelled' : 'blocked', reason, liveExecutionEnabled: false,
          ...(protectionFailure ? { protectionFailure } : {}) };
      } finally { busy = false; }
    },
    async selectRoute(routeId) {
      if (busy || !routePreview) return { status: 'blocked', reason: 'FC27_STREAMLINED_PLAN_CHANGED' };
      busy = true;
      try {
        const saved = routePreview; unchanged(saved.origin); saved.input.assertCurrent();
        const route = saved.routes.find(row => row.id === routeId); if (!route) fail('ROUTE_INVALID');
        const result = { ...expandStreamlinedRoute(route, saved.input.challenge), route };
        const plan = createStreamlinedPlan({ context: saved.input.context, challenge: saved.input.challenge,
          policy: saved.input.policy, result, objective: saved.config.objective,
          execution: saved.execution });
        let execution = null, executionReason = 'FC27_STREAMLINED_PURCHASE_PENDING', executionError = null;
        if (saved.previewOnly) executionReason = 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY';
        else if (typeof createExecution === 'function') {
          try { execution = await createExecution(saved.origin.context, plan); unchanged(saved.origin); execution.prepare(plan); executionReason = null; }
          catch (error) { execution = null; executionError = error; executionReason = safeReason(error); }
        }
        unchanged(saved.origin); preview = { origin: saved.origin, input: saved.input, items: result.items, plan, execution };
        logRoute(route);
        if (executionReason) log({ event: 'execution-preflight', status: 'blocked', reason: executionReason,
          ...executionEvidence(executionError) });
        return { ...saved.result, ...result, plan, routes: saved.routes, selectedRoute: routeId, quoteSource: saved.quoteSource,
          quoteCoverage: saved.quoteCoverage, quoteReadError: saved.quoteReadError,
          marketAvailable: true, marketPending: false, marketError: saved.marketError, executionReason, liveExecutionEnabled: !!execution,
          remainingBudget: saved.remainingBudget, belowMinimumBuyPrice: saved.belowMinimumBuyPrice, marketBudgetLimited: saved.marketBudgetLimited,
          budgetOffer: saved.budgetOffer, budgetAddition: saved.budgetAddition, excludedNoSupply: saved.excludedNoSupply,
          policy: saved.input.policy, inventoryStats: saved.input.inventoryStats ?? null, inventorySelection: saved.inventorySelection };
      } catch (error) { preview = null; return { status: 'blocked', reason: safeReason(error) }; }
      finally { busy = false; }
    },
    async contribute({ fingerprint, batchIndices, budget, allowPartial = false, acknowledgeQuoteCoverage = false,
      acknowledgeBudgetAddition = false } = {}, callbacks = {}) {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      if (!preview?.execution || preview.plan.fingerprint !== fingerprint) return { status: 'blocked', reason: 'FC27_STREAMLINED_PLAN_CHANGED' };
      // This explicit selection includes Club prerequisites. Approve the whole
      // frozen sequence; the transaction itself skips independently confirmed
      // batches on continuation, so no predecessor can be deselected.
      if (preview.externalSelection && (!Array.isArray(batchIndices)
          || batchIndices.length !== preview.plan.batches.length
          || batchIndices.some((index, i) => index !== i))) {
        return { status: 'blocked', reason: 'FC27_STREAMLINED_EXTERNAL_BATCH_ORDER' };
      }
      if (preview.plan.execution?.quoteLimited === true && acknowledgeQuoteCoverage !== true) {
        return { status: 'blocked', reason: 'FC27_STREAMLINED_QUOTE_CONFIRMATION_REQUIRED' };
      }
      busy = true; stopRequested = false;
      const selected = preview;
      try {
        unchanged(selected.origin); activeExecution = selected.execution;
        let result = selected.plan.route?.groups?.some(group => group.source === 'market') && typeof activeExecution.purchase === 'function'
          ? await activeExecution.purchase(selected.plan, { approved: true, fingerprint, allowPartial, acknowledgeBudgetAddition,
            ...(budget !== undefined ? { budget } : {}) }, callbacks)
          : await activeExecution.transaction.execute(selected.plan,
            { approved: true, fingerprint, batchIndices, allowPartial }, callbacks);
        if (result.reason === 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED') {
          preview = null; routePreview = null;
        }
        if (result.reason === 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED') {
          // A journal may have appeared in another tab after preview. Offer the
          // same explicit cleanup action here; do not retry or archive for the user.
          const blocked = await foreignContributionHistory(activeExecution, selected.origin);
          if (blocked) {
            result = { ...result, ...blocked };
            if (!stopRequested && blocked.historyAction?.canArchive) {
              history = { origin: selected.origin, execution: activeExecution, kind: 'contribution' };
            }
          }
          preview = null; routePreview = null;
        }
        const oldTarget = result.record?.challenge;
        if (result.reason === 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED' && oldTarget
            && (oldTarget.id !== selected.plan.challenge.id || oldTarget.setId !== selected.plan.challenge.setId)
            && typeof activeExecution.recoverPurchase === 'function') {
          // A foreign journal is not this plan's progress/budget. Inspect its
          // local history branch directly; do not display old spend as new.
          unchanged(selected.origin);
          const blocked = await activeExecution.recoverPurchase(selected.plan.challenge);
          unchanged(selected.origin);
          if (blocked.reason === 'FC27_STREAMLINED_OTHER_TARGET_PURCHASE_RECOVERY_REQUIRED') {
            result = blocked;
            if (blocked.historyAction?.canArchive === true) history = { origin: selected.origin, execution: activeExecution };
            preview = null; routePreview = null;
          }
        }
        if (preview === selected) {
          // Keep the same frozen plan for remaining batches, but acknowledge
          // progress changed by our own verified transaction for the next click.
          const current = capture();
          if (same(current.context, selected.origin.context) && current.challenge.id === selected.plan.challenge.id
              && current.challenge.setId === selected.plan.challenge.setId) selected.origin = current;
          else preview = null;
        }
        const approvedBudget = result.record?.budget, spent = result.record?.spent;
        log({ event: 'contribution', status: result.status, reason: result.reason, localReason: result.historyAction?.reason, mismatch: result.mismatch,
          currentScore: result.confirmation?.submittedScore ?? result.record?.submittedScore,
          targetScore: result.record?.challenge?.targetScore ?? result.record?.plan?.challenge.targetScore, ...streamlinedPurchaseAudit(result.record),
          approvedBudget, spent, remainingBudget: Number.isSafeInteger(approvedBudget) && Number.isSafeInteger(spent)
            ? approvedBudget - spent : undefined });
        return result;
      } catch (error) { return { status: 'blocked', reason: safeReason(error) }; }
      finally { activeExecution = null; busy = false; }
    },
    async recover() {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      busy = true; stopRequested = false;
      try {
        if (detached && sameChild(capture(), detached)) detached = null;
        return await recoverCurrent();
      } finally { busy = false; }
    },
    async inspectCancellation() {
      if (busy) return { canCancel: false, reason: 'FC27_STREAMLINED_BUSY' };
      busy = true; stopRequested = false; cancellation = null;
      try {
        if (!createCancellation) return null;
        const origin = structuredClone(capture());
        let result;
        try {
          activeExecution = await createCancellation(origin.context);
          unchangedCancellation(origin); if (stopRequested) fail('CANCELLED');
          result = await activeExecution.inspectCancellation(origin.challenge, failedLookup);
        } catch (error) { result = { canCancel: false, reason: safeReason(error) }; }
        const challenge = unchangedCancellation(origin); if (stopRequested) fail('CANCELLED');
        if (result?.canCancel) {
          cancellation = { origin, execution: activeExecution, reserved: result.reserved, external: result.external, isolation: result.isolation };
          return { ...result, challenge };
        }
        const previewOnly = !!result || sameChild(origin, detached);
        cancellation = { origin, previewOnly, reason: result?.reason,
          reserved: result?.reserved ?? (sameChild(origin, detached) ? detached.reserved : []) };
        return { canCancel: true, challenge, ...(previewOnly ? { previewOnly, reason: result?.reason } : { draftOnly: true }) };
      } catch (error) { return { canCancel: false, reason: safeReason(error) }; }
      finally { activeExecution = null; busy = false; }
    },
    async cancelPlan() {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      if (!cancellation) return { status: 'blocked', reason: 'FC27_STREAMLINED_CANCEL_PLAN_CHANGED' };
      busy = true; stopRequested = false;
      try {
        const saved = cancellation;
        cancellation = null;
        let challenge = unchangedCancellation(saved.origin);
        activeExecution = saved.execution;
        if (activeExecution) {
          try {
            const outcome = await activeExecution.cancelPlan(challenge, () => { challenge = unchangedCancellation(saved.origin); });
            saved.isolated = outcome?.isolated === true;
            if (saved.isolation) {
              if (outcome?.reason !== 'FC27_STREAMLINED_PURCHASE_ISOLATED') fail('CANCEL_PLAN_CHANGED');
              failedLookup = null;
            }
          } catch (error) {
            // A full archive, unavailable lock or storage failure must not
            // trap the user. Never retire a newer snapshot or change targets.
            const reason = safeReason(error);
            challenge = unchangedCancellation(saved.origin);
            if (saved.isolation || stopRequested || ['FC27_STREAMLINED_CANCEL_PLAN_CHANGED', 'FC27_STREAMLINED_CANCELLED',
              'FC27_STREAMLINED_CONTEXT_CHANGED'].includes(reason)) throw error;
            saved.previewOnly = true;
            saved.reason = reason;
          }
        }
        const result = saved.isolation ? { status: 'cancelled', previewOnly: false, reason: 'FC27_STREAMLINED_PURCHASE_ISOLATED' }
          : saved.isolated ? { status: 'cancelled', isolated: true, previewOnly: false, reason: 'FC27_STREAMLINED_EXTERNAL_ISOLATED' }
          : { status: 'cancelled', previewOnly: !!saved.previewOnly, reason: saved.previewOnly
          ? 'FC27_STREAMLINED_CANCELLED_FOR_PREVIEW' : 'FC27_STREAMLINED_PLAN_CANCELLED' };
        if (result.previewOnly) detached = { ...saved.origin, reserved: saved.reserved ?? [] };
        else if (sameChild(saved.origin, detached)) detached = null;
        preview = null; routePreview = null; history = null; externalView = null;
        log({ event: 'purchase-recovery-state', phase: 'plan-cancelled', status: result.status, reason: result.reason,
          definitionId: saved.isolation?.definitionId,
          localReason: saved.reason, setId: challenge.setId, challengeId: challenge.id, currentScore: challenge.submittedScore,
          targetScore: challenge.targetScore });
        return { ...result, challenge, ...(saved.external ? { external: saved.external, localReason: saved.reason } : {}) };
      } catch (error) { cancellation = null; return { status: 'blocked', reason: safeReason(error) }; }
      finally { activeExecution = null; busy = false; }
    },
    async archiveHistory() {
      if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
      if (!history) return { status: 'blocked', reason: 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED' };
      busy = true;
      try {
        const saved = history; unchanged(saved.origin);
        const result = saved.kind === 'contribution'
          ? await saved.execution.archiveContributionHistory(saved.origin.challenge)
          : await saved.execution.archivePurchaseHistory(saved.origin.challenge);
        unchanged(saved.origin); preview = null; routePreview = null; history = null;
        log({ event: 'purchase-recovery-state', phase: 'history-archived', status: result.status, reason: result.reason });
        return result;
      } catch (error) { return { status: 'blocked', reason: safeReason(error) }; }
      finally { busy = false; }
    },
  });
}
