import { expect, it, vi } from 'vitest';
import { observedSet } from '../helpers/fc27-observed-set-runtime.js';
import { projectRoutineSet, projectRoutineChild } from '../../src/adapters/ea/fc27-routine-read.js';
import { makeRoutine, routineRows, bindRoutineTask, createRoutineStore, restoreRoutine } from '../../src/fc27/routine.js';

const now = 1800000000000;
const set = (fields = {}) => projectRoutineSet(observedSet(now, {
  name: 'Daily Bronze Upgrade', challengesCount: 1, repeats: 3, repeatRefreshInterval: 86400,
  timesCompleted: 13, timesCompletedInInterval: 1, ...fields
}));
const child = (fields = {}) => projectRoutineChild({
  setId: 31, id: 78, name: 'Daily Bronze Upgrade', type: 'NORMAL', status: 'IN_PROGRESS',
  eligibilityOperation: 'AND', eligibilityRequirements: [], awards: [{ type: 'pack', value: 8, count: 1, tradable: false }],
  ...fields
}, 31);
const rows = (config, sets, details = {}) => routineRows(config, sets, details, now);
it('recognizes the direct-to-challenge sets and explicit EA Player Pick titles without fuzzy matches', () => {
  const config = makeRoutine();
  const pick = set({ name:'3 of 10 80+ Gold Player Pick', hidden:true });
  const extra = set({ name:'1 of 4 80+ Gold Player Pick', hidden:true, repeatabilityMode:'UNLIMITED' });
  expect(rows(config, [pick], {31:[child()]})[4]).toMatchObject({status:'ready',count:2});
  expect(rows(config, [extra])[6].count).toBe(1);
  expect(rows(config, [pick, set({setId:45,name:config.tasks[4].name})])[4].status).toBe('ambiguous');
  expect(rows(config, [{...pick,name:'3 of 10 81+ Gold Player Pick'}])[4].status).toBe('missing');
  config.tasks[4] = bindRoutineTask(config.tasks[4],pick,child());
  expect(restoreRoutine(config).tasks).toHaveLength(7);
});
it('uses native cycle progress, never lifetime totals, and does not convert the expiry twice', () => {
  const config = makeRoutine();
  expect(config.tasks).toHaveLength(7);
  expect(rows(config, [set()])[0]).toMatchObject({ remaining: 2, count: 2, set: { endTime: now / 1000 + 3600 } });
  expect(rows(config, [set({ repeats: 2, repeatRefreshInterval: 259200 })])[0].remaining).toBe(1);
  expect(rows(config, [set({ timesCompletedInInterval: 3 })])[0].count).toBe(0);
  expect(rows(config, [set({ timesCompletedInInterval: 4 })])[0].remaining).toBeNull();
  expect(rows(config, [set({ repeatabilityMode: 'UNKNOWN' })])[0].remaining).toBeNull();
  expect(rows(config, [{ ...set(), endTime: now / 1000 }])[0].status).toBe('expired');
});
it('never guesses same-name versions or silently accepts new rules on a replacement', () => {
  const config = makeRoutine();
  const replacement = set({ setId: 44 });
  expect(rows(config, [set(), replacement])[0].status).toBe('ambiguous');
  config.tasks[0] = bindRoutineTask(config.tasks[0], set(), child());
  const next = child({ id: 80 });
  const moved = { ...next, setId: 44 };
  expect(rows(config, [replacement], { 44: [moved] })[0]).toMatchObject({ status: 'ready', count: 2 });
  const changed = { ...moved, rewards: [{ ...moved.rewards[0], value: 99 }] };
  expect(rows(config, [replacement], { 44: [changed] })[0].status).toBe('changed');
  expect(rows(config, [replacement], { 44: [moved, changed] })[0].status).not.toBe('ready');
});
it('does not turn a partial child, missing progress or an unlimited set into an infinite daily goal', () => {
  const config = makeRoutine();
  const multi = set({ challengesCount: 2 });
  const first = child({ scoreRequirement: 35000, submittedScore: 25000 });
  const other = child({ id: 79, name: 'Other', scoreRequirement: 35000, submittedScore: 0 });
  expect(rows(config, [multi], {31: [first, other]})[0].status).toBe('choose');
  config.tasks[0] = bindRoutineTask(config.tasks[0], multi, first);
  expect(rows(config, [multi], {31: [first, other]})[0].child).toMatchObject({ remainingScore: 10000 });
  expect(rows(config, [multi], {31: [first]})[0].status).not.toBe('ready');
  expect(rows(makeRoutine(), [set({ repeatabilityMode: 'UNLIMITED' })], {31:[child()]})[0].count).toBeNull();
});
it('keeps deletion, ordering, and budgets isolated; stale or corrupt local configurations never overwrite the stored plan', async () => {
  const memory = new Map();
  let current = 'accountA';
  const store = createRoutineStore({ get: k => memory.get(k), set: (k,v) => memory.set(k,v), scope: () => current,
    locks: { request: vi.fn((key, work) => work()) } });
  const first = await store.load();
  first.tasks.splice(1, 1);
  first.tasks.reverse();
  first.budget = 50000;
  const saved = await store.save(first);
  expect((await store.load()).tasks).toEqual(saved.tasks);
  expect(restoreRoutine(saved).tasks).toHaveLength(7);
  await expect(store.save(first)).rejects.toThrow(/CHANGED/);
  current = 'accountB';
  await expect(store.save(saved)).rejects.toThrow(/CHANGED/);
  expect((await store.load()).tasks).toHaveLength(7);
  current = 'accountA';
  memory.set([...memory.keys()][0], '{');
  await expect(store.load()).rejects.toThrow(/INVALID/);
});

