import { contextKey } from '../../fc27/prelaunch-contract.js';
import { traditionalJournalScope } from '../../fc27/traditional-journal.js';
import { createTraditionalTransaction } from '../../fc27/traditional-transaction.js';
import { createFc27TraditionalProvider } from '../ea/fc27-traditional-provider.js';
import { basicDailyTiers, dailyRule, readRoutineReservations } from '../ea/fc27-routine-preview.js';
import { reserveDailyTiers } from '../../fc27/traditional-preview.js';
import { readFc27PuzzlePolicy } from '../ea/fc27-fsu-read.js';
import { projectRoutineSet, openRoutineCatalog } from '../ea/fc27-routine-read.js';
import { routineRows, matchesDailyExpiry } from '../../fc27/routine.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const blocked = reason => ({ status: 'blocked', reason, submitted: false, recoveryRequired: false });

// A daily preview never carries an execution permit. Rebuild the exact one
// attempt from a fresh contract while holding the same lock as manual SBCs.
export async function executeDailySubmission({ root, context, liveEnabled, persistence, traditionalExclusive,
  assertNoPuzzlePending, get, unchanged }, { config, line, approved, check }) {
  const task = config?.tasks.find(t => t.id === line?.taskId);
  if (!liveEnabled || approved !== true || typeof check !== 'function' || !task?.enabled
      || config.scope !== contextKey(context, 'daily') || line.revision !== config.revision
      || line.execution !== 'traditional' || line.category !== 'direct' || line.iteration !== 0
      || !task.binding || task.binding.fingerprint !== line.fingerprint || task.binding.setId !== line.setId
      || task.binding.challengeId !== line.challengeId || !line.cards?.length || line.purchases?.length !== 0)
    return blocked('FC27_APPROVAL_INVALID');
  const target = { setId: line.setId, challengeId: line.challengeId };
  const scope = traditionalJournalScope(context);
  let deadline = line.expires;
  const current = () => {
    unchanged(); check();
    const queued = line.queueApprovedAt != null;
    const approved = queued ? line.queueApprovedAt : line.createdAt;
    const age = Date.now() - approved;
    const rolling = line.rolling === true && queued && config.rewardTiming === 'each'
      && ['bronze','silver','gold'].includes(task.id) && line.cards.every(c=>c.pile==='club' && c.tradeable===false && c.rating<=74);
    const previewAge = (rolling ? Date.now() : approved) - line.createdAt;
    if (!Number.isSafeInteger(approved) || !Number.isSafeInteger(line.createdAt) || previewAge < 0
        || previewAge > 120000 || age < 0 || age >= (queued ? 600000 : 120000)
        || deadline && Date.now() >= deadline * 1000)
      throw Error('FC27_APPROVAL_EXPIRED');
    return true;
  };
  current();
  return await traditionalExclusive(scope, async () => {
    await assertNoPuzzlePending(target);
    const reserved = new Set(await readRoutineReservations(get, context));
    const maxRating = Math.min(config.maxRating, 83);
    const canWrite = () => current() && persistence.lock.hasExclusiveAccess(scope)
      && same(line.rule.policy, readFc27PuzzlePolicy(root, maxRating));
    const confirmExpiry = end => {
      if (!matchesDailyExpiry(end,line.expires)) throw Error('FC27_DAILY_SET_CHANGED');
      deadline = Math.min(deadline,end);
      current();
    };
    const checkDaily = (input, raw) => {
      const sets = raw.map(projectRoutineSet).filter(Boolean);
      const rows = routineRows(config, sets, { [target.setId]: [{ ...input.observed, score: null }] });
      const row = rows.find(r => r.task.id === task.id);
      const rule = dailyRule(input);
      if (line.startRequired && line.rule.slots === null) rule.slots = null;
      if (row?.status !== 'ready' || row.set.id !== target.setId || row.child.id !== target.challengeId
          || row.fingerprint !== line.fingerprint || !same(rule,line.rule)) throw Error('FC27_DAILY_SET_CHANGED');
      confirmExpiry(input.contract.set.endTime);
      input.contract.set.endTime = line.expires;
    };
    const adapter = await createFc27TraditionalProvider(root, { daily: true, canWrite, current, checkDaily });
    try {
      if (line.startRequired) {
        const catalog = await openRoutineCatalog(root,current);
        const children = await catalog.children(target.setId);
        const row = routineRows(config,catalog.sets,{[target.setId]:children}).find(r=>r.task.id===task.id);
        if (row?.status !== 'ready' || row.set.id !== target.setId || row.child.id !== target.challengeId
            || row.fingerprint !== line.fingerprint || row.set.timesCompleted !== line.completed
            || row.set.startTime !== line.rule.start || row.set.repeats !== line.rule.repeats
            || !canWrite()) return blocked('FC27_DAILY_SET_CHANGED');
        confirmExpiry(row.set.endTime);
        const tiers = basicDailyTiers(root,row);
        if (!tiers || line.cards.some(c=>reserved.has(c.id))) return blocked('FC27_DAILY_SET_CHANGED');
        if (row.child.status === 'NOT_STARTED') {
          const fresh = await adapter.validateItems({selected:line.cards});
          const available = reserveDailyTiers({...target, id:target.challengeId, context, policy:line.rule.policy,
            inventory:{schema:1,context,kind:'normalized-inventory',status:'ready',items:fresh.items},
            bronze:tiers[0],silver:tiers[1]});
          if (available.status !== 'reserved' || available.selected.length !== line.cards.length ||
              available.selected.some(c=>!line.cards.some(old=>old.id===c.id && old.definitionId===c.definitionId
                && old.rating===c.rating && old.tradeable===c.tradeable))) return blocked('FC27_EXACT_ITEMS_CHANGED');
          await adapter.startDaily(target.challengeId);
        }
      }
      const input = await adapter.prepareInputs({ ...target, maxRating });
      current();
      if (line.rule.signature !== line.fingerprint
        || line.rule.name !== task.binding.name || input.contract.set.name !== task.name
        || input.contract.set.endTime !== line.expires || input.contract.set.timesCompleted !== line.completed
        || input.contract.challenge.id !== target.challengeId) return blocked('FC27_DAILY_SET_CHANGED');
      const approvedIds = new Set(line.cards.map(c => c.id));
      input.inventory.items = input.inventory.items.filter(item => !reserved.has(item.id) && approvedIds.has(item.id));
      // The outer exclusive section spans preparation, dispatch and reconciliation.
      const engine = createTraditionalTransaction({ daily: true, adapter, enabled: true, journal: persistence.journal,
        expectedRewardCount: config.rewardTiming==='keep' ? null : reward => (line.pendingPacks ?? [])
          .filter(p=>p.id===reward.value && p.tradable===reward.tradable).length,
        exclusive: (key, work) => persistence.lock.hasExclusiveAccess(key) ? work() : null,
        createOperationId: () => root.crypto.randomUUID(), shouldStop: () => !current() });
      const plan = engine.prepare(input);
      if (plan.status !== 'prepared') return plan;
      if (line.cards.length !== plan.selected.length || plan.selected.some(item => {
        const ref = line.cards.find(c=>c.id===item.id);
        return !ref || Object.keys(item).some(k => !(k==='slot' && line.startRequired && line.rule.slots===null)
          && item[k] !== ref[k]);
      })) return blocked('FC27_EXACT_ITEMS_CHANGED');
      if (!(await adapter.readSquadState(plan)).squadEmpty) return blocked('FC27_PUZZLE_EXISTING_SQUAD_BLOCKED');
      const permit = engine.approve(plan, { approved: true, count: 1, ...target,
        maxPlayers: plan.selected.length, maxRating: plan.policy.maxRating });
      if (permit.status !== 'approved') return permit;
      const outcome = await engine.execute(permit.permit);
      return outcome.status === 'completed' ? { ...outcome, reward: plan.rewards[0] } : outcome;
    } finally { adapter.cancel(); }
  }) ?? blocked('FC27_EXCLUSIVE_ACCESS_UNAVAILABLE');
}
