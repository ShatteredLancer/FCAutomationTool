import { bindRoutineTask, addRoutineTask, reorderRoutineTask, restoreRoutine, routineRows } from '../../fc27/routine.js';
import { describeCatalogRewards, describeCatalogRule } from '../../fc27/sbc-presentation.js';
import { lowDailyQueue, runDailyQueue } from '../../fc27/routine-run.js';

const statuses = { missing: '未找到对应 SBC', expired: '已过期', future: '未开始', unknown: '进度待核实',
  details: '未读取要求', ambiguous: '存在同名题', changed: '要求或奖励有变化', choose: '需选择子题',
  duplicate: '重复任务', milestone: '活动累计进度未知，请改指定次数', limit: '不限次，请设本轮上限',
  cached: '仅页面缓存可见，请刷新目录核实', unavailable: '子题读取失败，请稍后刷新',
  done: '已完成', ready: '可规划' };
const targets = { allRemaining: '全部剩余', fixedCount: '本轮指定次数', milestone: '累计目标', leftovers: '余料上限' };
const timings = {keep:'不开包', each:'每次提交后开包', end:'本轮全部完成后统一开包'};
const timingHints = { keep:'奖励保留在我的包，按现有库存规划。',
  each:'每次开包入库后，再用最新库存选下一阵。', end:'本轮只使用现有库存，全部提交成功后逐包入库。暂停、停止或失败时不提前开包。' };
const packNotice = '只开本轮新奖励，球员进 Club，可存的不可交易重复卡进 Storage。同类旧包或无法入库时停止。';
const errors = { ROUTINE_INVALID: '配置无效，请核对数值与范围', ROUTINE_DUPLICATE: '该挑战已在清单内',
  ROUTINE_LOCK: '无法取得配置锁', ROUTINE_CHANGED: '账号或配置已变更，请重新加载',
  ROUTINE_REPORT: '本地报告写入异常，请核对未决记录与 EA 进度',
  ROUTINE_CATALOG_EMPTY: 'EA 目录为空，请进入 SBC 后重试',
  FC27_APPROVAL_EXPIRED: '预览已过期，请重新计算',
  FC27_RECOVERY_REQUIRED: '上次提交尚未确认，请先核对未决记录',
  FC27_PUZZLE_EXISTING_SQUAD_BLOCKED: '已有阵容，未覆盖，请先在 EA 检查',
  FC27_EXACT_ITEMS_CHANGED: '库存已变化，请重新预览',
  FC27_DAILY_SET_CHANGED: '规则、进度或保护已变化，请重新预览',
  FC27_DAILY_SLOT_MISMATCH: '实际卡位与所选数量不符，未保存阵容',
  SAFE_MATERIAL_SHORTAGE:'合规库存不足，请重新预览',
  ROUTINE_REWARD_MIXED:'有同类型旧包或数量变化，无法区分本轮奖励，请在 EA 核对我的包',
  FC27_DAILY_REWARD_MIXED:'已有同类包或包数量变化，本次未提交。请处理旧包，或选择「不开包」后重新预览',
  ROUTINE_REWARD_ITEMS:'已开包，入库未核实。请在 EA 检查未分配物品，再重新预览',
  ROUTINE_REWARD_DUPLICATE:'重复卡无法确认入库或 Storage 已满，请先处理未分配物品',
  ROUTINE_PACK_READ:'无法核实奖励包，请检查 EA 我的包',
  ROUTINE_PACK_UNKNOWN:'开包结果或包数量待核实，请检查 EA 我的包和未分配物品，不会重开',
  ROUTINE_PACK_WARNING:'奖励已入库，但 EA 返回异常，请核对后重新预览',
  FC27_DAILY_START_UNCONFIRMED: '开始挑战结果未确认，未保存阵容。请核对 EA 后重新预览',
  FC27_DAILY_START_BLOCKED: '暂不能开始，请先检查未分配物品',
  ROUTINE_COOLDOWN: 'EA 请求过于频繁 (429)，已停止读取，请至少等 1 分钟后再手动刷新',
  FC27_UNASSIGNED_NOT_CLEAR: '请先处理未分配物品' };
