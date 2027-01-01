import { expect, it, vi } from 'vitest';
import { makeRoutine } from '../../src/fc27/routine.js';
import { previewRoutine, chooseSupply, remainingBudget, routineSupply, dailySupplyRow } from '../../src/fc27/routine-planner.js';
import { projectRoutinePacks } from '../../src/adapters/ea/fc27-routine-read.js';

const config = makeRoutine('account');
const row = (i, endTime = 0) => ({ task: config.tasks[i], set: { id: i+1, endTime }, child: { id: i+10 }, status: 'ready', count: 1 });
const item = { id: 5, definitionId: 20, rating: 64, pile: 'club' };
it('reserves one physical card once, respects nearer expiry and does not rely on future rewards', async () => {
  const solve = vi.fn(async (_row, { used }) => used.has(5) ? { reason: 'SHORT' } : { items: [item] });
  const result = await previewRoutine({ config, rows: [row(3), row(4, 2012345678)], solve });
  expect(result.lines.map(l => [l.taskId, l.category])).toEqual([['3of10','direct'], ['82x10','blocked']]);
  expect(result.used).toBe(1);
  expect(result.value).toBeNull();
  expect(result.coins).toBe(0);
  expect(solve).toHaveBeenCalledTimes(2);
});
it('will not accept duplicate items, an unapproved order or spend in leftovers', async () => {
  const solve = async r => r.task.id === '1of4' ? { items: [], purchases: [{ definitionId: 55, price: 250 }] } : { items: [item,item] };
  const result = await previewRoutine({ config, rows: [row(0), row(6)], solve });
  expect(result.lines.every(l => l.category === 'blocked')).toBe(true);
  expect(result.used).toBe(0);
});
it('compares supply by additional coins or material value, counts in-flight spend and other reserves once', () => {
  const options = [{ kind: 'craft', coins: 8000, value: 6000 }, { kind: 'market', coins: 11000, value: 0 }];
  expect(chooseSupply(options,'coins',12000).kind).toBe('craft');
  expect(chooseSupply(options,'value',12000).kind).toBe('market');
  const t = { ...row(3).task, budget: 15000, maxItems: 5 };
  expect(remainingBudget(config, t).coins).toBe(0);
  expect(remainingBudget({ ...config, allowMarket:true, budget:50000 }, t,
    { spent:6000, reserved:30000, taskSpent:6000, items:1 })).toEqual({ coins:9000, items:4 });
});
it('selects only owned card packs by id, never a store offer or a same-name pack', () => {
  const pack = { id: 4, name: '79+', untradeable:true, packType:'CARDPACK', quantity:3, displayGroup:{value:'mypacks'} };
  expect(projectRoutinePacks({ purchase:[pack, {...pack,id:5}, {...pack,displayGroup:{value:'packs'}}] })
    .map(p => [p.id,p.quantity])).toEqual([[4,3],[5,3]]);
  expect(() => projectRoutinePacks({ purchase:[pack, {...pack, untradeable:false}] })).toThrow();
});
it('allocates a whitelisted pack at most once, and only on real shortage', async () => {
  const setup = { ...config, packs: [{id:4,limit:1}] };
  const rows = [row(0),row(1),row(2)].map(r => ({ ...r, task:{...r.task, packs:'need'} }));
  rows[0].set.rewards = [{type:'pack',value:4,count:1}];
  const outcome = await previewRoutine({config:setup, rows, packs:[{id:4,quantity:5}],
    solve: async r => r.task.id === 'bronze' ? {items:[item]} : {reason:'SHORT',shortage:true} });
  expect(outcome.lines.map(l => l.category)).toEqual(['direct','pack','blocked']);
  expect(outcome.lines[1]).toMatchObject({mixed:true,pack:{id:4,limit:1}});
});
it('keeps otherwise usable cards in reserve while a higher priority shortage pauses the run', async () => {
  const first = row(0);
  const solve = vi.fn(async () => ({reason:'SHORT', shortage:true}));
  const result = await previewRoutine({ config, rows:[{...first,task:{...first.task,shortage:'pause'}}, row(1)], solve });
  expect(solve).toHaveBeenCalledTimes(1);
  expect(result.lines[1].reason).toBe('PAUSED');
});
it('derives one supply from the current EA child, not from a fixed 15000 or a similarly named set', async () => {
  const set = { id:94,name:'83+ TOTW 1–15 Upgrade',challengesCount:1,timesCompleted:0,repeatabilityMode:'UNLIMITED',
    startTime:0,endTime:0,rewards:[{type:'pack',value:155,count:1}] };
  const child = {id:34,setId:94,name:set.name,status:'IN_PROGRESS',score:17000,submitted:5000,remainingScore:12000,rewards:[]};
  const children = vi.fn(async () => [child]);
  const parent = {...row(3).task,totw:'compare'};
  const result = await dailySupplyRow(parent,{sets:[set],children});
  expect(result).toMatchObject({status:'ready',count:1,child:{remainingScore:12000}});
  expect(await dailySupplyRow(parent,{sets:[set,{...set,id:99}],children})).toBeNull();
  expect(await dailySupplyRow(parent,{sets:[{...set,name:'83+ Player Pick'}],children})).toBeNull();
  expect(children).toHaveBeenCalledTimes(1);
});
it('costs only one TOTW dependency and checks reservations and parent limits before comparing it', () => {
  const input = {craft:{items:[{...item,price:6000}],purchases:[{definitionId:33,price:8000}],points:'15000 / 15000'},
    market:{price:11000},budget:{coins:15000,items:1},used:new Set(), objective:'coins'};
  expect(routineSupply(input).choice).toBe('craft');
  expect(routineSupply({...input,objective:'value'}).choice).toBe('market');
  expect(routineSupply({...input,used:new Set([5])}).choice).toBe('market');
  expect(routineSupply({...input,budget:{coins:7000,items:1}}).choice).toBeNull();
  expect(routineSupply({...input,craft:null,market:{price:9000,items:2,cost:12000}}).choice).toBeNull();
});
it('replans 82x10 with actual arrivals, provisions one TOTW only on the third round and protects its materials', async () => {
  const profile = { ...config,allowMarket:true,budget:11000 };
  const parent = row(3);
  parent.task = { ...parent.task,totw:'compare',budget:11000,maxItems:2 };
  const inventory = [{...item,id:31,definitionId:1001,price:9000}];
  const quoted = vi.fn(({used,budget}) => routineSupply({used,budget,objective:'coins',
    craft:{items:[{...item,price:6000}],purchases:[{definitionId:33,price:8000}],points:'15000 / 15000'},
    market:{definitionId:34,price:11000}}));
  const later = row(6);
  const solve = (task,state) => {
    if (task === later) return {items:[item]};
    const totw = inventory.find(c=>!state.used.has(c.id));
    if (totw) return {items:[totw]};
    return {shortage:true,totw:true,reason:'FC27_PUZZLE_TOTW_REQUIRED',supply:quoted(state)};
  };
  const preview = (...rows)=>previewRoutine({config:profile,rows,solve});
  expect((await preview(parent)).lines[0].cards[0].id).toBe(31);
  // Only a real receipt followed by a new inventory read can supply this card.
  inventory.splice(0,1,{...item,id:32,definitionId:1002,price:9500});
  expect((await preview(parent)).lines[0].cards[0].id).toBe(32);
  expect(quoted).not.toHaveBeenCalled();
  inventory.pop();
  const result = await preview(parent,later);
  expect(quoted).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({used:1,coins:8000,value:6000,lines:[
    {category:'supply',supply:{choice:'craft'}},{category:'blocked',reason:'ITEM_CONFLICT'}]});
});
it('blocks an unknown-price manufacture under the value objective and rejects disabled market orders', () => {
  const options = {craft:{items:[item]},market:{definitionId:35,price:11000},budget:{coins:0,items:0},used:new Set()};
  expect(routineSupply({...options,objective:'value'}).choice).toBeNull();
  expect(routineSupply({...options,objective:'coins'}).choice).toBe('craft');
  expect(routineSupply({...options,objective:'value',budget:{coins:11000,items:1}}).choice).toBe('market');
});
