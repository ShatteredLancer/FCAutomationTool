import { integer, same, fail, STREAMLINED_MIN_BUY_PRICE } from './contract.js';
import { nextStreamlinedWave, trimStreamlinedContribution } from './waves.js';
import { isolatedStreamlinedQuotes } from './routes.js';
import { cancelledStreamlinedPurchase, carriesStreamlinedPurchaseBudget, streamlinedBudgetAdditionOffer, streamlinedPurchaseNeedsRecovery,
  streamlinedTotalPurchaseSpent, STREAMLINED_SUPPLY_RECHECK_MS } from './purchase-journal.js';
import { approvedStreamlinedPurchaseRoute, initialStreamlinedPurchaseDemand, streamlinedDemandRoute, replanStreamlinedPurchaseDemand } from './purchase-scope.js';

// One explicitly approved target. Injected adapters own native read/buy/move/
// contribution contracts. Durable intent precedes every irreversible request.
export function createStreamlinedProcurement({ journal, lock, adapter, operationId, now = () => Date.now() }) {
  let busy = false, stopped = false;
  const stoppedError = () => { const error = new Error('FC27_STREAMLINED_STOPPED'); error.stopped = true; return error; };
  const reason = error => /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_PURCHASE_UNCONFIRMED';
  const execute = async (plan, approval, { onProgress = () => {}, reconcileOnly = false } = {}) => {
    if (busy) return { status: 'blocked', reason: 'FC27_STREAMLINED_BUSY' };
    busy = true; stopped = false; let release, record;
    const report = (phase, extra = {}) => { try { onProgress({ phase, spent: record?.spent ?? 0, budget: record?.budget,
      submittedScore: record?.submittedScore ?? 0, targetScore: record?.challenge.targetScore,
      purchased: record?.entries.filter(e => e.source === 'market' && ['bought', 'move-pending', 'club', 'consumed'].includes(e.state)).length ?? 0,
      purchasedWaitingMove: record?.entries.filter(e => e.source === 'market' && ['bought', 'move-pending'].includes(e.state)).length ?? 0,
      ownedUnconsumed: (record?.entries.filter(e => e.source === 'inventory' && e.state === 'ready').length ?? 0)
        + (record?.entries.filter(e => e.source === 'market' && e.state === 'club').length ?? 0),
      purchaseTarget: record && streamlinedDemandRoute(record).groups.filter(g => g.source === 'market').reduce((n, g) => n + g.quantity, 0),
      remainingQuantity: record && streamlinedDemandRoute(record).groups.reduce((n, g, i) => n + Math.max(0, g.quantity - (record.fulfilled[i] ?? 0)
        - record.entries.filter(e => e.groupIndex === i && ['ready', 'bought', 'move-pending', 'club'].includes(e.state)).length), 0),
      batchNumber: (record?.confirmedBatches ?? 0) + (phase === 'confirmed' ? 0 : 1),
      contributed: record?.consumedIds.length ?? 0,
      missingStock: record?.entries.filter(entry => entry.state === 'missing').length ?? 0,
      excludedUnavailable: record?.supplyMisses?.length ?? 0,
      remainingScore: Math.max(0, (record?.challenge.targetScore ?? 0) - (record?.submittedScore ?? 0)), ...extra }); } catch { /* UI only. */ } };
    const save = async () => { record = await journal.write(record); };
    const budgetPartialDone = () => !record.completed && record.plan?.execution?.budgetPartial
      && record.route.groups.every((group, index) => record.fulfilled[index] >= (record.demand?.[index] ?? group.quantity));
    const partialDoneResult = () => ({ status: 'partial', reason: 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE', record });
    const unsettledContribution = result => ({ status: 'recovery-required',
      reason: /^FC27_[A-Z0-9_]+$/.test(result?.reason) ? result.reason : 'FC27_STREAMLINED_PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED',
      record, ...(result?.confirmation ? { confirmation: result.confirmation } : {}) });
    try {
      const addition = plan.execution?.budgetAddition;
      if (!reconcileOnly && addition && approval?.acknowledgeBudgetAddition !== true) fail('BUDGET_ADDITION_CONFIRMATION_REQUIRED');
      if (!reconcileOnly && (approval?.approved !== true || approval.fingerprint !== (plan.fingerprint ?? JSON.stringify(plan)) || !integer(approval.budget)
          || !integer(approval.attempts, 1) || !integer(approval.expiresAt)
          || plan.execution?.budgetPartial === true && approval.allowPartial !== true
          || plan.execution?.replanBudget !== undefined && approval.budget !== plan.execution.replanBudget
          || !plan?.route?.groups?.length || !integer(plan.challenge?.selectionLimit, 1, 1000))) fail('PURCHASE_APPROVAL_REQUIRED');
      release = await lock.acquire(plan.context); if (typeof release !== 'function') fail('BUSY');
      if (!reconcileOnly) await journal.assertPlanAvailable?.(plan);
      record = await journal.read(plan.context);
      const fingerprint = plan.fingerprint ?? JSON.stringify(plan);
      if (reconcileOnly && !record) return { status: 'absent' };
      const sameTarget = record?.challenge.setId === plan.challenge.setId && record.challenge.id === plan.challenge.id
        && record.challenge.targetScore === plan.challenge.targetScore;
      if (addition && !reconcileOnly && !sameTarget) fail('PURCHASE_APPROVAL_CHANGED');
      let replace = false;
      if (record && record.fingerprint !== fingerprint) {
        if (reconcileOnly || streamlinedPurchaseNeedsRecovery(record) && !await journal.isRetired?.(record)) fail('PURCHASE_RECOVERY_REQUIRED');
        const retired = await journal.retirementReason?.(record) ?? null;
        // The same challenge can still be open in another tab. Only a
        // preview created after cancellation can start a fresh purchase.
        if (sameTarget && cancelledStreamlinedPurchase(retired) && (plan.execution?.replannedAfter !== record.operationId
            || plan.execution.replanBudget !== undefined || plan.execution.priorPurchaseSpent !== undefined)) fail('PURCHASE_APPROVAL_CHANGED');
        if (addition) {
          const offer = streamlinedBudgetAdditionOffer(record, retired);
          if (!offer || !integer(addition.amount, 1) || addition.priorRevision !== record.revision
              || addition.priorRemaining !== offer.remaining || plan.execution.priorPurchaseSpent !== offer.spent) fail('PURCHASE_APPROVAL_CHANGED');
        }
        if (sameTarget && !cancelledStreamlinedPurchase(retired) && carriesStreamlinedPurchaseBudget(record)) {
          if (plan.execution?.replannedAfter !== record.operationId
              || plan.execution.replanBudget !== record.budget - record.spent + (addition?.amount ?? 0)
              || (plan.execution.priorPurchaseSpent !== undefined || record.plan?.execution?.priorPurchaseSpent !== undefined)
                && plan.execution.priorPurchaseSpent !== streamlinedTotalPurchaseSpent(record)) fail('PURCHASE_APPROVAL_CHANGED');
          if (plan.challenge.submittedScore < record.submittedScore) fail('PROGRESS_CHANGED');
          const consumed = new Set(record.consumedIds);
          if (plan.route.groups.some(group => group.source === 'inventory'
              && group.items.slice(0, group.quantity).some(item => consumed.has(item.id)))) fail('PURCHASE_IDENTITY_CONFLICT');
        }
        // A plan with no dispatched writes is not an unresolved trade. Archive
        // it durably before replacing it under a new explicit approval.
        if (addition) {
          await adapter.assertCurrent(record);
          await adapter.assertBudgetProgress(plan.challenge);
          if (stopped) throw stoppedError();
          if (now() >= approval.expiresAt) fail('PURCHASE_APPROVAL_EXPIRED');
          // Fence the exact consumed IDs across subsequent forecasts/reloads.
          if (!retired) await journal.retire(record, null, 'user-replanned');
        } else await journal.archive(record);
        replace = true;
      }
      if (record?.completed && record.fingerprint === fingerprint) return { status: 'completed', record };
      const hasPending = record?.entries?.some(entry => ['buy-pending', 'bought', 'move-pending'].includes(entry.state))
        || !!record?.contribution;
      if (!reconcileOnly && now() >= approval.expiresAt && !hasPending) fail('PURCHASE_APPROVAL_EXPIRED');
      if (!record || record.completed || replace) {
        if (now() >= approval.expiresAt) fail('PURCHASE_APPROVAL_EXPIRED');
        const route = approvedStreamlinedPurchaseRoute(plan);
        const inventoryEntries = route.groups.flatMap((group, groupIndex) => group.source === 'inventory'
          ? group.items.slice(0, group.quantity).map((item, index) => ({
            key: `inventory:${item.id}:${index}`, source: 'inventory', groupIndex, definitionId: item.definitionId,
            itemId: item.id, pile: item.pile, executionPile: item.executionPile, price: null, cap: null,
            tradeId: null, state: 'ready' })) : []);
        record = await journal.write({ schema: plan.execution?.purchaseScope ? 2 : 1, context: plan.context, operationId: operationId(), revision: record?.revision ?? 0,
          fingerprint: approval.fingerprint, plan, challenge: plan.challenge, policy: plan.policy, route,
          ...(plan.execution?.purchaseScope ? { demand: initialStreamlinedPurchaseDemand(plan, route) } : {}),
          budget: approval.budget, spent: 0, submittedScore: plan.challenge.submittedScore,
          consumedIds: [], fulfilled: route.groups.map(() => 0), fallbackItems: [], contribution: null, completed: false,
          entries: inventoryEntries }, record?.revision ?? 0);
      }
      if (!reconcileOnly && record.budget !== approval.budget) fail('PURCHASE_APPROVAL_CHANGED');
      const check = async ({ recovery = false } = {}) => {
        if (stopped && !recovery) throw stoppedError();
        if (!recovery && now() >= approval.expiresAt) fail('PURCHASE_APPROVAL_EXPIRED');
        if (await journal.isRetired?.(record)) fail('PURCHASE_HISTORY_RETIRED');
        await journal.assertAvailable?.(record.context, record.challenge, record.entries);
        await adapter.assertCurrent(record);
      };
      await check({ recovery: true });
      if (record.contribution) {
        const result = await adapter.recoverContribution(record.contribution);
        if (result?.notDispatched) {
          record.contribution = null;
          if (result.reviewInventory === true) record.inventoryReplanRequired = true;
          await save();
        }
        else { if (!result?.confirmed) return unsettledContribution(result); await settleContribution(result); }
      }
      if (record.completed && !streamlinedPurchaseNeedsRecovery(record)) return { status: 'completed', record };
      // A pending contribution may already have consumed the receipt, so
      // settle it before requiring any unconsumed market item to be located.
      for (let index = 0; index < record.entries.length; index++) {
        if (!['buy-pending', 'bought', 'move-pending', 'club'].includes(record.entries[index].state)) continue;
        const entry = record.entries[index];
        if (entry.state === 'club' && record.consumedIds.includes(entry.itemId)) continue;
        const location = await adapter.locate(entry);
        if (!['club', 'purchased'].includes(location)) {
          // Only a completed lookup with no unique match may offer isolation.
          // Network, account and journal failures never create this evidence.
          if (!reconcileOnly || location !== 'unknown') fail('PURCHASE_RECOVERY_REQUIRED');
          return { status: 'recovery-required', reason: 'FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED', record,
            missingPurchase: { itemId: entry.itemId, definitionId: entry.definitionId, phase: entry.state } };
        }
        if (record.entries[index].state === 'buy-pending') { record.entries[index].state = 'bought'; record.spent += entry.price; }
        record.entries[index].state = location === 'club' ? 'club' : 'bought';
        await save();
      }
      if (!record.completed && !record.inventoryReplanRequired && record.entries.some(entry => entry.state === 'missing')) {
        record.inventoryReplanRequired = true; await save();
      }
      if (reconcileOnly) return { status: record.completed ? 'completed' : 'recovered', record };
      if (record.inventoryReplanRequired) return { status: 'replan-required', reason: 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED', record };
      if (budgetPartialDone()) return partialDoneResult();
      if (now() >= approval.expiresAt) return { status: 'paused', reason: 'FC27_STREAMLINED_PURCHASE_APPROVAL_EXPIRED', record };
      const isolated = isolatedStreamlinedQuotes(record.plan.execution?.purchaseScope?.groups ?? []);
      while (!stopped && record.submittedScore < record.challenge.targetScore) {
        await check();
        for (let i = 0; i < record.entries.length; i++) {
          const entry = record.entries[i];
          if (!['bought', 'move-pending'].includes(entry.state)) continue;
          await check();
          record.entries[i].state = 'move-pending'; await save();
          await check();
          const moved = await adapter.move(record.entries[i]);
          if (moved?.status === 'rejected') fail('PURCHASE_MOVE_REJECTED');
          if (await adapter.locate(record.entries[i]) !== 'club') fail('PURCHASE_RECOVERY_REQUIRED');
          record.entries[i].state = 'club'; await save();
        }
        if (record.contribution) {
          const result = await adapter.recoverContribution(record.contribution);
          if (!result?.confirmed) return unsettledContribution(result);
          await settleContribution(result);
          if (budgetPartialDone()) return partialDoneResult();
          continue;
        }
        report('checking-state');
        const state = await adapter.readState(record, { onProgress: row => report(row.phase ?? 'checking-state', row), stopped: () => stopped }); await check();
        if (state.submittedScore !== record.submittedScore) fail('PROGRESS_CHANGED');
        const blockedDefinitions = [...new Set([...(state.blockedDefinitions ?? []), ...(record.supplyMisses ?? [])])];
        const available = record.entries.filter(e => ['ready', 'club'].includes(e.state));
        const preferredDefinitions = new Set(available.filter(e => ['club', 'storage'].includes(e.pile)).map(e => e.definitionId));
        const selectedDefinitions = new Set();
        const readyEntries = available
          .slice().sort((a, b) => Number(['unassigned', 'transfer'].includes(a.pile))
            - Number(['unassigned', 'transfer'].includes(b.pile)))
          .filter(entry => {
            const external = ['unassigned', 'transfer'].includes(entry.pile);
            if (external && preferredDefinitions.has(entry.definitionId)) return false;
            if (selectedDefinitions.has(entry.definitionId)) return false;
            selectedDefinitions.add(entry.definitionId);
            return true;
          }).slice(0, record.challenge.selectionLimit);
        const materialized = await adapter.materialize(readyEntries, record);
        if (!Array.isArray(materialized)) fail('PURCHASE_MATERIAL_UNKNOWN');
        const ready = materialized.map((row, index) => row?.item ? row : ({
          groupIndex: readyEntries[index]?.groupIndex, item: row,
        })).filter(row => Number.isSafeInteger(row.groupIndex) && row.item).slice(0, record.challenge.selectionLimit);
        if (!ready.length && record.plan.execution?.purchaseScope && record.confirmedBatches > 0 && record.supplyMisses?.length) {
          // Replan the remaining points after a settled batch, but do not
          // re-open a version already observed empty in this approved plan.
          const demand = await replanStreamlinedPurchaseDemand(record, { ...state, blockedDefinitions, now, stopped: () => stopped });
          await check();
          if (demand && !same(demand, record.demand)) { report('replanning'); record.demand = demand; await save(); }
        }
        const wave = nextStreamlinedWave(streamlinedDemandRoute(record), { ...state, blockedDefinitions, ready, limit: record.challenge.selectionLimit,
          submittedScore: record.submittedScore, targetScore: record.challenge.targetScore,
          consumedIds: record.consumedIds, fulfilled: record.fulfilled });
        const material = [...wave.material], attempted = new Set(blockedDefinitions);
        // Demand is stored per price group. Two isolated versions at the same
        // price must not turn into two copies of the first after a new batch.
        for (const entry of record.entries) {
          if (entry.source === 'market' && isolated.has(entry.definitionId)
              && ['club', 'consumed'].includes(entry.state)) attempted.add(entry.definitionId);
        }
        let searchFailure = null, budgetBlocked = false, replans = 0;
        let replaceMissing = false;
        let lastBought = now(), boughtThisWave = 0;
        while (!stopped) {
          // Reallocate after every version attempt using actual material, not
          // projected purchases. This allows approved alternatives without
          // overbuying the remaining group quantity or target points.
          const next = nextStreamlinedWave(streamlinedDemandRoute(record), { ...state, ready: material,
            freeSlots: Math.max(0, state.freeSlots - boughtThisWave),
            blockedDefinitions: [...attempted], limit: record.challenge.selectionLimit,
            submittedScore: record.submittedScore, targetScore: record.challenge.targetScore,
            consumedIds: record.consumedIds, fulfilled: record.fulfilled });
          const slot = next.purchases[0];
          if (!slot) {
            // Fill a confirmed shortage from the approved pool even when this
            // batch already contains material. Otherwise keep the chosen recipe.
            if ((material.length && !replaceMissing) || state.freeSlots <= boughtThisWave || !record.plan.execution?.purchaseScope
                || replans >= record.route.groups.length) break;
            replaceMissing = false;
            report('replanning');
            const bought = new Set(material.map(row => row.item.definitionId));
            const demand = await replanStreamlinedPurchaseDemand(record, { ...state,
              blockedDefinitions: [...attempted].filter(id => !bought.has(id)), now, stopped: () => stopped });
            await check();
            if (!demand || same(demand, record.demand)) break;
            record.demand = demand; await save(); replans++;
            continue;
          }
          const candidate = slot.item;
          attempted.add(candidate.definitionId);
          if (stopped) break; await check();
          if (!integer(candidate.purchaseMaxBuy, 150, 15000000)) fail('PURCHASE_PRICE_UNVERIFIED');
          // A cap is an upper bound, not the amount we must spend. Lower the
          // search cap to the remaining budget instead of skipping offers that
          // could be cheaper; never raise the frozen per-version authority.
          const cap = Math.min(candidate.purchaseMaxBuy, record.budget - record.spent);
          if (cap < STREAMLINED_MIN_BUY_PRICE) { budgetBlocked = true; continue; }
          for (let attempt = 0; attempt < approval.attempts && !stopped; attempt++) {
            report('search', { playerName: candidate.name, rating: candidate.rating, maxBuy: cap,
              attempt: attempt + 1, attemptLimit: approval.attempts });
            const offer = await adapter.find(candidate, cap, record); await check();
            if (!offer || offer.unavailable) {
              const noSupply = offer === null || offer?.unavailable === true && offer.reason === 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY';
              if (offer?.unavailable && !noSupply && /^FC27_[A-Z0-9_]+$/.test(offer.reason)) searchFailure = offer.reason;
              if (record.schema === 2 && noSupply) {
                // Only a successful empty read is eligible for the next
                // preview's short exclusion; faults/unknown buys are not.
                replaceMissing = true;
                record.supplyMisses = [...(record.supplyMisses ?? []), candidate.definitionId];
                record.supplyMissEvidence = [...(record.supplyMissEvidence ?? []), {
                  definitionId: candidate.definitionId, cap: integer(offer?.checkedCap, 150, cap) ? offer.checkedCap : cap,
                  until: now() + STREAMLINED_SUPPLY_RECHECK_MS }];
                await save(); await check();
              }
              report('search-result', { definitionId: candidate.definitionId,
                reason: offer?.reason ?? 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY', count: 0 });
              break;
            }
            const previous = record.entries.find(e => e.itemId === offer.itemId || e.tradeId === offer.tradeId);
            const fallback = offer.fallbackAuthorized === true && offer.fallbackFrom === candidate.definitionId
              && offer.definitionId !== candidate.definitionId && offer.rating === candidate.rating
              && offer.points === candidate.points;
            const mismatch = offer.definitionId !== candidate.definitionId && !fallback ? 'definition'
              : !integer(offer.price, 150, cap) ? 'price' : !integer(offer.itemId, 1) ? 'item'
                : typeof offer.tradeId !== 'string' || !/^[1-9]\d{0,19}$/.test(offer.tradeId) ? 'trade'
                  : previous && (previous.definitionId !== offer.definitionId || previous.itemId !== offer.itemId
                    || previous.tradeId !== offer.tradeId || !['rejected', 'consumed'].includes(previous.state)) ? 'record-identity' : null;
            if (mismatch) {
              const error = new Error('FC27_STREAMLINED_PURCHASE_OFFER_CHANGED'); error.offerMismatch = mismatch; throw error;
            }
            if (previous) {
              // A known settled auction is stale supply, not an unknown bid.
              // Never pay again; bounded attempts can search for another copy.
              report('search-result', { definitionId: candidate.definitionId, count: 0,
                reason: 'FC27_STREAMLINED_PURCHASE_KNOWN_LISTING' }); continue;
            }
            if (fallback) {
              const fallbackItem = offer.fallbackItem;
              if (!fallbackItem || fallbackItem.source !== 'market' || fallbackItem.definitionId !== offer.definitionId
                  || fallbackItem.points !== candidate.points || fallbackItem.purchaseMaxBuy < offer.price
                  || fallbackItem.fallbackFrom !== candidate.definitionId) {
                const error = new Error('FC27_STREAMLINED_PURCHASE_OFFER_CHANGED'); error.offerMismatch = 'fallback'; throw error;
              }
              record.fallbackItems ??= [];
              if (!record.fallbackItems.some(row => row.groupIndex === slot.groupIndex
                  && row.item?.definitionId === fallbackItem.definitionId)) {
                record.fallbackItems.push({ groupIndex: slot.groupIndex, item: structuredClone(fallbackItem) });
              }
            }
            const index = record.entries.length;
            record.entries.push({ ...offer, source: 'market', key: `${record.operationId}:${index}`, groupIndex: slot.groupIndex, cap, state: 'buy-pending' });
            attempted.add(offer.definitionId);
            await save(); report('buying');
            if (stopped || now() >= approval.expiresAt) {
              record.entries.splice(index, 1); await save(); await check();
            }
            const receipt = await adapter.buy(record.entries[index]);
            if (receipt?.status === 'rejected') {
              record.entries[index].state = 'rejected'; await save();
              searchFailure = /^FC27_[A-Z0-9_]+$/.test(receipt.reason) ? receipt.reason : 'FC27_STREAMLINED_PURCHASE_REJECTED';
              report('purchase-rejected', { reason: searchFailure }); continue;
            }
            if (receipt?.status !== 'bought' || !same([receipt.itemId, receipt.definitionId, receipt.tradeId, receipt.price],
              [offer.itemId, offer.definitionId, offer.tradeId, offer.price])) fail('PURCHASE_RECOVERY_REQUIRED');
            record.entries[index].state = 'bought'; record.spent += receipt.price; await save();
            // A stop received while the native buy request was in flight is
            // honored at the durable boundary. The confirmed item remains in
            // the journal for recovery; it must not be moved or contributed
            // implicitly after the user stopped the run.
            if (stopped) break;
            record.entries[index].state = 'move-pending'; await save(); report('moving');
            await check();
            if ((await adapter.move(record.entries[index]))?.status === 'rejected') fail('PURCHASE_MOVE_REJECTED');
            if (await adapter.locate(record.entries[index]) !== 'club') fail('PURCHASE_RECOVERY_REQUIRED');
            record.entries[index].state = 'club'; await save();
            if (stopped) break;
            const rows = await adapter.materialize([record.entries[index]], record);
            if (rows.length !== 1) fail('PURCHASE_MATERIAL_UNKNOWN');
            material.push(rows[0]?.item ? rows[0] : { groupIndex: slot.groupIndex, item: rows[0] });
            lastBought = now(); boughtThisWave++;
            await adapter.afterPlayer?.(); break;
          }
        }
        if (stopped) break;
        if (!material.length) {
          const held = state.heldDefinitions ?? [];
          const remainingGroups = streamlinedDemandRoute(record).groups.filter((group, i) =>
            group.source === 'market' && group.quantity > record.fulfilled[i]);
          const pauseReason = state.freeSlots === 0 ? 'FC27_STREAMLINED_PURCHASE_CAPACITY_FULL'
            : budgetBlocked ? 'FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT'
              : remainingGroups.length && remainingGroups.every(group => group.items.every(item => held.includes(item.definitionId)))
                ? 'FC27_STREAMLINED_PURCHASE_VERSION_HELD'
                : searchFailure ?? 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY';
          return { status: 'paused', reason: pauseReason, record };
        }
        if ((wave.purchases.length || boughtThisWave > 0) && material.length < record.challenge.selectionLimit
            && material.reduce((sum,r) => sum+r.item.points, record.submittedScore) < record.challenge.targetScore) {
          // Sleeping does not poll or add material. Once the permitted distinct
          // versions have been exhausted, contribute now so repeat purchases
          // can resume; a fixed wait would only consume the approval deadline.
          const canGrow = nextStreamlinedWave(streamlinedDemandRoute(record), { ...state, ready: material,
            freeSlots: Math.max(0, state.freeSlots - boughtThisWave), blockedDefinitions: [...attempted],
            limit: record.challenge.selectionLimit, submittedScore: record.submittedScore,
            targetScore: record.challenge.targetScore, consumedIds: record.consumedIds, fulfilled: record.fulfilled }).purchases.length > 0;
          const waitMs = canGrow ? Math.max(0, (approval.idleMs ?? 60000) - (now() - lastBought)) : 0;
          report('partial-ready', { readyCount: material.length, waitMs,
            readyPoints: material.reduce((sum, row) => sum + row.item.points, 0), selectionLimit: record.challenge.selectionLimit,
            nextBatch: (record.confirmedBatches ?? 0) + 1 });
          if (waitMs > 0) await adapter.waitForPartial?.(waitMs, () => stopped);
        }
        if (stopped) break;
        await check();
        // The previous contribution has already been reconciled. Narrow only
        // this new batch, never a saved payload that may already have been sent.
        const selectedMaterial = trimStreamlinedContribution(material, record.challenge.targetScore - state.submittedScore);
        const batchPlan = await adapter.prepareContribution(selectedMaterial, record);
        await check();
        record.contribution = { batchPlan, material: selectedMaterial, dispatched: true }; await save(); report('contribution');
        await check();
        const result = await adapter.contribute(batchPlan, {
          onProgress: progress => report(progress?.phase ?? 'contribution', progress),
          stopped: () => stopped,
        });
        if (result?.notDispatched === true) {
          if (result.missingStockIds && result.reason === 'FC27_STREAMLINED_MATERIAL_MISSING') {
            const missing = new Set(result.missingStockIds);
            const selected = selectedMaterial.filter(({ item }) => missing.has(item.id));
            if (record.schema !== 2 || !missing.size || selected.length !== result.missingStockIds.length
                || selected.length !== missing.size || selected.some(({ item, groupIndex }) =>
                  item.purchaseReceipt || !record.entries.some(entry => entry.source === 'inventory' && entry.state === 'ready'
                    && entry.groupIndex === groupIndex && entry.itemId === item.id && entry.definitionId === item.definitionId))) {
              return unsettledContribution(result);
            }
            const demand = [...record.demand];
            for (const { groupIndex } of selected) demand[groupIndex]--;
            // Persist the exclusion and release the unsent batch together. A
            // failed checkpoint leaves the original wave available to recover.
            record = await journal.write({ ...record, contribution: null, inventoryReplanRequired: true, demand, entries: record.entries.map(entry =>
              missing.has(entry.itemId) ? { ...entry, state: 'missing' } : entry) });
            report('stock-missing');
            return { status: 'replan-required', reason: 'FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED', record };
          }
          record.contribution = null; await save();
          if (stopped || result.stopped) return { status: 'stopped', record };
        }
        if (!result?.confirmed) return unsettledContribution(result);
        await settleContribution(result);
        if (budgetPartialDone()) return partialDoneResult();
      }
      record.completed = record.submittedScore >= record.challenge.targetScore; await save();
      return { status: record.completed ? 'completed' : 'stopped', record };
      async function settleContribution(result) {
        const material = record.contribution.material;
        if (!integer(result.submittedScore, record.submittedScore + 1,
          record.submittedScore + material.reduce((sum,r) => sum+r.item.points, 0))) fail('PROGRESS_CHANGED');
        for (const row of material) {
          if (record.consumedIds.includes(row.item.id)) fail('PURCHASE_IDENTITY_CONFLICT');
          record.consumedIds.push(row.item.id); record.fulfilled[row.groupIndex]++;
          const entry = record.entries.find(e => e.itemId === row.item.id);
          if (entry) entry.state = 'consumed';
        }
        const expected = record.submittedScore + material.reduce((sum,r) => sum+r.item.points, 0);
        record.submittedScore = result.submittedScore; record.contribution = null;
        record.completed = record.submittedScore >= record.challenge.targetScore;
        record.confirmedBatches = (record.confirmedBatches ?? 0) + 1;
        record.progressChanged = result.submittedScore !== expected && result.submittedScore < record.challenge.targetScore;
        await save(); report('confirmed');
        if (record.progressChanged) fail('PROGRESS_CHANGED');
      }
    } catch (error) {
      if (error?.stopped || error?.message === 'FC27_STREAMLINED_STOPPED') {
        return { status: 'stopped', reason: 'FC27_STREAMLINED_STOPPED', record };
      }
      if (['FC27_STREAMLINED_PURCHASE_APPROVAL_EXPIRED', 'FC27_STREAMLINED_PURCHASE_QUOTE_EXPIRED',
        'FC27_STREAMLINED_PURCHASE_PRICE_UNVERIFIED', 'FC27_STREAMLINED_PURCHASE_HOLDINGS_UNVERIFIED'].includes(error?.message)
          && !record?.contribution && !record?.entries.some(entry => ['buy-pending', 'move-pending'].includes(entry.state))) {
        return { status: 'paused', reason: reason(error), record };
      }
      return { status: 'recovery-required', reason: reason(error), record,
        ...(error?.offerMismatch ? { mismatch: error.offerMismatch } : {}) };
    }
    finally { try { adapter.cancel?.(); } finally { try { await release?.(); } finally { busy = false; } } }
  };
  return Object.freeze({ execute, stop: () => { stopped = true; } });
}
