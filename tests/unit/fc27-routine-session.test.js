import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { executionRuntime } from '../helpers/fc27-execution-runtime.js';
import { addRoutineTask, makeRoutine, routineRows } from '../../src/fc27/routine.js';
import { openRoutineCatalog } from '../../src/adapters/ea/fc27-routine-read.js';
import { previewDailyMaterials, readRoutinePacks, nextDailyMaterials } from '../../src/adapters/ea/fc27-routine-preview.js';
import { DAILY_REWARD_METHODS } from '../../src/adapters/ea/fc27-routine-reward.js';
import { FC27_STREAMLINED_STORAGE_HASH, FC27_STREAMLINED_STORAGE_QUERY_HASH } from '../../src/adapters/ea/fc27-streamlined-storage-read.js';
import { createFc27AcceptanceSession } from '../../src/adapters/browser/fc27-acceptance-session.js';
import { contextKey } from '../../src/fc27/prelaunch-contract.js';
import { readFc27Context } from '../../src/adapters/ea/fc27-local-read.js';
import { runDailyQueue } from '../../src/fc27/routine-run.js';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(1000000); });
afterEach(() => vi.useRealTimers());
async function settle(work) {
  const result = work.catch(e => ({ error:e }));
  await vi.runAllTimersAsync();
  const value = await result;
  if (value?.error) throw value.error;
  return value;
}
async function fixture(setup = () => {}) {
  const x = executionRuntime();
  const {root} = x, db = new Map();
  Object.assign(x.set, { hidden:true, repeatabilityMode:'REFRESH', repeats:3, timesCompleted:2, refreshInterval:86400 });
  setup(x);
  let serial = 0;
  root.crypto.randomUUID = () => 'synthetic-operation-' + ++serial;
  const opts = { root, liveEnabled:true, gmGetValue:(k,d) => db.get(k) ?? d, gmSetValue:(k,v) => db.set(k, structuredClone(v)),
    lockManager:{request: (name,_options,fn) => fn({name,mode:'exclusive'})} };
  root.services.SBC.repository.sets._collection[4].repeatabilityMode = 'REFRESH';
  root.services.SBC.repository.sets._collection[4].repeats = 3;
  root.services.SBC.repository.sets._collection[4].timesCompleted = x.set.timesCompleted;
  const catalog = await settle(openRoutineCatalog(root));
  const children = await settle(catalog.children(4));
  const bound = await settle(openRoutineCatalog(root));
  const config = addRoutineTask({ ...makeRoutine(contextKey(readFc27Context(root), 'daily')), tasks:[] }, bound.setFor(4), children[0]);
  if (x.state.timing) config.rewardTiming=x.state.timing;
  if (x.state.repeatDaily) Object.assign(config.tasks[0], { id:x.state.dailyStart ?? 'bronze', target:'allRemaining' });
  const rows = routineRows(config,catalog.sets,{4:children});
  const market = vi.fn();
  const preview = await settle(previewDailyMaterials(root, {config,rows,check:()=>{}}, { get:opts.gmGetValue, market }));
  expect(market).not.toHaveBeenCalled();
  expect(preview.lines[0], JSON.stringify(preview.lines[0])).toMatchObject({category:'direct'});
  const submit = (changes = {}) => settle(createFc27AcceptanceSession(opts).submitRoutine({
    config, line:preview.lines[0], approved:true, check:()=>{}, ...changes }));
  return { ...x, preview, submit, config, opts, writes: () => x.calls.filter(c => c.method === 'PUT') };
}
it('fresh catalogue → last daily attempt → exact reward increase → no repeated submit on stale preview', async () => {
  const x = await fixture();
  expect(await settle(readRoutinePacks(x.root,()=>{}))).toMatchObject([{id:509, quantity:3}]);
  expect(x.writes()).toHaveLength(0);
  expect(await x.submit()).toMatchObject({status:'completed', submitted:true});
  expect(x.state.packCount).toBe(4);
  expect(x.set.timesCompleted).toBe(3);
  expect((await x.submit()).status).toBe('blocked');
  expect(x.writes()).toHaveLength(2);
});
it('discovers Streamlined tasks through the native hub, never requests compensation or reuses the legacy subset',async()=>{
  const {root,set,state,calls} = executionRuntime();
  state.hubOnly=[{...set,id:302,name:'3 of 10 80+ Gold Player Pick',scoreRequirement:5000}];
  const catalog=await settle(openRoutineCatalog(root));
  expect(catalog.setFor(302)).toMatchObject({scoreRequirement:5000});
  expect(calls).toEqual([{kind:'hub',args:[]}]);
  root.services.SBC.sbcDAO.getHub=vi.fn();
  await expect(settle(openRoutineCatalog(root))).rejects.toThrow('FC27_CONTRACT_READ_METHOD_UNREVIEWED');
  expect(calls).toHaveLength(1);
});
it('does not proceed to pack instructions with unassigned rewards', async () => {
  const x = await fixture();
  x.state.unassigned = [{id:432}];
  await expect(settle(readRoutinePacks(x.root,()=>{},true))).rejects.toThrow('FC27_UNASSIGNED_NOT_CLEAR');
  expect(x.writes()).toHaveLength(0);
});
function startable({root,set,challenge,state}, gold = false) {
  root.SBCEligibilityKey.PLAYER_LEVEL = 17;
  state.dailyStart = gold ? 'gold' : 'bronze';
  state.filterClubQueries = state.repeatDaily = true;
  state.simpleBrickIndices = gold ? [4] : Array.from({length:10},(_,i)=>i+1);
  set.name = gold ? 'Daily Gold Upgrade' : 'Daily Bronze Upgrade';
  set.timesCompleted = gold ? 2 : 1;
  Object.assign(challenge,{name:set.name,status:'NOT_STARTED',type:'BRICK_CHALLENGE',
    eligibilityRequirements:(gold?[2,1]:[1]).map(tier=>({count:gold?5:1,scope:0,kvPairs:{_collection:{17:[tier]}}}))});
  if (gold) {
    state.playerFactsById = {};
    for (let i=1;i<=5;i++) {
      state.playerFactsById[i] = {_rating:70};
      root.repositories.Item.club.items._collection[i]._rating = 70;
    }
  }
}
it('reserves only the minimum before start, then checks the real ten-slot layout and five of each tier', async()=>{
  const x = await fixture(input=>startable(input,true));
  expect(x.preview.lines[0]).toMatchObject({startRequired:true,rule:{slots:null}});
  expect(x.preview.used).toBe(10);
  expect(x.calls.filter(c=>c.method==='POST' || c.kind==='squad')).toEqual([]);
  expect(await x.submit()).toMatchObject({status:'completed',submitted:true});
  expect(x.calls.filter(isStart)).toMatchObject([{retry:false,reauth:false}]);
  expect(x.writes()[0].body.players[4].itemData.id).toBe(0);
});
function isStart(c) { return c.method === 'POST' && c.url.endsWith('/sbs/challenge/16'); }

