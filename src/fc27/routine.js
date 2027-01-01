const presets = [
  ['bronze', 'Daily Bronze Upgrade'], ['silver', 'Daily Silver Upgrade'], ['gold', 'Daily Gold Upgrade'],
  ['82x10', '10x 82+ Upgrade'], ['3of10', '3 of 10 80+ Crafting Upgrade'],
  ['winter', 'Winter Wildcards Crafting Upgrade', 'milestone'], ['1of4', '1 of 4 80+ Upgrade', 'leftovers'],
];
const aliases = new Map([
  ['3of1080+goldplayerpick','3of1080+craftingupgrade'],
  ['1of480+goldplayerpick','1of480+upgrade'],
]);
function key(name) {
  const normalized = name?.normalize('NFKC').toLowerCase().replace(/×/g, 'x').replace(/\s+/g, '');
  return aliases.get(normalized) ?? normalized;
}
const int = (n, min = 0, max = 1e9) => Number.isSafeInteger(n) && n >= min && n <= max;
const label = name => typeof name === 'string' && name.trim() && name.length <= 160 && !/[\u0000-\u001f]/.test(name);
const fail = reason => { throw Error('ROUTINE_' + reason); };

function task(id, name, target = 'allRemaining') {
  return { id, name, enabled: true, binding: null, target, limit: target === 'milestone' ? 100 : 1,
    priority: id === 'winter' || id === '1of4' ? 3 : 2, market: id === '82x10', budget: 0, maxItems: 0,
    objective: 'coins', packs: 'keep', rewards: 'keep', shortage: 'skip', totw: 'skip' };
}
export function makeRoutine(scope = null) {
  return { schema: 1, scope, revision: 0, tasks: presets.map(args => task(...args)),
    allowMarket: false, budget: 0, packs: [], maxRating: 82, rewardTiming: 'keep' };
}
export function restoreRoutine(config) {
  const missing = makeRoutine().tasks.filter(t => !config.tasks.some(c => t.id === c.id || key(t.name) === key(c.name)));
  return { ...config, tasks: [...config.tasks, ...missing] };
}
// EA reconstructs expiry as round(local clock) + remaining seconds.
export function matchesDailyExpiry(a,b) {
  return int(a,0,9999999999) && int(b,0,9999999999) && (a === b || a > 0 && b > 0 && Math.abs(a-b) <= 1);
}
export function routineFingerprint(set, child) {
  return JSON.stringify([set.challengesCount, set.repeatabilityMode, set.repeatabilityMode === 'REFRESH' ? set.refreshInterval : null, set.rewards,
    child.type, child.score || null, child.eligibilityOperation, child.requirements, child.rewards]);
}
export function bindRoutineTask(original, set, child) {
  if (!set || !child || child.setId !== set.id || !label(child.name)) fail('INVALID');
  const source = original ?? task('custom-' + set.id + '-' + child.id, set.name, 'fixedCount');
  return { ...source, name: set.name, binding: { setId: set.id, challengeId: child.id, name: child.name,
    fingerprint: routineFingerprint(set, child) } };
}

export function addRoutineTask(config, set, child, replaceId = null) {
  const prev = config.tasks.find(t => t.id === replaceId);
  if (replaceId && !prev) fail('CHANGED');
  const added = bindRoutineTask(prev, set, child);
  if (config.tasks.some(t => t !== prev && (t.id === added.id ||
      t.binding?.setId === set.id && t.binding.challengeId === child.id ||
      !t.binding && key(t.name) === key(set.name) && set.challengesCount === 1))) fail('DUPLICATE');
  return { ...config, tasks: prev ? config.tasks.map(t => t === prev ? added : t) : [...config.tasks, added] };
}

function quota(set) {
  const { repeatabilityMode: mode, refreshInterval, repeats, timesCompleted } = set;
  if (!int(timesCompleted)) return null;
  if (mode === 'UNLIMITED') return Infinity;
  if (mode === 'REFRESH' && !int(refreshInterval, 1)) return null;
  const limit = mode === 'NON_REPEATABLE' ? 1 : ['REFRESH', 'LIMITED'].includes(mode) ? repeats : null;
  return int(limit, 1) && timesCompleted <= limit ? limit - timesCompleted : null;
}

