// Only pre-selected, distinct Club cards may enter the fixed queue. The
// rolling queue reuses the same filter for each newly planned squad.
export function lowDailyQueue(lines) {
  const ids = new Set(), result = [], next = new Map();
  for (const line of lines) {
    if (result.length >= 9 || line.category !== 'direct' || line.execution !== 'traditional'
        || !['bronze','silver','gold'].includes(line.taskId) || line.purchases?.length !== 0
        || line.iteration !== (next.get(line.taskId) ?? 0) || !line.cards?.length
        || line.cards.some(c => c.pile !== 'club' || c.tradeable !== false ||
          !Number.isInteger(c.rating) || c.rating < 1 || c.rating > 74)) continue;
    for (const c of line.cards) {
      if (ids.has(c.id)) return [];
      ids.add(c.id);
    }
    result.push(line);
    next.set(line.taskId, line.iteration + 1);
  }
  return result;
}

// A rolling approval identifies only the next tier/count contracts. An
// actual squad is selected after the previous pack has settled, never before.
export async function runDailyQueue({ queue, submit, check, control = () => null, progress = () => {},
  previous, now = Date.now, timing = 'keep', openReward, replan, next = [], single = false }) {
  if (!['each','end','keep'].includes(timing) || !queue.length || queue.length + next.length > 9
      || (single ? queue.length !== 1 || next.length || queue[0].iteration !== 0
        || queue[0].category !== 'direct' || queue[0].execution !== 'traditional'
        : lowDailyQueue(queue).length !== queue.length)
      || timing !== 'keep' && typeof openReward !== 'function'
      || timing === 'each' && queue.length !== 1
      || next.length && (timing !== 'each' || typeof replan !== 'function')
      || previous && (previous.status !== 'paused' || previous.queue !== queue || previous.timing !== timing
        || previous.next !== next && (previous.next.length || next.length))) throw Error('ROUTINE_CHANGED');
  let completed = previous?.completed ?? 0, consumed = previous?.consumed ?? 0, opened = previous?.opened ?? 0;
  const total = queue.length + next.length;
  const approvedAt = previous ? previous.approvedAt : now();
  const used = new Set(previous?.used);
  const pending = (previous?.pending ?? []).slice();
  const countFor = id => pending.filter(p=>p.id===id).length;
  const report = (status, extra = {}) => ({ status, completed, consumed, opened, ...extra,
    ...(status === 'paused' ? { queue, next, timing, approvedAt, pending, used:[...used] } : {}),
    rewards: [...new Set(pending.map(p=>p.id))].map(id=>({id,count:countFor(id)})) });
  const expired = () => !Number.isSafeInteger(approvedAt) || now() < approvedAt || now()-approvedAt >= 600000;
  if (queue.some(row=>!Number.isSafeInteger(row.createdAt) || row.createdAt > approvedAt || approvedAt-row.createdAt > 120000))
    return report('blocked',{reason:'FC27_APPROVAL_EXPIRED'});
  while (completed < total || timing !== 'keep' && pending.length) {
    const action = control();
    if (action) return report(action === 'pause' ? 'paused' : 'stopped');
    if (expired()) return report('blocked',{reason:'FC27_APPROVAL_EXPIRED'});
    if (pending.length && (timing === 'each' || completed === total)) {
      const pack = pending[0];
      if (pending.some(p => p.mixed)) return report('blocked',{reason:'ROUTINE_REWARD_MIXED'});
      try {
        check();
        progress('开包并入库 #' + pack.id, opened, completed);
        const receipt = await openReward({ ...pack, quantity:countFor(pack.id), approvedAt });
        if (receipt?.opened === true) { pending.shift(); opened++; }
        if (receipt?.status !== 'settled' || receipt.opened !== true)
          return report('blocked',{reason:receipt?.reason ?? 'ROUTINE_PACK_UNKNOWN', uncertain:receipt?.uncertain !== false});
      } catch {
        return report('blocked',{reason:'ROUTINE_PACK_UNKNOWN', uncertain:true});
      }
      continue;
    }
    const step = next[completed-queue.length];
    let row = queue[completed];
    if (step) {
      try {
        progress('重新规划 ' + step.name, completed, total);
        check();
        row = await replan(step);
        check();
        if (control() || expired()) continue;
        if (!row?.cards) return report('blocked',{reason:row?.reason ?? 'SAFE_MATERIAL_SHORTAGE'});
        const bronze = row.cards.filter(c=>c.rating<=64).length;
        if (lowDailyQueue([row]).length !== 1 || row.cards.some(c=>used.has(c.id))
            || step.tiers[0] !== bronze || step.tiers[1] !== row.cards.length-bronze
            || ['taskId','setId','challengeId','fingerprint','completed'].some(k=>row[k]!==step[k])
            || JSON.stringify(row.rule.policy) !== JSON.stringify(queue[0].rule.policy))
          return report('blocked',{reason:'FC27_DAILY_SET_CHANGED'});
      } catch (error) { return report('blocked',{reason:error.message}); }
    }
    const count = row.completed + row.iteration;
    progress(row.name, completed, total);
    try {
      check();
      const response = await submit({ ...row, ...(single ? {} : {queueApprovedAt:approvedAt}), rolling:!!step,
        pendingPacks:pending.map(({id,tradable})=>({id,tradable})),
        completed: count, iteration: 0, rule: { ...row.rule, progress: count } });
      if (response?.status !== 'completed' || response.submitted !== true || response.consumedCount !== row.cards.length
        || !Number.isSafeInteger(response.reward?.value) || response.reward.value <= 0
        || !Number.isSafeInteger(response.rewardCount) || response.rewardCount < 1 || response.rewardCount > 10
        || response.rewardCount !== response.reward.count) {
        return report('blocked', { reason: response?.reason ?? 'FC27_RECONCILIATION_UNCONFIRMED',
          recoveryRequired: response?.recoveryRequired !== false, submitted: response?.submitted });
      }
      const {value:id, tradable} = response.reward;
      const mixed = response.rewardBaseline !== countFor(id) || typeof tradable !== 'boolean'
        || pending.some(p=>p.id===id && p.tradable!==tradable);
      for (let n=0;n<response.rewardCount;n++) pending.push({id,tradable,mixed,setId:row.setId,
        challengeId:row.challengeId, permit:response.permits?.[n], attempt:response.attempt});
      for (const c of row.cards) used.add(c.id);
      consumed += response.consumedCount;
      completed++;
      if (response.reportFailed) return report('blocked', { reason:'ROUTINE_REPORT' });
    } catch (error) {
      return report('blocked', { reason: error?.message, recoveryRequired:true });
    }
  }
  return report('completed');
}