it('holds one account lease, records receipts separately from old packs, never restores permissions', async () => {
  const db = new Map(), active = new Set();
  let account = 'club-A';
  const store = createRoutineStore({scope:()=>account, get:k=>db.get(k),set:(k,v)=>db.set(k,v),locks:{
    async request(k, opts, work) {
      if (active.has(k)) return work(null);
      active.add(k);
      try { return await work({name:k}); } finally { active.delete(k); }
    }}});
  const config = await store.load();
  const line = { name:'Daily Bronze Upgrade', taskId:'bronze', setId:1, challengeId:2, completed:1,
    cards:[{id:234}], rule:{repeats:3}, createdAt:12 };
  const attempt = async () => {
    await expect(store.withCurrent(config,vi.fn())).rejects.toThrow('LOCK');
    expect(await store.history()).toMatchObject([{status:'pending'}]);
    return {status:'completed',submitted:true,consumedCount:1,reward:{value:509,count:1},rewardCount:1};
  };
  await store.withCurrent(config, record=>record(line,attempt));
  const history = await store.history();
  expect(history).toMatchObject([{status:'completed',consumed:1,pack:509,rewards:1,remaining:1}]);
  expect(history[0]).not.toHaveProperty('cards');
  account = 'club-B';
  expect(await store.history()).toEqual([]);
  await expect(store.withCurrent(config,vi.fn())).rejects.toThrow('CHANGED');
});

it('migrates old hints without opening anything and saves the chosen timing per account', async()=>{
  const old=makeRoutine('alpha');
  delete old.rewardTiming;
  old.tasks[0].rewards='immediate';
  let data=JSON.stringify(old);
  const store=createRoutineStore({scope:()=> 'alpha',get:()=>data,set:(_k,v)=>{data=v;},
    locks:{request:(_key,work)=>work()}});
  const config=await store.load();
  expect(config.rewardTiming).toBe('keep');
  await store.save({...config,rewardTiming:'each'});
  expect((await store.load()).rewardTiming).toBe('each');
  await expect(store.save({...config,rewardTiming:'auto'})).rejects.toThrow('INVALID');
});
it('keeps custom children, rejects duplicates, and restores only missing templates', async () => {
  const { addRoutineTask } = await import('../../src/fc27/routine.js');
  const login = set({ name: 'Daily Login Upgrade' });
  const selected = child({ name: login.name });
  const config = addRoutineTask(makeRoutine(), login, selected);
  expect(config.tasks.at(-1)).toMatchObject({ market: false, limit: 1, target: 'fixedCount' });
  expect(() => addRoutineTask(config, login, selected)).toThrow('DUPLICATE');
  config.tasks.shift();
  expect(restoreRoutine(config).tasks).toHaveLength(8);
  expect(rows(config, [login], {31:[selected]}).at(-1)).toMatchObject({ count: 1, status: 'ready' });
});

it('separates activity progress from repeat count and caps leftovers', () => {
  const config = makeRoutine();
  const activity = set({ name: 'Winter Wild Cards Crafting Upgrade', repeatabilityMode: 'UNLIMITED' });
  const unused = set({ name: '1 of 4 80+ Upgrade', repeatabilityMode: 'UNLIMITED' });
  expect(rows(config, [activity])[5].status).toBe('milestone');
  expect(rows(config, [{ ...activity, milestoneCompleted: 99 }])[5].count).toBe(1);
  expect(rows(config, [unused])[6].count).toBe(1);
});
