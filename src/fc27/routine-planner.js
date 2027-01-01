import { routineRows } from './routine.js';

const amount = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => amount(value) && value > 0;
export function remainingBudget(config, task, { spent = 0, reserved = 0, taskSpent = 0, items = 0 } = {}) {
  const none = { coins: 0, items: 0 };
  if (!config.allowMarket || !task.market || task.target === 'leftovers'
      || ![config.budget, task.budget, task.maxItems, spent, reserved, taskSpent, items].every(amount)) return none;
  const coins = Math.min(config.budget - spent - reserved, task.budget - taskSpent);
  return coins > 0 && items < task.maxItems ? { coins, items: task.maxItems - items } : none;
}

export function chooseSupply(options, objective, cap) {
  return options.filter(o => amount(o.coins) && o.coins <= cap && (objective === 'coins' || amount(o.value)))
    .sort((a,b) => (objective === 'coins' ? a.coins - b.coins : 0)
      || a.coins + (a.value ?? Infinity) - b.coins - (b.value ?? Infinity) || a.coins - b.coins)[0] ?? null;
}

// This is discovery only. A title and a pack receipt cannot establish the
// rating or eligibility of the future player. Replan after actual delivery.
export async function dailySupplyRow(parent, catalog) {
  if (!catalog || !['craft','compare'].includes(parent.totw)) return null;
  const matches = catalog.sets.filter(s => /^(?:\d{2}\+\s+)?TOTW(?:\s+\d+\s*[-–—]\s*\d+)?\s+Upgrade$/i.test(s.name)
    && (!s.endTime || s.endTime * 1000 > Date.now()) && s.startTime * 1000 <= Date.now());
  if (matches.length !== 1 || matches[0].challengesCount !== 1) return null;
  const set = matches[0];
  const task = { ...parent, name:set.name, binding:null, target:'fixedCount', limit:1 };
  const config = {tasks:[task]};
  if (routineRows(config,matches)[0].status !== 'details') return null;
  const children = await catalog.children(set.id);
  const [row] = routineRows(config,matches,{[set.id]:children});
  if (row.status !== 'ready' || !positive(row.child.remainingScore)) return null;
  const rewards = [...set.rewards,...row.child.rewards];
  return rewards.length === 1 && rewards[0].type === 'pack' && positive(rewards[0].value)
    && rewards[0].count === 1 ? row : null;
}

export function routineSupply({craft, market, budget, used, objective}) {
  const options = [];
  const items = craft?.items ?? [], orders = craft?.purchases ?? [];
  if (craft && !craft.reason && !checkMaterials(items,orders,used,budget,true)) {
    options.push({kind:'craft',coins:orders.reduce((n,o)=>n+o.price,0),items,orders,
      value:items.every(i=>positive(i.price)) ? items.reduce((n,i)=>n+i.price,0) : null});
  }
  const marketCost = market?.cost ?? market?.price;
  const marketItems = market?.items ?? 1;
  // Compare only the marginal supply. Require the quoted parent squad to
  // fit as well; its other slots will be replanned after actual receipt.
  if (positive(market?.price) && positive(marketCost) && marketCost >= market.price
    && positive(marketItems) && marketItems <= budget.items && marketCost <= budget.coins)
    options.push({kind:'market',coins:market.price,value:0,definitionId:market.definitionId,requiredCoins:marketCost});
  const choice = chooseSupply(options,objective,budget.coins)?.kind ?? null;
  return {options,choice,points:craft?.points,reason:craft?.reason};
}

const date = row => row.set?.endTime || Infinity;
const rank = row => row.task.target === 'leftovers' ? 3 : row.task.target === 'milestone' ? 2 :
  ['bronze', 'silver', 'gold'].includes(row.task.id) ? 0 : 1;
export function orderedDailyRows(rows) {
  return rows.filter(r => r.task.enabled).sort((a,b) => rank(a) - rank(b)
    || a.task.priority - b.task.priority || date(a) - date(b));
}

export function packAllowances(config, packs) {
  return config.packs.flatMap(({ id, limit }) => {
    const pack = packs.find(p => p.id === id);
    if (!pack || !positive(pack.quantity) || !positive(limit)) return [];
    return [{ ...pack, limit: Math.min(pack.quantity, limit) }];
  });
}

function checkMaterials(items, purchases, used, budget, score) {
  if (!Array.isArray(items) || !Array.isArray(purchases) || !items.length && !purchases.length) return 'NO_PLAN';
  const local = new Set();
  for (const card of items) {
    if (!positive(card?.id) || !positive(card.definitionId) || !['club','storage'].includes(card.pile)
        || used.has(card.id) || local.has(card.id)) return 'ITEM_CONFLICT';
    local.add(card.id);
  }
  if (!score && new Set([...items, ...purchases].map(c => c.definitionId)).size !== items.length + purchases.length) return 'VERSION_CONFLICT';
  if (purchases.some(p => !positive(p?.definitionId) || !positive(p.price))) return 'MISSING_PRICE';
  if (purchases.length > budget.items || purchases.reduce((sum,p) => sum + p.price, 0) > budget.coins) return 'BUDGET';
  return null;
}