function resolve(t, sets, details, now) {
  const matching = sets.filter(s => key(s.name) === key(t.name));
  const matches = matching.filter(s => !s.cachedOnly);
  if (!matches.length && matching.length) return {status:'cached', count:null};
  const active = matches.filter(s => !s.endTime || s.endTime * 1000 > now);
  const unique = active.length ? active : matches;
  if (unique.length !== 1) return { status: unique.length ? 'ambiguous' : 'missing', count: null };
  const set = unique[0];
  const remaining = quota(set);
  const base = { set, remaining, count: null };
  if (!int(set.endTime, 0, 9999999999) || !int(set.startTime, 0, 9999999999)) return { ...base, status: 'unknown' };
  if (set.endTime && set.endTime * 1000 <= now) return { ...base, status: 'expired', count: 0 };
  if (set.startTime * 1000 > now) return { ...base, status: 'future' };
  const children = details[set.id];
  if (remaining === null || !int(set.challengesCount, 1, 50)) return { ...base, status: 'unknown' };
  if (t.target === 'milestone' && !int(set.milestoneCompleted)) return { ...base, status: 'milestone' };
  const limit = t.target === 'allRemaining' ? remaining : t.target === 'milestone'
    ? Math.max(0, t.limit - set.milestoneCompleted) : t.limit;
  const count = Math.min(remaining, limit, set.challengesCount > 1 ? 1 : Infinity);
  if (count === Infinity) return { ...base, status: 'limit' };
  if (!count) return { ...base, count, status: 'done' };
  if (!children) return { ...base, count, status: 'details' };
  if (children.failed) return { ...base, status:'unavailable', httpStatus:children.failed };
  if (children.length !== set.challengesCount || children.some(c => c.setId !== set.id)
    || new Set(children.map(c => c.id)).size !== children.length) return { ...base, status: 'unknown' };
  if (!t.binding && children.length > 1) return { ...base, status: 'choose' };
  const candidates = t.binding ? children.filter(c => key(c.name) === key(t.binding.name)) : children;
  if (candidates.length !== 1) return { ...base, status: candidates.length ? 'ambiguous' : 'changed' };
  const child = candidates[0];
  const row = { ...base, child, fingerprint: routineFingerprint(set, child) };
  if (t.binding && t.binding.fingerprint !== row.fingerprint) return { ...row, status: 'changed' };
  if (['COMPLETE', 'COMPLETED'].includes(child.status) || child.remainingScore === 0) return { ...row, count: 0, status: 'done' };
  if (!label(child.name) || !['IN_PROGRESS', 'NOT_STARTED'].includes(child.status)
    || child.score > 0 && child.remainingScore == null || !Array.isArray(set.rewards)) return { ...row, status: 'unknown' };
  return { ...row, count, status: 'ready' };
}

export function routineRows(config, sets, details = {}, now = Date.now()) {
  const rows = config.tasks.map(t => ({ task: t, ...resolve(t, sets, details, now) }));
  const seen = new Map();
  for (const row of rows.filter(r => r.status === 'ready')) {
    const id = row.set.id + ':' + row.child.id;
    const prior = seen.get(id);
    if (prior) prior.status = row.status = 'duplicate';
    seen.set(id, row);
  }
  return rows;
}

export function reorderRoutineTask(config, id, offset) {
  const from = config.tasks.findIndex(task => task.id === id), to = from + offset;
  if (from < 0 || ![-1, 1].includes(offset) || to < 0 || to >= config.tasks.length) fail('CHANGED');
  const tasks = config.tasks.slice();
  [tasks[from], tasks[to]] = [tasks[to], tasks[from]];
  return { ...config, tasks };
}

function validTask(t) {
  const b = t?.binding;
  return label(t?.id) && /^[a-z0-9-]+$/.test(t.id) && label(t.name) && typeof t.enabled === 'boolean'
    && (b === null || int(b?.setId, 1) && int(b.challengeId, 1) && label(b.name)
      && typeof b.fingerprint === 'string' && b.fingerprint.length > 0 && b.fingerprint.length <= 32768)
    && ['allRemaining', 'fixedCount', 'milestone', 'leftovers'].includes(t.target)
    && int(t.limit, 1, 1000) && int(t.priority, 1, 3) && typeof t.market === 'boolean'
    && int(t.budget) && int(t.maxItems, 0, 1000) && ['coins', 'value'].includes(t.objective)
    && ['keep', 'need', 'start'].includes(t.packs) && ['keep', 'need', 'immediate'].includes(t.rewards)
    && ['skip', 'pause'].includes(t.shortage) && ['skip', 'craft', 'market', 'compare'].includes(t.totw);
}

function validate(config) {
  if (config?.schema !== 1 || !int(config.revision) || typeof config.allowMarket !== 'boolean'
      || !['keep','each','end'].includes(config.rewardTiming)
      || !int(config.budget) || !int(config.maxRating, 1, 99)
      || !Array.isArray(config.tasks) || config.tasks.length > 50 || !config.tasks.every(validTask)
      || new Set(config.tasks.map(t => t.id)).size !== config.tasks.length
      || !Array.isArray(config.packs) || config.packs.length > 200
      || new Set(config.packs.map(p => p?.id)).size !== config.packs.length
      || config.packs.some(p => !int(p?.id, 1) || !int(p.limit, 1, 10000))) fail('INVALID');
}

