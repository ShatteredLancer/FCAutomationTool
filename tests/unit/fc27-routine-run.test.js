import { expect, it, vi } from 'vitest';
import { lowDailyQueue, runDailyQueue } from '../../src/fc27/routine-run.js';

const line = n => ({ taskId:'bronze', setId:4, challengeId:16, completed:1, iteration:n, category:'direct',
  cards:[{id:n+1,definitionId:n+2,pile:'club',tradeable:false,rating:64}], purchases:[], createdAt:Date.now(),
  execution:'traditional', target:2, fingerprint:'bronze', rule:{progress:1,repeats:3} });
const rows = [line(0),line(1)];
const confirmed = {status:'completed',submitted:true,consumedCount:1,reward:{value:509,count:1},rewardCount:1};
function rewards(timing) {
  const events = [];
  let quantity = 0;
  const second = {...line(0), completed:2, cards:line(1).cards};
  return {events, options:{timing,check:()=>{},queue: timing==='each' ? rows.slice(0,1) : rows,
    next:timing==='each' ? [{...second,tiers:[1,0]}] : [],
    replan:async()=>{events.push('plan');return second;},
    submit: async row=>{events.push('submit'+row.cards[0].id);
      return {...confirmed,reward:{...confirmed.reward,tradable:false},rewardBaseline:quantity++};},
    openReward:async pack=>{events.push('open'+pack.quantity);quantity--;return {status:'settled',opened:true};}
  }};
}
it.each([['end',['submit1','submit2','open2','open1']],['each',['submit1','open1','plan','submit2','open1']]])(
  'uses the selected %s sequence and decrements the outstanding count', async (mode,expected)=>{
    const {events,options}=rewards(mode);
    expect(await runDailyQueue(options)).toMatchObject({status:'completed',opened:2,completed:2,rewards:[]});
    expect(events).toEqual(expected);
  });
it('holds the first reward on pause and settles it before resuming a rolling plan',async()=>{
  const {events,options}=rewards('each');
  const previous = await runDailyQueue({...options,control:()=>events.length?'pause':null});
  expect(events).toEqual(['submit1']);
  expect(previous.status).toBe('paused');
  await runDailyQueue({...options,previous});
  expect(events).toEqual(['submit1','open1','plan','submit2','open1']);
});
it('stopping during the last submission, a failed submission or an ambiguous baseline never triggers final opening',async()=>{
  for (const mode of ['stop','blocked','mixed']) {
    const {events,options}=rewards('end');
    const result = await runDailyQueue({...options,control:()=>mode==='stop' && events.length===2?'stop':null,
      submit:async row=>{
        const receipt=await options.submit(row);
        if(events.length===2 && mode==='blocked') return {status:'blocked'};
        if(mode==='mixed') receipt.rewardBaseline++;
        return receipt;
      }});
    expect(events).toEqual(['submit1','submit2']);
    expect(result.status).toBe(mode==='stop'?'stopped':'blocked');
  }
});
it('stops after a lost opening receipt and rejects substituted or previously consumed players',async()=>{
  for(const mode of ['timeout','used','tradeable','gold','changed']){
    const {events,options}=rewards('each');
    const result=await runDailyQueue({...options,
      openReward:mode==='timeout'?async()=>{throw Error();}:options.openReward,
      replan:async()=>{
        const second=await options.replan();
        if(mode==='changed')second.fingerprint='changed';
        if(mode==='used')second.cards=rows[0].cards;
        if(mode==='gold')second.cards[0].rating=75;
        if(mode==='tradeable')second.cards[0].tradeable=true;
        return second;
      }});
    expect(result).toMatchObject({status:'blocked',completed:1});
    expect(events.filter(e=>e.startsWith('submit'))).toHaveLength(1);
    if(mode==='timeout')expect(events).toEqual(['submit1']);
  }
});
it('executes only the approved bronze/silver inventory, with the counter advanced after each receipt', async () => {
  const submit = vi.fn(async () => confirmed);
  const queue = lowDailyQueue([...rows,{ ...line(0), taskId:'gold', cards:[{...line(0).cards[0],rating:82}]}]);
  const run = await runDailyQueue({queue,submit,check:()=>{}});
  expect(run).toMatchObject({status:'completed',consumed:2,completed:2,rewards:[{id:509,count:2}]});
  expect(submit.mock.calls.map(([l]) => [l.completed,l.rule.progress,l.cards[0].id])).toEqual([[1,1,1],[2,2,2]]);
  expect(rows[1].rule.progress).toBe(1);
});
it('pause during dispatch settles the first receipt and resuming never repeats it', async () => {
  let paused = false;
  const submit = vi.fn(async () => { paused = true; return confirmed; });
  const result = await runDailyQueue({queue:rows, submit,check:()=>{},control:()=>paused ? 'pause' : null});
  expect(result).toMatchObject({status:'paused',completed:1});
  expect(submit).toHaveBeenCalledTimes(1);
  const resumed = await runDailyQueue({queue:rows, submit,check:()=>{},previous:result});
  expect(resumed.completed).toBe(2);
  expect(submit.mock.calls[1][0].cards[0].id).toBe(2);
});
it('stops at an unresolved response and never sends the next squad', async () => {
  const submit = vi.fn(async () => ({status:'blocked',submitted:null,recoveryRequired:true}));
  const result = await runDailyQueue({queue:rows,submit,check:()=>{}});
  expect(result).toMatchObject({status:'blocked',completed:0,recoveryRequired:true});
  expect(submit).toHaveBeenCalledTimes(1);
});
it('checks the original preview once and never renews the queue deadline across pauses',async()=>{
  const queue = rows.map(r=>({...r, createdAt:100}));
  let clock = 200;
  const now = ()=>clock;
  const submit = vi.fn(async()=>{clock+=130000;return confirmed;});
  const options = {queue,submit,check:()=>{},now};
  expect((await runDailyQueue(options)).completed).toBe(2);
  expect((await runDailyQueue(options)).reason).toBe('FC27_APPROVAL_EXPIRED');
  clock=200;
  const previous = await runDailyQueue({...options,control:()=>clock>200?'pause':null});
  clock=600200;
  expect(await runDailyQueue({...options,previous})).toMatchObject({reason:'FC27_APPROVAL_EXPIRED',completed:1});
  expect(submit).toHaveBeenCalledTimes(3);
});
it('will not batch a repeated entity, tradeable, high rating, supply, later iteration or an estimate', () => {
  expect(lowDailyQueue([line(0),{...line(1),cards:line(0).cards}])).toEqual([]);
  for (const row of [{...line(0),execution:'estimate'},line(1),{...line(0),category:'pack'},
    ...[{tradeable:true},{rating:75},{pile:'storage'}].map(change => ({...line(0),cards:[{...line(0).cards[0],...change}]}))])
    expect(lowDailyQueue([row])).toEqual([]);
});