// Only allocate cards that exist in this snapshot. Reward-dependent steps
// become barriers: execution must read inventory again before proceeding.
export async function previewRoutine({ config, rows, solve, packs = [], reservedIds = [], check = () => {},
  onProgress = () => {}, now = Date.now, maxSteps = 40 }) {
  const used = new Set(reservedIds), lines = [], expectedRewards = new Set();
  const available = packAllowances(config, packs);
  let coins = 0, value = 0, steps = 0, unknown = false, paused = false, waitForReward = false;
  for (const row of orderedDailyRows(rows)) {
    check();

    const { task, set, child } = row;
    const base = { name: task.name, taskId: task.id, setId: set?.id, challengeId: child?.id,
      target: row.count, category: 'blocked' };
    if (row.status !== 'ready' || !positive(row.count)) {
      lines.push({ ...base, reason: row.status }); continue;
    }
    if (paused) { lines.push({ ...base, reason: 'PAUSED' }); continue; }
    if (waitForReward) { lines.push({ ...base, category:'later' }); continue; }
    let taskSpent = 0, items = 0;
    for (let n = 0; n < row.count; n++) {
      check();
      if (steps++ >= maxSteps || set.endTime && set.endTime * 1000 <= now()) {
        lines.push({ ...base, reason: steps > maxSteps ? 'NEXT_PREVIEW' : 'expired' }); break;
      }
      onProgress(task.name, n+1, row.count);
      const budget = remainingBudget(config, task, { spent: coins, taskSpent, items });
      const supply = task.packs === 'keep' ? null : available.find(p => p.limit > 0);
      if (supply && task.packs === 'start') {
        for (const pack of available.splice(0)) if (pack.limit) lines.push({ ...base, category: 'pack', pack,
          mixed:expectedRewards.has(pack.id) });
        break;
      }
      const result = await solve(row, { used: new Set(used), budget, iteration: n, check, supply });
      check();
      const cards = result.items ?? [], purchases = result.purchases ?? [];
      const reason = result.reason ?? checkMaterials(cards, purchases, used, budget, child.score);
      if (reason) {
        const shortage = result.shortage === true;
        const category = shortage && supply ? 'pack' : shortage && result.totw ?
          task.totw === 'skip' || task.totw === 'market' && !budget.coins ? 'blocked' : 'supply' :
          shortage && budget.coins ? 'market' : 'blocked';
        if (category === 'pack') supply.limit--;
        const route = category === 'supply' && result.supply?.options?.find(o => o.kind === result.supply.choice);
        if (route) {
          coins += route.coins;
          for (const item of route.items ?? []) used.add(item.id);
          if (route.value == null) unknown = true; else value += route.value;
        }
        if (shortage && task.shortage === 'pause') paused = true;
        lines.push({ ...base, category, reason, pack: category === 'pack' ? { ...supply, limit: 1 } : null,
          mixed:category === 'pack' && expectedRewards.has(supply.id),
          excluded: result.excluded, missing: result.missing, points: result.points, supply: result.supply, budget });
        break;
      }
      cards.forEach(c => used.add(c.id));
      for (const r of [...(set.rewards ?? []), ...(child.rewards ?? [])]) if (r.type === 'pack') expectedRewards.add(r.value);
      const cost = purchases.reduce((sum,p) => sum + p.price, 0);
      const estimate = cards.every(c => positive(c.price)) ? cards.reduce((sum,c) => sum + c.price, 0) : null;
      if (estimate === null) unknown = true; else value += estimate;
      coins += cost; taskSpent += cost; items += purchases.length;
      lines.push({ ...base, category: cost ? 'market' : 'direct', cards, purchases, coins: cost,
        value: estimate, points: result.points, excluded: result.excluded, iteration: n,
        fingerprint: row.fingerprint, completed: set.timesCompleted, expires: set.endTime,
        revision: config.revision, createdAt: now(), execution: result.execution ?? 'estimate', rule: result.rule,
        startRequired: result.startRequired === true });
      if (config.rewardTiming === 'each' && result.execution === 'traditional' && !cost) {
        waitForReward = true;
        if (n+1 < row.count) lines.push({ ...base, category:'later', target:row.count-n-1 });
        break;
      }
    }
  }
  return { lines, used: used.size - new Set(reservedIds).size, value: unknown ? null : value, coins };
}