export function createRoutineStore({ get, set, scope, locks }) {
  const readScope = () => {
    const value = scope();
    if (typeof value !== 'string' || !value || value.length > 1024) fail('ACCOUNT');
    return value;
  };
  const check = expected => { if (readScope() !== expected) fail('CHANGED'); };
  const storageKey = value => 'fcat:daily:v1:' + value;
  const reportKey = value => 'fcat:daily:report:v1:' + value;
  async function history() {
    const current = readScope();
    const rows = (await get(reportKey(current), [])) ?? [];
    check(current);
    if (!Array.isArray(rows) || rows.length > 50 || rows.some(r => !label(r?.name) || !int(r.setId,1)
      || !int(r.challengeId,1) || !Number.isSafeInteger(r.at) || !['pending','completed','blocked'].includes(r.status))) fail('REPORT');
    return rows;
  }
  // This is a bounded display log, never a permit or a substitute for the
  // traditional transaction journal. Do not retain player IDs or policies.
  async function record(scope, line, submit) {
    const rows = (await history()).slice(0,49);
    const write = async entry => {
      check(scope);
      const current = [entry, ...rows];
      await set(reportKey(scope), current);
      check(scope);
      if (JSON.stringify(await history()) !== JSON.stringify(current)) fail('REPORT');
    };
    // Clock resolution can be coarser than two consecutive mocked or
    // cached callbacks. Never let two receipts address the same history row.
    let at = Date.now();
    while (rows.some(r=>r.at===at)) at++;
    const attempt = { at, name:line.name, setId:line.setId, challengeId:line.challengeId, status:'pending' };
    await write(attempt);
    check(scope);
    const result = await submit();
    const remaining = line.rule.repeats - line.completed - 1;
    const receipt = result.status === 'completed' && result.submitted === true ? {
      status:'completed', consumed:result.consumedCount, pack:result.reward.value, rewards:result.rewardCount,
      remaining:int(remaining) ? remaining : null,
    } : { status:result.recoveryRequired ? 'pending' : 'blocked' };
    try { await write({ ...attempt, ...receipt }); }
    catch { return { ...result, reportFailed:true }; }
    return { ...result, attempt:attempt.at };
  }
  async function recordPack(scope, pack, open) {
    check(scope);
    const rows = await history();
    const entry = rows.find(r=>r.at===pack.attempt && r.setId===pack.setId && r.challengeId===pack.challengeId);
    if (!entry || entry.status!=='completed' || entry.pack!==pack.id || entry.packPending
        || (entry.opened ?? 0)>=entry.rewards) fail('REPORT');
    async function write() {
      check(scope);
      await set(reportKey(scope), structuredClone(rows));
      check(scope);
      if (JSON.stringify(await history())!==JSON.stringify(rows)) fail('REPORT');
    }
    entry.packPending = true;
    await write();
    const result = await open();
    if (result.opened === true) entry.opened = (entry.opened ?? 0)+1;
    entry.packPending = result.uncertain !== false && result.status !== 'settled';
    entry.packReason = result.reason ?? null;
    try { await write(); }
    catch { return {...result,status:'blocked',reason:'ROUTINE_REPORT'}; }
    return result;
  }
  async function load() {
    const current = readScope();
    const raw = await get(storageKey(current), null);
    check(current);
    if (raw == null) return makeRoutine(current);
    let config;
    try { config = JSON.parse(raw); } catch { fail('INVALID'); }
    // Old task.rewards values were descriptive only, never consent to open.
    if (config && typeof config === 'object' && !Object.hasOwn(config,'rewardTiming')) config.rewardTiming = 'keep';
    validate(config);
    check(config.scope);
    return config;
  }
  async function save(input) {
    validate(input);
    check(input.scope);
    const next = { ...input, revision: input.revision + 1 };
    validate(next);
    const serialized = JSON.stringify(next);
    if (!locks?.request) fail('LOCK');
    return locks.request(storageKey(input.scope), async () => {
      check(input.scope);
      if ((await load()).revision !== input.revision) fail('CHANGED');
      check(input.scope);
      await set(storageKey(input.scope), serialized);
      check(input.scope);
      const stored = await load();
      if (JSON.stringify(stored) !== serialized) fail('CHANGED');
      return stored;
    });
  }
  async function withCurrent(expected, work) {
    check(expected.scope);
    if (!locks?.request) fail('LOCK');
    return locks.request(storageKey(expected.scope), { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) fail('LOCK');
      if (JSON.stringify(await load()) !== JSON.stringify(expected)) fail('CHANGED');
      check(expected.scope);
      return work((line, submit) => record(expected.scope, line, submit),
        (pack, open) => recordPack(expected.scope, pack, open));
    });
  }
  return { load, save, check, withCurrent, history };
}