const reason = error => errors[error?.message] ?? (/^(FC27|ROUTINE)_[A-Z0-9_]+$/.test(error?.message)
  ? error.message : '读取失败，请检查登录并重试');

export function mountRoutine({ document, parent, service }) {
  if (!service) return { setActive() {} };
  const { store } = service;
  let config, catalog, details = {}, generation = 0, busy = false, editor = null, packs = [], preview = null;
  let submitting = false, stopRequested = false, recovery = null, paused = null, pauseRequested = false;
  let history = [], retryAt = 0;
  const el = (tag, text = '', className = '') => {
    const node = document.createElement(tag);
    node.className = className; node.textContent = text;
    return node;
  };
  const bar = (...nodes) => {
    const box = el('div', '', 'daily-bar');
    box.append(...nodes);
    return box;
  };
  const style = el('style', `
    #page-routine{overflow-wrap:anywhere}
    #page-routine .daily-bar{display:flex;align-items:center;gap:7px;flex-wrap:wrap}
    #page-routine .daily-bar>*{min-width:0}
    #page-routine .daily-title{flex:1 1 190px}
    #page-routine :is(button,input,select){min-height:34px;padding:5px 9px}
    #page-routine input[type=checkbox]{width:17px;min-height:17px;margin:0;accent-color:#9df3d5}
    #page-routine label{display:flex;align-items:center;gap:6px;margin:0}
    #page-routine input[type=number]{width:98px}
    #page-routine select{width:auto;min-width:0}
    #page-routine small{margin:2px 0 0}
    #page-routine .daily-row{padding:10px 0;border-bottom:1px solid #394955}
    #page-routine .card{margin:10px 0;padding:12px}
    #page-routine .daily-form{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:12px;margin:12px 0}
    #page-routine .daily-form label{justify-content:space-between}
    #page-routine output{display:block;color:#e7dbad;margin:10px 0}
    #page-routine .daily-picker{max-height:260px;overflow:auto;display:grid;gap:4px;margin-top:10px}
    #page-routine .daily-picker button{text-align:left}
  `);
  const body = el('div'), status = el('output'), cancel = el('button', '取消读取');
  status.setAttribute('aria-live', 'polite');
  cancel.hidden = true;
  const pause = el('button', '本次结束后暂停');
  pause.hidden = true;
  pause.onclick = event => {
    if (event.isTrusted && submitting) {
      pauseRequested = true;
      status.textContent = '已请求暂停，等待当前回执…';
    }
  };
  parent.replaceChildren(style, status, pause, cancel, body);

  const button = (title, act, disabled = false, primary = false) => {
    const b = el('button', title, primary ? 'primary' : '');
    b.disabled = disabled;
    b.onclick = e => { if (e.isTrusted && !busy) void run(act); };
    return b;
  };
  const field = (title, obj, prop, choices, max, min = 0) => {
    const label = el('label', title);
    const input = el(choices ? 'select' : 'input');
    if (choices) {
      for (const [key, text] of Object.entries(choices)) {
        const opt = el('option', text); opt.value = key; input.append(opt);
      }
      input.value = String(obj[prop]);
    } else if (typeof obj[prop] === 'boolean') {
      input.type = 'checkbox'; input.checked = obj[prop];
    } else {
      input.type = 'number'; input.min = min; input.max = max; input.value = obj[prop];
    }
    input.onchange = () => {
      obj[prop] = choices ? (typeof obj[prop] === 'number' ? Number(input.value) : input.value)
        : input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    };
    label.append(input);
    return label;
  };
  const rows = () => routineRows(config, catalog?.sets ?? [], details);
  const present = (set, c) => [
    c.score ? '积分 ' + (c.submitted ?? '?') + ' / ' + c.score : '普通 SBC',
    ...c.requirements.map(rule => { const r = describeCatalogRule(rule); return r.recognized ? r.label : r.raw; }),
    '奖励：' + describeCatalogRewards([...(set.rewards ?? []), ...c.rewards]),
  ].join(' · ');
  const cycle = s => !s ? '' : [
    s.repeatabilityMode === 'REFRESH' && s.refreshInterval ? '每 ' + (s.refreshInterval / 3600) + ' 小时' : s.repeatabilityMode,
    s.endTime ? new Date(s.endTime * 1000).toLocaleString() + ' 到期' : s.endTime === 0 ? '无到期时间' : '期限未知',
  ].join(' · ');
  const progress = s => !s ? '—' : (s.timesCompleted ?? '?') + ' / ' +
    (s.repeatabilityMode === 'UNLIMITED' ? '∞' : s.repeatabilityMode === 'NON_REPEATABLE' ? 1 : s.repeats ?? '?');
  async function run(action) {
    const token = ++generation;
    const check = () => {
      if (token !== generation) throw Error('ROUTINE_CANCELLED');
      if (config) store.check(config.scope);
    };
    busy = true; body.inert = true; status.textContent = '';
    try {
      check(); await action(check); check();
    } catch (error) {
      if (token === generation) {
        if (error.httpStatus === 429) retryAt = Date.now()+60000;
        status.textContent = error.httpStatus === 429 ? errors.ROUTINE_COOLDOWN :
          error.httpStatus === 401 ? 'EA 登录已失效，请重新登录后刷新' : reason(error);
        if (error?.message === 'ROUTINE_CHANGED') reset();
      }
    } finally {
      if (token === generation) {
        busy = false; body.inert = false; cancel.hidden = true;
        if (!config) body.replaceChildren(button('重新加载', load));
      }
    }
  }
  function reset() {
    config = catalog = preview = editor = recovery = paused = null;
    details = {}; packs = []; history = []; body.replaceChildren();
  }
  async function updateHistory(check) {
    try { history = await store.history(); } catch { history = null; }
    check();
  }
  async function load(check) {
    const data = await store.load();
    check(); config = data; await updateHistory(check); render();
  }
  async function save(data, check, message = '清单已保存') {
    const saved = await store.save(data);
    check(); config = saved; editor = preview = paused = null;
    status.textContent = message;
    render();
  }

  async function refresh(check) {
    if (Date.now()<retryAt) throw Error('ROUTINE_COOLDOWN');
    status.textContent = '正在读取 EA 目录…';
    cancel.hidden = false;
    preview = editor = recovery = paused = null;
    catalog = null; details = {};
    render();
    const scope = config.scope;
    const current = () => { try { check(); store.check(scope); return true; } catch { return false; } };
    const opened = await service.catalog(current);
    check(); catalog = opened; render();
    const targets = [...new Set(rows().filter(r => r.task.enabled && r.set && r.status === 'details').map(r => r.set.id))];
    for (const [i, id] of targets.entries()) {
      check(); status.textContent = '正在读取要求 ' + (i+1) + ' / ' + targets.length;
      try {
        const children = await opened.children(id);
        check(); details[id] = children;
      } catch (error) {
        check();
        // One unavailable challenge must not discard other usable tasks.
        // Stop the scan on session/traffic errors or unknown failures.
        if (![404,426,512,521].includes(error.httpStatus)) { render(); throw error; }
        details[id] = {failed:error.httpStatus};
      }
    }
    cancel.hidden = true;
    const ready = rows().filter(r => r.status === 'ready' && r.task.enabled);
    const tasks = config.tasks.map(t => {
      const row = ready.find(r => r.task === t);
      return row ? bindRoutineTask(t, row.set, row.child) : t;
    });
    const cached = catalog.sets.filter(s=>s.cachedOnly).length;
    const failed = Object.values(details).filter(v=>v.failed).length;
    const message = '目录 ' + (catalog.sets.length-cached) + ' 项 · 可规划 ' + ready.length + ' 项' +
      (failed ? ' · 读取失败 ' + failed + ' 项' : '') + (cached ? ' · 仅缓存 ' + cached + ' 项' : '');
    if (JSON.stringify(tasks) !== JSON.stringify(config.tasks)) return save({ ...config, tasks }, check, message);
    render(); status.textContent = message;
  }
  function picker() {
    const search = el('input'), list = el('div', '', 'daily-picker'), panel = el('div', '', 'card');
    search.type = 'search'; search.placeholder = '搜索名称或 Set ID';
    const update = () => {
      const query = search.value.trim().toLowerCase();
      list.replaceChildren();
      const matches = catalog.sets.filter(s => s.name.toLowerCase().includes(query) || String(s.id) === query);
      if (!matches.length) list.append(el('small', '没有匹配的 SBC'));
      for (const set of matches.slice(0, 30)) {
        if (set.cachedOnly) { list.append(el('small', set.name + ' · 仅缓存，暂不可添加')); continue; }
        const b = button(set.name, async check => {
          if (Date.now()<retryAt) throw Error('ROUTINE_COOLDOWN');
          cancel.hidden = false;
          status.textContent = '正在读取挑战…';
          const known = Array.isArray(details[set.id]) ? details[set.id] : null;
          const fresh = known ? catalog : await service.catalog(() => { check(); return true; });
          const children = known ?? await fresh.children(set.id);
          const currentSet = fresh.sets.find(s => s.id === set.id);
          if (currentSet?.name !== set.name || currentSet.challengesCount !== set.challengesCount) throw Error('ROUTINE_SET_CHANGED');
          check(); details[set.id] = children;
          list.replaceChildren(el('strong', set.name + ' · ' + progress(set)), el('small', cycle(set)));
          status.textContent = '';
          for (const c of children) list.append(el('strong', c.name + ' #' + c.id), el('small', present(currentSet, c)),
            button('加入清单', guard => save(addRoutineTask(config, currentSet, c), guard)));
        });
        list.append(bar(b, el('small', '#' + set.id + ' · ' + progress(set))));
      }
      if (matches.length > 30) list.append(el('small', '仅显示前 30 项，请继续输入'));
    };
    search.oninput = update;
    panel.append(bar(search, button('关闭', closeEditor)), list);
    update(); return panel;
  }
  function closeEditor() { editor = null; render(); }

  function taskEditor(row, index) {
    const t = { ...row.task };
    const panel = el('div', '', 'card');
    const fields = el('div', '', 'daily-form');
    fields.append(field('目标', t, 'target', targets), field('次数 / 目标值', t, 'limit', null, 1000, 1),
      field('优先级', t, 'priority', {1:'优先', 2:'普通', 3:'靠后'}),
      field('优化', t, 'objective', {coins:'最低购卡额', value:'最低材料价值'}),
      field('允许补卡', t, 'market'), field('金币上限', t, 'budget', null, 1e9),
      field('最多购入', t, 'maxItems', null, 1000), field('缺周黑', t, 'totw', {skip:'暂缓', craft:'制作', market:'购买', compare:'比较'}),
      field('已选材料包', t, 'packs', {keep:'保留', need:'缺料时开', start:'开始时开'}),
      field('缺料', t, 'shortage', {skip:'暂缓本题', pause:'暂停整轮'}));
    const move = (amount, check) => {
      const updated = { ...config, tasks: config.tasks.map(x => x.id === t.id ? t : x) };
      return save(amount ? reorderRoutineTask(updated, t.id, amount) : updated, check);
    };
    panel.append(el('strong', cycle(row.set) || '请先刷新目录'));
    if (row.child) panel.append(el('small', present(row.set, row.child)));
    if (['changed','choose','ambiguous'].includes(row.status)) {
      for (const c of details[row.set?.id] ?? []) panel.append(el('small', present(row.set, c)),
        button('确认绑定 ' + c.name + ' #' + c.id, check => save(addRoutineTask(config, row.set, c, t.id), check)));
    }
    panel.append(fields, el('small', '全部剩余按 EA 当前额度计算。购卡需同时设置全局与任务额度，0 表示不购买。'),
      bar(button('保存', check => move(0, check), false, true), button('上移', check => move(-1, check), !index),
        button('下移', check => move(1, check), index === config.tasks.length - 1),
        button('删除任务', check => save({ ...config, tasks: config.tasks.filter(x => x.id !== t.id) }, check)),
        button('关闭', closeEditor)));
    return panel;
  }

  function render() {
    const heading = el('div', '', 'daily-title');
    heading.append(el('h2', '一键日常'), el('small', '按账号保存 · 预览不消耗卡片'));
    const refreshButton = button('刷新目录', refresh);
    refreshButton.dataset.dailyRefresh = 'true';
    body.replaceChildren(bar(heading, button('添加 SBC', async check => {
      if (!catalog) await refresh(check);
      check(); editor = 'add'; render();
    }), button('恢复默认', check => save(restoreRoutine(config), check)), refreshButton));
    if (editor === 'add') body.append(picker());
    rows().forEach((r, i) => {
      const t = r.task;
      const check = el('input');
      check.type = 'checkbox'; check.checked = t.enabled; check.setAttribute('aria-label', t.name);
      check.onchange = e => {
        if (!e.isTrusted || busy) return;
        const tasks = config.tasks.map(x => x === t ? { ...t, enabled: check.checked } : x);
        void run(guard => save({ ...config, tasks }, guard)).finally(() => { if (check.isConnected) check.checked = t.enabled; });
      };
      const name = el('div', '', 'daily-title');
      const subtitle = t.binding?.name && t.binding.name !== t.name ? ' / ' + t.binding.name : '';
      name.append(el('strong', t.name + subtitle), el('small', !t.enabled ? '已停用' : !catalog ? '待刷新目录' :
        statuses[r.status] + (r.httpStatus ? ' (' + r.httpStatus + ')' : '') + (r.count ? ' · 本轮 ' + r.count + ' 次' : '') +
        (r.child?.remainingScore ? ' · 差 ' + r.child.remainingScore + ' 分' : '')));
      const row = bar(check, name, el('span', progress(r.set), 'badge'), el('span', targets[t.target]),
        el('small', t.market && t.target !== 'leftovers' ? (config.allowMarket && config.budget && t.budget && t.maxItems ?
          '补卡 ≤ ' + t.budget : '补卡未开启') : '仅库存'),
        button('编辑', () => { editor = t.id; render(); }));
      row.dataset.dailyTask = t.id; row.classList.add('daily-row'); body.append(row);
      if (editor === t.id) body.append(taskEditor(r, i));
    });
    if (!config.tasks.length) body.append(el('p', '清单为空，可添加 SBC 或恢复默认。'));
    if (service.preview) renderPlanning();

  }

  function renderPlanning() {
    const panel = el('div', '', 'card');
    const settings = { ...config, packs: config.packs.map(p => ({ ...p })) };
    const timing = field('本轮奖励', settings, 'rewardTiming', timings);
    const select = timing.querySelector('select');
    select.dataset.dailyTiming = 'true';
    select.disabled = !!paused;
    const hint = el('small', timingHints[config.rewardTiming]);
    select.addEventListener('change', () => {
      hint.textContent = timingHints[settings.rewardTiming];
      if (preview) {
        preview = editor = null;
        panel.querySelector('[data-daily-plan]')?.remove();
      }
      status.textContent = '开包时机已变更，请保存设置或重新预览';
    });
    panel.append(bar(timing,hint));
    panel.append(bar(field('最高材料评分', settings, 'maxRating', null, 99, 1),
      field('允许估算补卡', settings, 'allowMarket'), field('全局预算', settings, 'budget', null, 1e9),
      button('选择材料包', async guard => {
        cancel.hidden = false;
        const stock = await service.packs(guard);
        guard(); packs = stock; editor = 'packs'; render();
      })));
    if (editor === 'packs') {
      const fields = el('div', '', 'daily-form');
      const inputs = packs.map(p => {
        const existing = settings.packs.find(x => x.id === p.id);
        const draft = { id: p.id, limit: Math.min(existing?.limit ?? 0, p.quantity) };
        fields.append(field(p.name + ' #' + p.id + ' · 共 ' + p.quantity, draft, 'limit', null, p.quantity));
        return draft;
      });
      panel.append(el('small', packs.length ? '本轮最多可用数量，填 0 保留。保存后按包 ID 记忆。' : '未找到可用的材料包'), fields);
      panel.append(button('保存包选择', check => save({ ...settings, packs: inputs.filter(p => p.limit !== 0) }, check)));
    }
    panel.append(el('small', 'Club + Storage · 遵循 FSU 保护 · 已选包型 ' + config.packs.length + ' · 估算不买卡或开包'),
      bar(button('保存设置', check => save(settings, check)),
        button('预览方案', async guard => {
          if (JSON.stringify(settings) !== JSON.stringify(config)) await save(settings, guard);
          await refresh(guard);
          guard(); cancel.hidden = false;
          status.textContent = '读取可用材料…';
          const result = await service.preview({ config, rows: rows(), catalog, check: guard,
            onProgress: (name,n,total) => { guard(); status.textContent = '规划 ' + name + ' ' + n + '/' + total; } });
          guard(); preview = result; render();
          status.textContent = '预览完成 · 按当前缓存估算，提交前需复核库存';
        }, false, true), button('取消计划', () => { preview = null; render(); }, !preview)));
    if (service.inspectRecovery) {
      panel.append(button('核对未决记录', async guard => {
        preview = recovery = null; render();
        const result = await service.inspectRecovery();
        guard();
        if (result.status === 'recoverable' && !result.kind) recovery = result;
        status.textContent = recovery ? 'SBC #' + result.setId + '：' +
          (result.outcome === 'completed' ? '已核实提交与奖励' : '已核实未提交，可能已保存阵容')
          : result.status === 'idle' ? '没有未决提交' : result.kind ? '请在原 SBC 页面核对该未决记录' : reason(Error(result.reason));
        render();
      }));
      if (recovery) panel.append(button('确认核对结果', async guard => {
        const result = await service.resolveRecovery();
        guard(); recovery = null; render();
        status.textContent = result.status === 'resolved' ? '已核对，请重新预览' : reason(Error(result.reason));
      }));
    }
    if (paused) panel.append(bar(el('span', '已暂停 · 已完成 ' + paused.completed + ' 次'),
      button('继续剩余任务', guard => startQueue(paused.queue, guard, paused, paused.next)),
      button('结束本轮', () => { paused = null; render(); })));
    if (preview) {
      const plan = el('div');
      plan.dataset.dailyPlan = 'true';
      report(plan,preview);
      panel.append(plan);
    }
    if (!history) panel.append(el('small', errors.ROUTINE_REPORT));
    else if (history.length) {
      const log = el('details');
      log.append(el('summary', '最近提交记录（' + history.length + '）'));
      for (const entry of history) {
        const outcome = entry.status === 'completed' ? '已提交 · 消耗 ' + entry.consumed + ' 张 · 获包 #' + entry.pack + ' × ' + entry.rewards +
          (entry.remaining == null ? '' : ' · 当时剩余 ' + entry.remaining + ' 次') : entry.status === 'pending' ? '当时未确认，请核对 EA 进度' : '未提交';
        const packs = (entry.opened ? ' · 已开 ' + entry.opened : '') +
          (entry.packPending ? ' · 开包待核实，请检查 EA' : entry.packReason ? ' · ' + reason(Error(entry.packReason)) : '');
        log.append(el('p', new Date(entry.at).toLocaleString() + ' · ' + entry.name + ' #' + entry.setId + '/' + entry.challengeId + ' · ' + outcome + packs));
      }
      panel.append(log);
    }
    body.append(panel);
  }
  async function startQueue(queue, guard, previous, next = [], single = false) {
    if (!previous && ((single ? editor !== queue[0] : editor !== 'queue') || !queue.every(l => preview?.lines.includes(l)))) return;
    preview = paused = editor = null; submitting = true; pauseRequested = stopRequested = false;
    cancel.textContent = '停止后续操作'; pause.hidden = single; cancel.hidden = false;
    render();
    const check = () => {
      guard(); if (stopRequested) throw Error('FC27_STOP_REQUESTED');
    };
    try {
      const run = await store.withCurrent(config, (record, recordPack) => runDailyQueue({
        queue, previous, next, single, timing:config.rewardTiming, check: guard,
        control: () => stopRequested ? 'stop' : pauseRequested ? 'pause' : null,
        progress: (name, done, total) => { status.textContent = name + ' · 正在核对 ' + (done+1) + '/' + total; },
        replan: service.replan && (step=>service.replan({config,step,check})),
        openReward: service.openReward && (pack=>recordPack(pack,()=>service.openReward({config,pack,check}))),
        submit: line => record(line, () => service.submit({ config, line, approved: true, check }))
      }));
      await updateHistory(guard);
      catalog = null; details = {};
      if (run.status === 'paused') paused = run;
      let message = '本轮已提交 ' + run.completed + ' 次 · 消耗 ' + run.consumed + ' 张 · 已开 ' + run.opened + ' 包 · ' +
        (run.uncertain ? '待核实 ' : '未开包 ') + (run.rewards.map(r => '#' + r.id + ' × ' + r.count).join('，') || '0') +
        (run.status === 'blocked' ? ' · ' + (run.submitted ? 'EA 已接收，' : '') + reason(Error(run.reason)) : '') +
        (run.recoveryRequired ? ' · 请先核对未决记录' : '') + (run.status === 'stopped' ? ' · 已停止' : '');
      if (single && run.status==='completed' && !stopRequested) {
        try { await refresh(guard); }
        catch { guard(); message += ' · 目录刷新失败，请手动刷新'; }
      }
      render(); status.textContent = message;
    } finally { submitting = false; pause.hidden = true; cancel.textContent = '取消读取'; }
  }
  function report(panel, result) {
    const categories = { direct: '库存可配', pack: '需开包', supply: '需补给', market: '需购卡', blocked: '无法执行', later:'开包后重算' };
    const reasons = { ITEM_CONFLICT:'库存重复', BUDGET:'超出预算或数量', NEXT_PREVIEW:'后续待重算', PAUSED:'前序缺料，已暂停',
      SAFE_MATERIAL_SHORTAGE:'合规库存不足',
      FC27_PUZZLE_TOTW_REQUIRED:'缺少合规 TOTW', FC27_IN_PROGRESS_PUZZLE_REQUIRED:'需先在 EA 开始此题',
      FC27_STREAMLINED_POOL_SHORTAGE:'积分材料不足', FC27_PUZZLE_NO_PLAN_FOUND:'未找到合规阵容' };
    const timing = config.rewardTiming;
    const notice = timings[timing] + '。' + (timing === 'keep' ? '' : packNotice);
    panel.append(el('p', (timing==='each'?'当前已选 ':'本轮预计使用 ') + result.used + ' 张 · 缓存估值 ' + (result.value ?? '未知') + ' · 已估待购 ' + result.coins + ' 金币'));
    const queue = lowDailyQueue(result.lines);
    const next = timing==='each' && service.replan ? result.next ?? [] : [];
    const canSubmit = service.submit && (timing==='keep' || service.openReward);
    const count = queue.length + next.length;
    if (canSubmit && queue.length && count > 1) {
      if (editor === 'queue') {
        const total = queue.reduce((n,l) => n + l.cards.length, 0) + next.reduce((n,l)=>n+l.tiers[0]+l.tiers[1],0);
        panel.append(el('p', '仅执行以下 ' + count + ' 次，按需开始并提交，只消耗 Club 不可交易普通铜银卡。' + notice + '确认后最多 10 分钟，暂停不延长。'),
          ...queue.map(l => el('small', l.name + '：' + l.cards.map(c => c.rating + ' #' + c.definitionId).join('，'))),
          ...next.map(l => el('small', l.name + '：入库后自动重选 ' + l.tiers[0] + ' 铜 + ' + l.tiers[1] + ' 银（≤74 分）')),
          bar(button((next.length?'确认最多消耗 ':'确认消耗 ') + total + ' 张', guard => startQueue(queue, guard, null, next), false, true), button('返回预览', closeEditor)));
      } else panel.append(button('一键执行铜银材料任务（' + count + ' 次）', () => { editor = 'queue'; render(); }));
    }
    for (const [key,label] of Object.entries(categories)) {
      const lines = result.lines.filter(l => l.category === key);
      if (key==='later' && !lines.length) continue;
      panel.append(el('strong', label + ' ' + lines.length + '　'));
      for (const l of lines) {
        const detail = l.cards?.map(c => c.rating + ' ' + c.pile + ' #' + c.definitionId + (c.tradeable ? ' 可交易' : '')).join('，');
        const note = key==='later' ? l.target + ' 次 · 待入库后重算' : l.pack ? '材料包 ' + l.pack.name + ' · 上限 ' + l.pack.limit
          : statuses[l.reason] ?? reasons[l.reason] ?? l.reason;
        const box = el('div', '', 'daily-row');
        box.append(el('span', l.name + ' · ' + (note || ('第 ' + (l.iteration+1) + ' 次 · 库存 ' + (l.cards?.length ?? 0) + ' 张'))));
        if (l.pack) box.append(el('small', l.mixed ? '前序奖励与旧包同类型，需人工核对来源。' : '请手动开包、处理重复卡后重新预览。'));
        if (detail && l.cards.length <= 11) box.append(el('small', detail));
        else if (detail) {
          const list = el('details');
          list.append(el('summary', '查看 ' + l.cards.length + ' 张材料'), el('small', detail));
          box.append(list);
        }
        if (l.points) box.append(el('small', '积分 ' + l.points));
        if (l.missing?.bronze || l.missing?.silver) box.append(el('small','还缺铜卡 ' + l.missing.bronze + ' · 银卡 ' + l.missing.silver));
        if (l.startRequired) box.append(el('small','待开始 · 确认后核实实际卡位，不符则停止。'));
        if (l.supply && key === 'supply') {
          const options = l.supply.options;
          if (l.supply.craftSet) box.append(el('small', l.supply.craftSet + ' · ' + (l.supply.points ?? '积分待核实')));
          for (const o of options) box.append(el('small', (o.kind === l.supply.choice ? '预留 · ' : '') +
            (o.kind === 'market' ? '直购周黑 #' + o.definitionId : '制作 · 库存 ' + o.items.length + ' 张') +
            ' · 补卡 ' + o.coins + ' 金币' + (o.requiredCoins ? ' · 完整补卡上限 ' + o.requiredCoins : '') +
            ' · 库存估值 ' + (o.value ?? '未知')));
          box.append(el('small', options.length ? '仅比较一张周黑的补给成本，获得后重算主阵。' :
            '当前没有可核实且符合限额的补给，请检查材料、评分限制和报价。'));
        }
        if (l.purchases?.length) box.append(el('small', '补卡：' + l.purchases.map(p => '#' + p.definitionId + ' × ' + p.price).join('，')));
        if (l.execution === 'traditional' && l.iteration === 0 && key === 'direct' && canSubmit) {
          if (editor === l) box.append(el('p', (l.startRequired ? '将开始挑战，核实卡位后' : '将') + '保存并提交此阵容一次，永久消耗以上 Club 卡片。只执行这一次，不买卡。' + notice),
            bar(button('确认消耗 ' + l.cards.length + ' 张', guard => startQueue([l], guard, null, [], true), false, true), button('返回预览', closeEditor)));
          else box.append(button('提交本次', () => { editor = l; render(); }));
        } else if (l.cards) box.append(el('small', l.iteration ? '完成上一轮后重新预览' : '仅估算，请在对应 SBC 页面操作'));
        panel.append(box);
      }
    }
    panel.append(el('small', '预览最多 40 次。缺料时显示下一步，未核价的缺口不计入已估金额。'));
  }
  function stopRead() {
    if (submitting) {
      stopRequested = true;
      status.textContent = '已请求停止，正在核对在途操作…';
      return;
    }
    generation++; cancel.hidden = true; body.inert = busy = false;
    preview = editor = null; status.textContent = '已取消读取';
    if (config) render();
  }
  cancel.onclick = e => { if (e.isTrusted) stopRead(); };
  return { setActive(active) {
    if (!active && submitting && !pause.hidden) pauseRequested = true;
    if (submitting || busy && cancel.hidden) return;
    if (paused && config && !busy) {
      try { store.check(config.scope); return; } catch { /* Discard stale preview on account change. */ }
    }
    if (busy) stopRead();
    reset(); status.textContent = '';
    if (active) void run(load);
  } };
}
