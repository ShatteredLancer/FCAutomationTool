import { streamlinedPlanFingerprint, streamlinedProgress, same, deepFreeze, integer, fail } from './contract.js';
import { scoreStreamlinedItems } from './scoring.js';
import { validStreamlinedPurchaseScope } from './purchase-scope.js';

export const pendingStreamlinedReplacement = (record, batch) => batch?.state === 'confirmed'
  && batch.replacementsConfirmed !== true && record.plan?.batches?.[batch.index]?.some(item => item.replaceWith) === true;

export const isStreamlinedExternalSelection = plan => plan.objective === 'inventory-first' && !plan.route
  && plan.items.some(item => item.replaceWith || ['transfer', 'unassigned'].includes(item.pile));

function validReplacements(items, batches, plan) {
  if (!items.some(item => item.replaceWith !== undefined)) return true;
  if (plan.objective !== 'inventory-first' || plan.route || plan.execution) return false;
  const positions = new Map(batches.flatMap((batch, index) => batch.map(item => [item.id, index])));
  const sources = new Set();
  for (const donor of items) {
    const next = donor.replaceWith;
    if (next === undefined) continue;
    if (!next || donor.source !== 'inventory' || donor.pile === 'storage' || next.source !== 'inventory'
        || !integer(next.id, 1) || next.key !== `item:${next.id}` || next.definitionId !== donor.definitionId
        || !['transfer', 'unassigned'].includes(next.pile) || next.executionPile !== 'club'
        || sources.has(next.id) || next.replaceWith !== undefined
        || positions.has(next.id) && positions.get(next.id) <= positions.get(donor.id)) return false;
    sources.add(next.id);
  }
  return true;
}

function validPlanContents(plan) {
  const { challenge, items, batches } = plan;
  const addition = plan.execution?.budgetAddition;
  const misses = plan.execution?.carriedSupplyMisses;
  if (plan.execution && (!integer(plan.execution.purchaseAttempts, 1)
      || plan.execution.purchaseScope !== undefined && !validStreamlinedPurchaseScope(plan.execution.purchaseScope)
      || plan.execution.scarcityRetries !== undefined && !integer(plan.execution.scarcityRetries, 0, 3)
      || plan.execution.retryWaitMs !== undefined && !integer(plan.execution.retryWaitMs, 1000, 60000)
      || plan.execution.quoteLimited !== undefined && typeof plan.execution.quoteLimited !== 'boolean'
      || plan.execution.replanBudget !== undefined && (!integer(plan.execution.replanBudget) || typeof plan.execution.replannedAfter !== 'string')
      || plan.execution.priorPurchaseSpent !== undefined && (!integer(plan.execution.priorPurchaseSpent)
        || !integer(plan.execution.replanBudget) || !integer(plan.execution.replanBudget + plan.execution.priorPurchaseSpent))
      || addition !== undefined && (!integer(addition?.amount, 1) || !integer(addition.priorRevision, 1)
        || !integer(addition.priorRemaining) || !integer(plan.execution.priorPurchaseSpent)
        || addition.priorRemaining + addition.amount !== plan.execution.replanBudget)
      || misses !== undefined && (!Array.isArray(misses) || misses.length > 2000
        || new Set(misses.map(row => row?.definitionId)).size !== misses.length
        || misses.some(row => !integer(row?.definitionId, 1) || !integer(row.cap, 150, 15000000) || !integer(row.until)))
      || plan.execution.budgetPartial !== undefined && (plan.execution.budgetPartial !== true || plan.status !== 'partial'
        || !integer(plan.execution.replanBudget, 1) || plan.purchaseCost > plan.execution.replanBudget
        || !plan.route?.groups?.some(group => group.source === 'market'))
      || !integer(plan.execution.partialWaitMs, 0, 3600000))) return false;
  if (!challenge || challenge.mechanism !== 'streamlined' || !integer(challenge.targetScore, 1)
      || !integer(challenge.submittedScore) || challenge.remainingScore !== Math.max(0, challenge.targetScore - challenge.submittedScore)
      || !integer(challenge.selectionLimit, 1, 1000) || !['inventory-first', 'lowest-value', 'lowest-coins', 'fewest-cards'].includes(plan.objective)
      || !['ready', 'partial'].includes(plan.status) || !Array.isArray(items) || !items.length || items.length > 20000
      || !Array.isArray(batches) || batches.some(b => !Array.isArray(b) || !b.length || b.length > challenge.selectionLimit)
      || !same(batches.flat(), items) || new Set(items.map(i => i?.key)).size !== items.length) return false;
  if (items.some(i => !integer(i?.definitionId, 1) || !integer(i.points, 1) || i.scoreVerified !== true
      || (i.source === 'inventory' ? !integer(i.id, 1) || i.key !== `item:${i.id}` || !['club', 'storage', 'unassigned', 'transfer'].includes(i.pile)
        || ['unassigned', 'transfer'].includes(i.pile) && i.executionPile !== 'club'
        || ['club', 'storage'].includes(i.pile) && i.executionPile !== undefined
        : i.source !== 'market' || i.id !== null || !new RegExp(`^market:${i.definitionId}:(0|[1-9]\\d*)$`).test(i.key)
          || !integer(i.price, 1, 15000000)))) return false;
  const score = scoreStreamlinedItems(items).total, progress = streamlinedProgress(challenge, score);
  const inventory = items.filter(i => i.source === 'inventory');
  const value = inventory.some(i => !integer(i.price, 1, 15000000)) ? null : inventory.reduce((sum, i) => sum + i.price, 0);
  return validReplacements(items, batches, plan) && plan.score === score && same(plan.progress, progress) && (plan.status === 'ready') === progress.reached
    && plan.purchaseCost === items.filter(i => i.source === 'market').reduce((sum, i) => sum + i.price, 0)
    && plan.materialValue === value;
}

export function createStreamlinedPlan({ context, challenge, policy, result, objective = 'lowest-value', execution = null } = {}) {
  if (!same(context, challenge?.context) || !['ready', 'partial'].includes(result?.status)
      || !Array.isArray(result.items) || !result.items.length || result.items.length > 20000
      || !Array.isArray(result.batches) || !integer(challenge.selectionLimit, 1, 1000)) fail('PLAN_UNCONFIRMED');
  const items = structuredClone(result.items), batches = structuredClone(result.batches);
  if (!validPlanContents({ ...result, challenge, objective, items, batches, execution })) fail('PLAN_UNCONFIRMED');
  const route = result.route ? structuredClone(result.route) : null;
  const fingerprint = streamlinedPlanFingerprint({ context, challenge, policy, objective, execution,
    status: result.status, score: result.score, progress: result.progress,
    purchaseCost: result.purchaseCost, materialValue: result.materialValue,
    searchComplete: result.searchComplete === true, items, batches, route });
  return deepFreeze({ schema: 1, context, challenge, policy, objective, status: result.status,
    score: result.score, progress: result.progress, purchaseCost: result.purchaseCost, materialValue: result.materialValue,
    items, batches, ...(route ? { route } : {}), ...(execution ? { execution: structuredClone(execution) } : {}), fingerprint,
    searchComplete: result.searchComplete === true, liveExecutionEnabled: false });
}

export function assertStreamlinedPlan(plan) {
  if (plan?.schema !== 1 || !same(plan.context, plan.challenge?.context)
      || !validPlanContents(plan) || plan.fingerprint !== streamlinedPlanFingerprint({ ...plan, route: plan.route })) fail('PLAN_CHANGED');
  return plan;
}
