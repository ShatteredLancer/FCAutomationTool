import assert from 'node:assert/strict';
import { build } from 'esbuild';

export async function inspectRoutine(page) {
  const bundle = await build({ stdin: { contents:     "export * from './src/adapters/browser/fc27-routine-view.js'; export * from './src/fc27/routine.js'; export * from './src/adapters/browser/fc27-workbench-view.js';",
    resolveDir: process.cwd() }, write: false, format: 'iife', globalName: 'Daily', bundle: true });
  await page.setContent('<main></main>');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.evaluate(() => {
    const { document, Daily } = globalThis;
    const host = document.querySelector('main');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = Daily.fc27WorkbenchMarkup();
    host.dataset.navigationPage = 'true'; host.style.display = 'block';
    const db = new Map();
    globalThis.account = 'A';
    globalThis.reads = 0;
    globalThis.submits = 0;
    globalThis.silverError = null;
    globalThis.settleDaily = null;
    globalThis.sequence = [];
    let quantity=0;
    const selected = iteration => ({ name: 'Daily Bronze Upgrade', iteration,
      taskId:'bronze', setId:1, challengeId:5, execution:'traditional',
      completed:1, rule:{repeats:3}, purchases:[], createdAt:Date.now(),
      category: 'direct', cards: [{ id:1+iteration, rating: 62, pile: 'club', tradeable:false, definitionId: 200+iteration }] });
    const service = { store: Daily.createRoutineStore({ scope: () => globalThis.account,
      locks: { request: (_k, opts, f) => f ? f({}) : opts() }, get: k => db.get(k), set: (k,v) => db.set(k,v) }),
      submit: async ({check,approved,config}) => {
        check();
        if (!approved) throw Error('missing confirmation');
        globalThis.submits++;
        if (globalThis.hold) await new Promise(resolve => { globalThis.settleDaily = resolve; });
        globalThis.sequence.push('submit');
        return { status:'completed', submitted:true, consumedCount:1, rewardCount:1, rewardBaseline:config.rewardTiming==='keep'?0:quantity++,
          reward:{value:509,count:1,tradable:false} };
      },
      replan:async()=>{globalThis.sequence.push('plan');return {...selected(1),iteration:0,completed:2};},
      openReward:async()=>{globalThis.sequence.push('open');quantity--;return {status:'settled',opened:true};},
      preview: async ({check,config}) => {
        check();
        if(config.rewardTiming==='each')return {used:1,value:null,coins:0,lines:[selected(0)],
          next:[{...selected(1),completed:2,tiers:[1,0]}]};
        return { used: 2, value: null, coins: 0, lines: [0,1].map(selected) };
      },
      catalog: async () => {
        globalThis.reads++;
        const sets = ['Daily Bronze Upgrade', 'Daily Login Upgrade'].map((name,i) => ({ id: i+1, name,
          startTime: 0, endTime: 0, timesCompleted: 1, repeats: 3, repeatabilityMode: 'REFRESH', refreshInterval: 86400,
          rewards: [], challengesCount: 1 }));
        if (globalThis.silverError) {
          sets.push({...sets[0],id:3,name:'Daily Silver Upgrade'}, {...sets[0],id:4,name:'Daily Gold Upgrade'},
            {id:5,name:'3 of 10 80+ Gold Player Pick',cachedOnly:true});
        }
        return { sets, children: async id => {
          if (id===3 && globalThis.silverError) throw Object.assign(Error('FC27_CONTRACT_READ_UNCONFIRMED'),
            {httpStatus:globalThis.silverError});
          return [{ id: id+4, name: sets[id-1].name, setId: id,
            type: 'NORMAL', requirements: [], status: 'IN_PROGRESS', rewards: [] }];
        } };
      } };
    const view = Daily.mountRoutine({ document, parent: shadow.getElementById('page-routine'), service });
    Daily.bindFc27WorkbenchTabs(shadow, host, id => view.setActive(id === 'routine'));
  });
  const tab = page.locator('#tab-routine');
  const rows = page.locator('[data-daily-task]');
  const button = name => page.getByRole('button', { name, exact: true });
  await tab.click();
  await rows.nth(6).waitFor();
  assert.equal(await page.evaluate(() => globalThis.reads), 0);
  await button('刷新目录').click();
  await rows.first().getByText(/1\s*\/\s*3/).first().waitFor();
  await button('预览方案').click();
  await page.getByText(/62 club #200/).waitFor();
  await button('提交本次').click();
  await button('返回预览').click();
  assert.equal(await page.evaluate(() => globalThis.submits),0);
  await button('取消计划').click();
  assert.equal(await page.getByText(/62 club #200/).count(), 0);
  await button('预览方案').click();
  await button('提交本次').click();
  await button('确认消耗 1 张').click();
  await page.getByText(/已提交 1 次/).waitFor();
  assert.equal(await page.evaluate(() => globalThis.submits),1);
  assert.equal(await button('提交本次').count(),0);
  await button('预览方案').click();
  await button('一键执行铜银材料任务（2 次）').click();
  await page.evaluate(() => { globalThis.hold = true; });
  await button('确认消耗 2 张').click();
  await page.waitForFunction(() => !!globalThis.settleDaily);
  await page.locator('#tab-inventory').click();
  await page.evaluate(() => { globalThis.hold = false; globalThis.settleDaily(); });
  await tab.click();
  await button('继续剩余任务').click();
  await page.getByText(/本轮已提交 2 次/).waitFor();
  assert.equal(await page.evaluate(() => globalThis.submits),3);
  await page.getByText('最近提交记录（3）').waitFor();
  const timing = page.locator('[data-daily-timing]');
  assert.equal(await timing.inputValue(),'keep');
  for(const mode of ['each','end']) {
    await page.evaluate(()=>{globalThis.sequence=[];});
    await button('预览方案').click();
    await timing.selectOption(mode);
    assert.equal(await button('提交本次').count(),0);
    await button('预览方案').click();
    assert.equal(await timing.inputValue(),mode);
    await button('一键执行铜银材料任务（2 次）').click();
    await button(mode==='each'?'确认最多消耗 2 张':'确认消耗 2 张').click();
    await page.getByText(/本轮已提交 2 次.*已开 2 包/).waitFor();
    assert.deepEqual(await page.evaluate(()=>globalThis.sequence),mode==='each'?
      ['submit','open','plan','submit','open']:['submit','submit','open','open']);
  }
  await button('添加 SBC').click();
  await page.getByRole('searchbox').fill('login');
  await button('Daily Login Upgrade').click();
  await button('加入清单').click();
  await rows.nth(7).waitFor();
  await rows.first().getByRole('button', {name:'编辑'}).click();
  await button('删除任务').click();
  await rows.nth(7).waitFor({ state: 'detached' });
  const switchTo = async account => {
    await page.locator('#tab-inventory').click();
    await page.evaluate(a => { globalThis.account = a; }, account);
    await tab.click();
    await rows.nth(6).waitFor();
  };
  await switchTo('B');
  assert.equal(await timing.inputValue(),'keep');
  assert.match(await rows.first().innerText(), /Bronze/);
  await switchTo('A');
  assert.equal(await timing.inputValue(),'end');
  assert.match(await rows.last().innerText(), /Login/);
  await button('恢复默认').click();
  await rows.nth(7).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('#page-routine').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await page.evaluate(()=>{globalThis.silverError=521;});
  await button('刷新目录').click();
  await page.getByText(/子题读取失败.*521/).waitFor();
  await page.locator('[data-daily-task=gold]').getByText(/可规划/).waitFor();
  await page.locator('[data-daily-task="3of10"]').getByText(/仅页面缓存可见/).waitFor();
  await page.evaluate(()=>{globalThis.silverError=429;});
  await button('刷新目录').click();
  await page.getByText(/请求过于频繁/).waitFor();
  const reads = await page.evaluate(()=>globalThis.reads);
  await button('刷新目录').click();
  assert.equal(await page.evaluate(()=>globalThis.reads),reads);
  assert.equal(await page.evaluate(()=>globalThis.submits),7);
}