async function rewardFixture(timing, fault) {
  const x=await fixture(input=>{
    startable(input);
    const {root,state,hashes}=input;
    state.timing=timing;
    state.packCount=0;
    const repo = root.repositories.Item;
    if(timing==='each'){
      state.players=state.players.slice(0,1);
      for(let n=2;n<=11;n++)repo.club.items.remove(n);
    }
    Object.assign(root.ItemPile,{STORAGE:10,PURCHASED:6});
    const observable = reply=>({observe(_owner,fn){fn(this,reply);},unobserve(){}});
    repo.unassigned={_collection:[],reset(){this._collection=[];}};
    repo.setDirty=vi.fn();
    const storage=fault==='storage' || fault==='full';
    if(storage){
      state.rewardStorage=[];
      repo.getPileSize=()=>fault==='full'?0:100;
      state.playerFactsById={30:{utasPile:10},31:{utasPile:10}};
      root.UTHttpRequest.prototype.setUrlVariables=function(){this.urlVariables='?skuMode=FUT';};
      hashes.set(String(root.UTHttpRequest.prototype.setUrlVariables),FC27_STREAMLINED_STORAGE_QUERY_HASH);
    }
    root.repositories.Store={setDirty:vi.fn()};
    const methods={
      open(){throw Error('no service retry');},get(){throw Error('no purchase');},
      read(){return null;},
      unassigned(){
        const items=state.unassigned.map(d=>({...root.factories.Item.createItem(d),pile:6,
          duplicateId:storage?11:0,isDuplicate:()=>storage || fault==='duplicate',isStorable:()=>storage}));
        repo.unassigned._collection=items;
        return observable({success:true,status:200,response:{items}});
      },
      move(items,pile){
        for(const item of items){
          item.pile=pile;
          if(pile===10){
            state.rewardStorage.push({id:item.id,resourceId:item.definitionId});
            continue;
          }
          repo.club.items._collection[item.id]=item;
          state.players.push({id:item.id,resourceId:item.definitionId});
        }
        state.unassigned=[];repo.unassigned.reset();
        return observable({success:true,data:{itemIds:items.map(i=>i.id)}});
      }
    };
    for(const [key,hash] of DAILY_REWARD_METHODS)
      hashes.set(String(methods[key.split('.')[1]]).replace(/\r\n/g,'\n'),hash);
    root.services.Store={storeDao:{openPack:methods.open,getPack:methods.get}};
    root.services.Item=Object.assign(Object.create({move:methods.move}),{
      requestUnassignedItems:methods.unassigned,itemDao:{getUnassignedPile:methods.read,itemRepo:repo}});
    if(storage){
      const dao=root.services.Item.itemDao;
      dao.searchStorageItems=()=>false;dao.authDelegate={};
      hashes.set(String(dao.searchStorageItems),FC27_STREAMLINED_STORAGE_HASH);
    }
    let rewardId=30;
    state.openReward=()=>{
      state.packCount--;
      const id=rewardId++;
      state.unassigned=[{id,resourceId:storage?111:id+100}];
      if(fault==='lost')return null;
      return {success:!fault || storage,status:fault && !storage?500:200,response:{itemList:state.unassigned}};
    };
  });
  const {root,opts,config,preview}=x;
  const session=createFc27AcceptanceSession(opts);
  const check=()=>{};
  let lastPack;
  const run=()=>runDailyQueue({timing,check,queue:preview.lines.filter(l=>l.cards),next:preview.next,
    submit:line=>settle(session.submitRoutine({line,approved:true,check,config})),
    openReward:pack=>{lastPack=pack;return settle(session.openRoutineReward({config,pack,check}));},
    replan:step=>settle(nextDailyMaterials(root,{config,step,check},{get:opts.gmGetValue}))
  });
  return {...x,run,repeat:()=>settle(session.openRoutineReward({config,pack:lastPack,check})),
    opens:()=>x.calls.filter(c=>c.method==='POST' && c.url.endsWith('/purchased/items'))};
}
it.each(['each','end'])('full daily transaction with owned pack receipts, stable counts and inventory: %s',async timing=>{
  const x=await rewardFixture(timing);
  expect(x.preview.used).toBe(timing==='each'?1:2);
  const result=await x.run();
  expect(result).toMatchObject({status:'completed',opened:2,completed:2});
  expect(x.state.packCount).toBe(0);
  expect(x.state.players).toHaveLength(timing==='each'?1:11);
  if(timing==='each')expect(x.writes()[2].body.players[0].itemData.id).toBe(30);
  expect((await x.repeat()).status).toBe('blocked');
  expect(x.opens()).toHaveLength(2);
  for(const req of x.opens()){
    expect(req.body).toEqual({packId:509,usePreOrder:true,untradeable:true});
    expect(req).toMatchObject({retry:false,reauth:false});
  }
});
it.each(['lost','warning','duplicate'])('no second POST after %s pack response',async fault=>{
  const x=await rewardFixture('each',fault);
  expect(await x.run()).toMatchObject({status:'blocked',completed:1,opened:fault==='lost'?0:1});
  expect((await x.repeat()).status).toBe('blocked');
  expect(x.opens()).toHaveLength(1);
  expect(x.state.players).toHaveLength(fault==='warning'?1:0);
});
it('a same-type old pack blocks before saving, consuming or opening, not just after submission',async()=>{
  const x=await rewardFixture('each');
  x.state.packCount=1;
  expect(await x.run()).toMatchObject({status:'blocked',completed:0,reason:'FC27_DAILY_REWARD_MIXED'});
  expect(x.opens()).toHaveLength(0);
  expect(x.writes()).toHaveLength(0);
  expect(x.state.players).toHaveLength(1);
});
it('uses Storage only for confirmed duplicates with room, leaving the Club copy untouched',async()=>{
  const x=await rewardFixture('end','storage');
  expect(await x.run()).toMatchObject({status:'completed',opened:2});
  expect(x.state.rewardStorage.map(i=>i.id)).toEqual([30,31]);
  expect(x.state.players.some(p=>p.id===11)).toBe(true);
  const y=await rewardFixture('end','full');
  expect(await y.run()).toMatchObject({status:'blocked',opened:1,reason:'ROUTINE_REWARD_DUPLICATE'});
  expect(y.state.rewardStorage).toEqual([]);
  expect(y.state.unassigned).toHaveLength(1);
  expect(y.opens()).toHaveLength(1);
});
it('starts once per confirmed bronze round and never reuses the first player',async()=>{
  const x = await fixture(startable);
  const report = await runDailyQueue({queue:x.preview.lines,check:()=>{},submit:line=>x.submit({line})});
  expect(report).toMatchObject({status:'completed',completed:2,consumed:2});
  expect(x.calls.filter(isStart)).toHaveLength(2);
  expect(x.state.players).toHaveLength(9);
});
it('never saves, submits or retries after an uncertain start or a larger layout',async()=>{
  const x = await fixture(startable);
  x.state.startLost = true;
  expect((await x.submit()).status).toBe('blocked');
  expect(x.calls.filter(isStart)).toHaveLength(1);
  expect(x.writes()).toHaveLength(0);
  const changed = await fixture(startable);
  changed.state.simpleBrickIndices = [2,3];
  expect((await changed.submit()).status).toBe('blocked');
  expect(changed.writes()).toHaveLength(0);
});
it('rechecks the rules, expiry and card before starting',async()=>{
  const x = await fixture(startable);
  x.challenge.eligibilityRequirements[0].count++;
  expect((await x.submit()).status).toBe('blocked');
  expect(x.calls.filter(isStart)).toHaveLength(0);
  const y = await fixture(startable);
  y.state.players.shift();
  expect((await y.submit()).status).toBe('blocked');
  expect(y.calls.filter(isStart)).toHaveLength(0);
  const z = await fixture(input=>{startable(input);input.set.endTime=7000;});
  z.set.endTime+=2;
  expect((await z.submit()).status).toBe('blocked');
  expect(z.calls.filter(isStart)).toHaveLength(0);
  z.set.endTime--;
  expect((await z.submit()).status).toBe('completed');
});
it('will not submit after a protection change', async () => {
  const x = await fixture();
  x.root.info.lock = [1];
  expect((await x.submit()).status).toBe('blocked');
  expect(x.writes()).toHaveLength(0);
});
it('rejects an ambiguous active set after preview even if the old ID is still present', async () => {
  const x = await fixture();
  x.state.otherSets = [{...x.set,id:7}];
  expect((await x.submit()).status).toBe('blocked');
  expect(x.writes()).toHaveLength(0);
});
it('checks two daily attempts through the real transaction provider and accounts for both packs', async () => {
  const x = await fixture(({ state, set }) => {
    set.timesCompleted = 1;
    state.repeatDaily = state.filterClubQueries = true;
    state.simpleBrickIndices = Array.from({length:10}, (_,i) => i+1);
  });
  expect(x.preview.used).toBe(2);
  const report = await runDailyQueue({queue:x.preview.lines,check:()=>{},submit:line => x.submit({line})});
  expect(report, JSON.stringify(report)).toMatchObject({status:'completed',completed:2,consumed:2,rewards:[{id:509,count:2}]});
  expect(x.set.timesCompleted).toBe(3);
  expect(x.state.players).toHaveLength(9);
  expect(x.writes()).toHaveLength(4);
});
it('rejects changed rewards and stale authorizations before saving a squad', async () => {
  const x = await fixture();
  expect((await x.submit({approved:false})).status).toBe('blocked');
  x.set.awards[0].value++;
  expect((await x.submit()).status).toBe('blocked');
  expect(x.writes()).toHaveLength(0);
});
it('does not replay an uncertain save after reloading', async () => {
  const x = await fixture();
  x.state.saveResponseLost = true;
  expect(await x.submit()).toMatchObject({status:'blocked', recoveryRequired:true});
  expect((await x.submit()).status).toBe('blocked');
  expect(x.writes()).toHaveLength(1);
});
it('supports a simple single-card layout and never fills the locked slots', async () => {
  const x = await fixture(({state}) => {
    state.filterClubQueries = true;
    state.simpleBrickIndices = Array.from({length:10}, (_,i) => i+1);
  });
  expect(x.preview.used).toBe(1);
  expect(await x.submit()).toMatchObject({status:'completed', consumedCount:1});
  expect(x.state.saved.filter(p => p.itemData.id > 0)).toHaveLength(1);
});
it('does not overwrite a manual squad or issue a stale preview after the deadline', async () => {
  const x = await fixture();
  x.state.saved = Array.from({length:23}, (_,index) => ({ index, itemData:{id: index ? 0 : 1, dream:false} }));
  expect(await x.submit()).toMatchObject({status:'blocked',reason:'FC27_PUZZLE_EXISTING_SQUAD_BLOCKED', recoveryRequired:false});
  vi.advanceTimersByTime(121000);
  expect((await x.submit()).reason).toBe('FC27_APPROVAL_EXPIRED');
  expect(x.writes()).toHaveLength(0);
});
it('estimates only the remaining score of an individual child, without inventing execution batches', async () => {
  const { root, set, challenge, calls } = executionRuntime();
  for (const card of Object.values(root.repositories.Item.club.items._collection)) card.sbsScore = 20;
  Object.assign(challenge, { scoreRequirement: 35000, submittedScore: 34960, eligibilityRequirements: [] });
  set.scoreRequirement = 70000;
  const catalog = await settle(openRoutineCatalog(root));
  const children = await settle(catalog.children(4));
  const config = addRoutineTask({ ...makeRoutine(contextKey(readFc27Context(root),'daily')), tasks:[] }, catalog.setFor(4),children[0]);
  const rows = routineRows(config,catalog.sets,{4:children});
  const preview = await settle(previewDailyMaterials(root,{config,rows,check:()=>{}},{get:(_k,d)=>d}));
  expect(preview.lines[0]).toMatchObject({category:'direct',points:'40 / 40',execution:'estimate'});
  expect(preview.used).toBe(2);
  expect(calls.every(c => c.kind === 'hub' && !c.args.length || c.kind === 'challenges')).toBe(true);
  const {estimateStreamlinedCover} = await import('../../src/streamlined/planner.js');
  const stock = preview.lines[0].cards;
  const insufficient = await estimateStreamlinedCover({
    challenge:{mechanism:'streamlined',status:'NOT_STARTED',remainingScore:35000,targetScore:35000,submittedScore:0},
    inventory:stock,mode:'inventory',maxNodes:1,eligibility:{known:true,matches:()=>({status:'eligible'})},
    policy:{maxRating:82,storageFirst:true,onlyUntradeable:true,excludedLeagueIds:[],goldRange:[75,82],
      protectFsuLockedPlayers:true,protectActiveSquad:true,lockedItemIds:[],activeSquadItemIds:[]}
  });
  expect(insufficient).toMatchObject({reason:'FC27_STREAMLINED_POOL_SHORTAGE',score:40,nodes:0});
});
