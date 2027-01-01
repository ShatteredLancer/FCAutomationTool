import { normalizeStreamlinedProtectionFailure } from '../../streamlined/protection.js';
import { marketTrafficMessages } from '../../trading/market-traffic-messages.js';
import { renderStreamlinedExternalSelection } from './fc27-streamlined-external-view.js';
import { streamlinedPurchaseAudit, streamlinedTotalPurchaseSpent } from '../../streamlined/purchase-journal.js';
import { pendingStreamlinedReplacement } from '../../streamlined/plan.js';
import { STREAMLINED_MIN_BUY_PRICE } from '../../streamlined/contract.js';

const number = value => Number.isSafeInteger(value) ? value.toLocaleString('en-US') : '未知';
const safeReason = error => /^FC27_[A-Z0-9_]+$/.test(error?.message) ? error.message : 'FC27_STREAMLINED_UNAVAILABLE';

export function streamlinedPurchaseResumeMessage(result) {
  const record = result?.record, audit = streamlinedPurchaseAudit(record);
  if (result?.status !== 'recovered' || record?.completed === true || record?.inventoryReplanRequired || audit.pendingWriteCount !== 0
      || ![record?.budget, record?.spent, record?.submittedScore, record?.challenge?.targetScore,
        audit.contributedCount, audit.unconsumedPurchaseCount].every(Number.isSafeInteger)
      || record.submittedScore >= record.challenge.targetScore) return null;
  return `已恢复原购卡任务：已确认 ${number(audit.contributedCount)} 张、${number(record.submittedScore)} / ${number(record.challenge.targetScore)} 分；已购待处理 ${number(audit.unconsumedPurchaseCount)} 张。已花 ${number(streamlinedTotalPurchaseSpent(record))} 金币，原预算剩余 ${number(record.budget - record.spent)}。请点击“继续原方案购买并贡献”；原预算和单卡上限不变，已确认材料不会重复投入。${audit.excludedUnavailable ? `继续时会跳过已确认限价内无货的 ${number(audit.excludedUnavailable)} 个版本。` : ''}`;
}

export function streamlinedConfirmedContribution(result) {
  const value = result?.confirmation;
  if (value?.finalizationPending !== true || !Number.isSafeInteger(value.submittedScore) || value.submittedScore <= 0
      || !Number.isSafeInteger(value.targetScore) || value.targetScore <= 0) return null;
  return { submittedScore: value.submittedScore, targetScore: value.targetScore,
    message: `${value.submittedScore >= value.targetScore ? 'SBC 已完成' : '本批贡献已确认'}（${number(value.submittedScore)} / ${number(value.targetScore)} 分）。仅本地界面同步未完成，不代表贡献失败；不会重复投入。可刷新页面后核对并恢复。奖励是否领取请另行查看。` };
}

export function streamlinedMarketMessage(result) {
  const source = { futbin: 'FUTBIN', futgg: 'FUT.GG' }[result.quoteSource] ?? '所选来源';
  if (result.marketError === 'FC27_STREAMLINED_QUOTES_EXPIRED') {
    return `${source} 补卡报价在等待中到期，刷新后仍未取得完整有效报价。请重新生成方案；不会使用过期报价或自动切换来源。`;
  }
  if (/QUOTE|PRICE|REFERENCE/.test(String(result.marketError ?? ''))) {
    return `${source} 补卡报价读取失败，未生成方案。请检查该报价来源连接后重新生成。`;
  }
  return '市场候选未验证，未生成补卡方案。请检查候选目录连接（FUT.GG），或将材料范围切换为“仅库存”后重试。';
}

export function streamlinedRouteSummary(route) {
  const cap = route.groups.filter(group => group.source === 'market')
    .reduce((sum, group) => sum + group.quantity * Math.max(...group.items.map(item => item.purchaseMaxBuy ?? item.price)), 0);
  const total = route.materialValue == null ? null : route.purchaseCost + route.materialValue;
  return `总价值 ${number(total)} ◉ · 待购 ${number(route.purchaseCost)} · 上限 ${number(cap)} · ${number(route.score)} 分 · ${number(route.count)} 张（库存 ${route.inventoryCount} / 待购 ${route.marketCount}）· 至少 ${number(route.minBatches)} 批${route.repeatPurchaseCount ? ` · 重复购卡 ${route.repeatPurchaseCount}` : ''}`;
}

export function streamlinedPurchaseBudgetPreview(plan) {
  const base = (plan?.route?.groups ?? []).filter(group => group.source === 'market')
    .reduce((sum, group) => sum + group.quantity * Math.max(...group.items.map(item => item.purchaseMaxBuy ?? item.price)), 0);
  const reserve = Math.ceil(base * 15 / 100), budget = base + reserve;
  if (!Number.isSafeInteger(base) || base < 0 || !Number.isSafeInteger(budget)) throw Error('FC27_STREAMLINED_PURCHASE_BUDGET_UNVERIFIED');
  // A displayed proposal, not spending authority. The trusted execution click
  // passes the user's current input; existing journals keep their frozen budget.
  return { base, reserve, budget };
}

export function streamlinedInventoryPreview(plan, indices = null, record = null) {
  const market = plan?.route?.groups?.some(group => group.source === 'market');
  const selected = new Set((market || indices === null ? plan?.items ?? []
    : indices.flatMap(index => plan?.batches?.[index] ?? [])).map(item => item.id));
  const consumed = new Set(record?.consumedIds ?? []);
  const missing = new Set(record?.entries?.filter(entry => entry.state === 'missing').map(entry => entry.itemId));
  record?.batches?.forEach((batch, index) => {
    if (batch.state === 'confirmed') for (const item of plan?.batches?.[index] ?? []) consumed.add(item.id);
  });
  return (plan?.items ?? []).filter(item => item.source === 'inventory' && (selected.has(item.id) || consumed.has(item.id)))
    .map(item => ({ ...item, consumed: consumed.has(item.id), ...(missing.has(item.id) ? { missing: true } : {}) }));
}

export function streamlinedExecutionProgress(p = {}) {
  const stages = { 'checking-source': '检查外部卡', 'checking-club': '核对 Club', 'journal-pending': '写入恢复记录',
    'move-request': '请求移入 Club', 'move-acknowledged': '移动回执已确认', 'club-readback': '核对 Club 回读', confirmed: '移入 Club 已确认' };
  const label = p.phase === 'partial-ready' && p.waitMs === 0 ? '本批已就绪，立即贡献'
    : p.phase === 'materialize' ? stages[p.stage] ?? '移入 Club'
    : { preflight: '准备执行：核对方案与恢复记录', 'checking-state': '核对库存与剩余容量', search: '搜索限价内挂牌',
      buying: '买入中', moving: '移入 Club', 'partial-ready': '等待部分批次收批', validation: '复核材料',
      contribution: '贡献中', reconciliation: '核对回执', confirmed: '贡献已确认', recovery: '核对已有执行记录',
      'batch-cooldown': '已确认上一批，批次间冷却', 'progress-backoff': '读取进度暂未成功，退避后重试',
      'stock-missing': '已跳过缺失库存，重新核对剩余材料', replanning: '按已确认积分在原授权内重算剩余方案', 'search-result': '本次搜索完成',
      'checking-holdings': '核对 Club 版本持有', 'purchase-rejected': 'EA 拒绝了买入请求' }[p.phase] ?? '执行中';
  let text = `${Number.isSafeInteger(p.batchNumber) ? `第 ${number(p.batchNumber)} 批 · ` : ''}${label}`;
  if (p.phase === 'checking-holdings') text += `\n版本核对 ${number(p.holdingsBatch)} / ${number(p.holdingsBatchTotal)} 组 · 第 ${number(Math.floor((p.offset ?? 0) / 250) + 1)} 页`;
  if (p.playerName || Number.isSafeInteger(p.rating)) text += `\n当前候选：${p.playerName ?? '姓名未取得'} · ${number(p.rating)} OVR · 上限 ${number(p.maxBuy)} 金币 · 尝试 ${number(p.attempt)} / ${number(p.attemptLimit)}`;
  if (p.purchaseTarget !== undefined) text += `\n已购 ${number(p.purchased)} / ${number(p.purchaseTarget)} 张 · 已花费 ${number(p.spent)} / ${number(p.budget)} 金币`;
  text += `\n${Number.isSafeInteger(p.contributed) ? `已贡献 ${number(p.contributed)} 张 · ` : ''}已确认 ${number(p.submittedScore)} / ${number(p.targetScore)} 分`;
  if (p.readyCount !== undefined) text += `\n本批就绪 ${number(p.readyCount)} / ${number(p.selectionLimit)} 张 · ${number(p.readyPoints)} 分`;
  if (p.phase === 'materialize') text += `\n外部卡 ${number(p.completed)} / ${number(p.materialTotal)} 张`;
  if (p.phase === 'replanning' && p.excludedUnavailable > 0) text += `\n已跳过 ${number(p.excludedUnavailable)} 个限价内无货的版本`;
  if (p.missingStock > 0) text += `\n已跳过缺失库存 ${number(p.missingStock)} 张`;
  if (p.phase === 'progress-backoff') text += `\n准备第 ${number(p.attempt + 1)} / ${number(p.attemptLimit)} 次读取 · 等待 ${number(Math.ceil(p.waitMs / 1000))} 秒`;
  return text;
}

export function streamlinedExecutionClock(p, elapsedMs = 0, phaseElapsedMs = 0, active = true) {
  const seconds = ms => Math.floor(Math.max(0, Number.isFinite(ms) ? ms : 0) / 1000);
  let text = `本次耗时 ${seconds(elapsedMs)} 秒`;
  if (active) text += ` · 当前步骤等待 ${seconds(phaseElapsedMs)} 秒`;
  if (active && p?.phase === 'partial-ready' && Number.isSafeInteger(p.waitMs)) {
    text += ` · 预计收批等待剩余 ${Math.ceil(Math.max(0, p.waitMs - Math.max(0, phaseElapsedMs)) / 1000)} 秒`;
  }
  if (active && ['batch-cooldown', 'progress-backoff'].includes(p?.phase) && Number.isSafeInteger(p.waitMs)) {
    text += ` · 读取等待剩余 ${Math.ceil(Math.max(0, p.waitMs - Math.max(0, phaseElapsedMs)) / 1000)} 秒`;
  }
  return text;
}

export function streamlinedExecutionMessage(reason, recovery = null, protection = null) {
  if(marketTrafficMessages[reason])return marketTrafficMessages[reason];
  if (reason === 'FC27_STREAMLINED_FSU_NOT_READY') {
    return 'FSU 的当前赛季、初始化或库存缓存尚未就绪，已暂停后续操作。请确认 FSU 增强脚本已启用且无重复版本，刷新 EA 页面并等库存加载完成后重试；持续出现时请导出诊断日志。已确认的贡献记录保留，请勿手动重复投入。';
  }
  if (reason === 'FC27_STREAMLINED_PROTECTION_UNVERIFIED') {
    const evidence = normalizeStreamlinedProtectionFailure(protection);
    const labels = {
      'protection-lock-list': 'FSU 锁卡名单未读到或格式异常。请确认 FSU Local 已启用并初始化完成，再刷新页面；不要解除锁卡。',
      'protection-active-id': 'EA 当前主阵容标识尚未核验。请在 Squads 打开当前主阵容，再返回生成方案。',
      'protection-active-state': '原生主阵容的启用状态尚未核验。请在 Squads 确认当前主阵容已启用；若仍报错，请导出诊断。',
      'protection-squad-list': '重新读取 EA 阵容名单后仍无法确认当前启用的阵容。请在 Squads 打开当前阵容，再返回重试。',
      'protection-squad-detail': 'EA 当前主阵容的球员名单尚未核实。请在 Squads 打开当前阵容并等球员加载完，再返回重试。',
      'protection-native-id': '原生缓存中的主阵容标识与当前主阵容不一致。请导出诊断排查。',
      'protection-layout': '原生主阵容卡位数量定义未通过核验。请导出诊断排查。',
      'protection-slot-list': `原生主阵容卡位未完整核验（${number(evidence?.count)} / ${number(evidence?.requiredSlots)}）。请导出诊断排查。`,
      'protection-slot-id': '原生主阵容卡位中的物品标识未通过核验。请导出诊断排查。',
      'protection-fsu-roster': 'FSU 主阵容快照未读到或格式异常。请导出诊断排查。',
      'protection-cache': '原生主阵容缓存缺失，且没有当前账号/主阵容的有效已核验快照。请先在 Squads 打开当前主阵容，再返回刷新列表；仍失败时导出诊断。',
    };
    return `${labels[evidence?.phase] ?? '锁卡或当前主阵容信息尚未核验。请先打开 EA 主阵容，再返回生成方案；若仍报错，请导出诊断。'} 本次未投入新材料。`;
  }
  if (reason === 'FC27_BUY_RECOVERY_REQUIRED') {
    const target = recovery?.kind === 'puzzle-purchase' && Number.isSafeInteger(recovery.setId) && Number.isSafeInteger(recovery.challengeId)
      ? ` (Set ${recovery.setId} / Challenge ${recovery.challengeId})` : '';
    const phase = { 'save-pending': '阵容替换保存尚未核对', ready: '购买或入库尚未核对', saved: '购买恢复标记尚未结清' }[recovery?.phase];
    const labels = { waiting: '未购买', 'buy-pending': '成交待核对', bought: '已购待入库',
      'move-pending': '入库待核对', 'move-rejected': '入库被拒', club: '已入库' };
    const counts = Object.entries(labels).flatMap(([state, label]) => {
      const count = recovery?.states?.[state];
      return Number.isSafeInteger(count) && count > 0 && count <= 32 ? [`${label} ${count}`] : [];
    });
    if (Number.isSafeInteger(recovery?.applied) && recovery.applied >= 0 && recovery.applied <= 32) counts.push(`已确认替换 ${recovery.applied}`);
    return `当前账号有待核对的 Puzzle 购卡记录${target}${phase ? `: ${phase}` : ''}. ${counts.length ? `记录状态：${counts.join(', ')}. ` : ''}请先回对应 SBC 的批量购买窗口核对并恢复；若该 SBC 已下架，请保留记录并导出诊断。本次未投入材料。`;
  }
  const messages = {
    FC27_STREAMLINED_IDENTITY_CONFLICT: '库存中有重复的卡片物品编号或无法识别的卡片。请在 FSU 使用 Reload Data 后重新生成方案。',
    FC27_STREAMLINED_INVENTORY_RELOAD_FAILED: 'FSU 库存重载未成功。请在 FSU 点击 Reload Data，等待加载完成后重新生成方案。',
    FC27_STREAMLINED_TRANSFER_READ_UNVERIFIED: '转会列表未读成功，未按空库存计算。请先打开 EA 的转会列表确认能加载，再重新生成。',
    FC27_STREAMLINED_TRANSFER_CLUB_READ_UNVERIFIED: '未能核对转会卡在 Club 是否有同版本，本次未生成方案。请重试，或取消勾选「转会列表」后重新生成。',
    FC27_STREAMLINED_EXTERNAL_SELECTION_CHANGED: '所选卡、Club 前置卡或材料设置已变化，请刷新列表后重新选择；未移动或贡献。',
    FC27_STREAMLINED_EXTERNAL_SELECTION_INVALID: '请选择当前列表中可用的外部卡。',
    FC27_STREAMLINED_EXTERNAL_SELECTION_LEGACY: '旧预览会多消耗同版本的卡。请结束旧贡献余批（如有），再回到 Transfer / Unassigned 重新选卡。',
    FC27_STREAMLINED_EXTERNAL_BATCH_ORDER: '外部卡须按完整批次顺序执行，先确认 Club 前置卡消耗；已确认批次会自动跳过。',
    FC27_STREAMLINED_STOPPED: '已停止；已确认成交保留。有未决回执时先核对，否则可直接继续。',
    FC27_STREAMLINED_NO_AFFORDABLE_CARDS: '当前方案没有可执行的限价内候选，已暂停。已确认购入的材料保留。',
    FC27_STREAMLINED_PURCHASE_NO_SUPPLY: '按已确认积分重算后，原授权内仍没有可执行的限价方案，已暂停。已确认的购卡和贡献保留；请点击“生成方案”审核新的候选。不需要核对交易回执。',
    FC27_STREAMLINED_PURCHASE_CAPACITY_FULL: '未分配区已满。请手动腾出空间后重试；未搜索市场，也未自动丢弃卡片。',
    FC27_STREAMLINED_PURCHASE_VERSION_HELD: '剩余版本已在 Club 持有，但未被选为本次库存材料。请选择其他路线，或重新生成方案明确选择这些库存卡；不会自动消耗。',
    FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT: '剩余预算内没有可用的补卡组合，未提高预算或限价。',
    FC27_STREAMLINED_BUDGET_ADDITION_UNAVAILABLE: '这轮没有已核对的购卡余额可追加。请先核对待处理记录，或确认材料范围允许补卡。',
    FC27_STREAMLINED_BUDGET_ADDITION_INVALID: '请输入有效的正整数追加金额（金币）。',
    FC27_STREAMLINED_BUDGET_ADDITION_CONFIRMATION_REQUIRED: '请先预览追加预算方案，再点「确认追加并购买贡献」。',
    FC27_STREAMLINED_BUDGET_PARTIAL_DONE: '已确认本次部分方案的贡献。未继续购卡；如要再规划，请先核对并按原预算余量重算。',
    FC27_STREAMLINED_PURCHASE_PRICE_UNVERIFIED: '购买报价未通过核验，未按该报价买入。请刷新方案，持续出错时导出诊断。',
    FC27_STREAMLINED_PURCHASE_HOLDINGS_UNVERIFIED: 'Club 版本持有读取未通过核验，已暂停；本次检查未发出购买或献祭请求。可直接重试，持续出错时导出诊断；已有未决交易仍须先核对。',
    FC27_BUY_SEARCH_FAILED: 'EA 拒绝了市场搜索；未为这次搜索发送买入请求。请稍后重试，持续出错时导出诊断。',
    FC27_STREAMLINED_PURCHASE_REJECTED: 'EA 拒绝了买入尝试。已确认购入的材料保留；这不是未知回执，也不等于市场缺货。',
    FC27_BUY_NATIVE_REJECTED: 'EA 拒绝了买入尝试。已确认购入的材料保留，请稍后重试或导出诊断。',
    FC27_BUY_INSUFFICIENT_COINS: 'EA 返回金币不足。已确认购入的材料保留，未提高单卡限价或总预算。',
    FC27_STREAMLINED_PURCHASE_APPROVAL_EXPIRED: '本次执行授权已到期。已发生的交易保留；无未决回执时可再次点击继续。',
    FC27_STREAMLINED_PURCHASE_APPROVAL_CHANGED: '原计划已取消或购买预算已变化。请重新生成方案，再确认本次预算。',
    FC27_STREAMLINED_PURCHASE_QUOTE_EXPIRED: '公共报价已过期且未能更新。已购材料保留；请重新生成方案，不使用过期报价。',
    FC27_STREAMLINED_PURCHASE_RECOVERY_REQUIRED: '购买或入库结果尚未确认，请核对并恢复；不会重复买入。',
    FC27_STREAMLINED_PURCHASE_HISTORY_ARCHIVED: '旧任务已退出并归档，不再阻止其他 SBC 的新采购。旧回执和已确认积分保留，未核对材料仍按实体隔离，不会重买或重跑旧任务。请重新生成当前方案并确认新预算。',
    FC27_STREAMLINED_PURCHASE_HISTORY_RETIRED: '旧任务已归档，不再继续执行。请重新生成当前方案。',
    FC27_STREAMLINED_HISTORY_TARGET_UNRESOLVED: '这个 SBC 的旧贡献结果仍待核对，暂不在同一 SBC 开新任务。其他 SBC 可重新生成方案；旧材料保持隔离。',
    FC27_STREAMLINED_PURCHASE_ARCHIVE_INVALID: '旧任务归档数据校验未通过，记录保留，请导出诊断。',
    FC27_STREAMLINED_PURCHASE_ARCHIVE_CONFLICT: '旧记录在核对后发生变化，请重新核对，不会覆盖记录。',
    FC27_STREAMLINED_PURCHASE_ARCHIVE_FULL: '归档数量已达上限，未删除任何交易证据，请导出诊断。',
    FC27_STREAMLINED_PURCHASE_CONTRIBUTION_RECOVERY_REQUIRED: '本批贡献结果尚未确认，请核对并恢复；不会重复贡献。',
    FC27_STREAMLINED_PURCHASE_REMAINDER_RECOVERY_REQUIRED: '当前贡献记录还有已确认批次和未执行余批，请先核对恢复并完成库存余批，再执行含补卡的新路线。本次尚未买卡或移动材料。',
    FC27_STREAMLINED_PURCHASE_JOURNAL_READ_FAILED: '购买记录读取失败，请重试恢复或导出诊断。',
    FC27_STREAMLINED_PURCHASE_JOURNAL_WRITE_FAILED: '购买记录保存失败，请核对并恢复后继续。',
    FC27_STREAMLINED_PROGRESS_CHANGED: '当前积分与计划不一致，已停止执行。请核对 EA 当前积分。',
    FC27_STREAMLINED_REPLAN_PROGRESS_CHANGED: 'EA 最新进度与页面不一致。旧购卡已隔离，请退出本题再进入，按最新积分生成方案。',
    FC27_STREAMLINED_PURCHASE_ISOLATED: '旧购卡已隔离，原记录和 EA 积分保留。请点“生成方案”重新核对进度与库存。',
    FC27_STREAMLINED_PLAN_CANCELLED: '当前计划已取消，已确认的积分和交易记录保留。请点击“生成方案”，按当前积分重新规划。',
    FC27_STREAMLINED_CANCELLED_FOR_PREVIEW: '已退出当前计划。点击“生成方案”可按当前积分重新计算。待核对的记录已保留。',
    FC27_STREAMLINED_REPLAN_PREVIEW_ONLY: '新方案仅供预览。原记录尚待核对，购买和贡献已禁用。',
    FC27_STREAMLINED_CANCEL_PLAN_CHANGED: '计划记录已变化，未取消。请重新打开本题检查当前计划。',
    FC27_STREAMLINED_CANCEL_INDEPENDENT_PLAN: '贡献记录与购卡记录无法一起归档。',
    FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING: '还有未核实的贡献批次，请先核对并恢复。',
    FC27_STREAMLINED_BUSY: '另一个操作正在进行，请稍后重试。',
    FC27_STREAMLINED_CANCELLED: '操作已停止。',
    FC27_STREAMLINED_PROTECTION_UNVERIFIED: '锁卡或当前主阵容信息尚未核验，请先打开 EA 主阵容，再返回生成方案；未投入新材料。',
    FC27_STREAMLINED_POLICY_CHANGED: '选材设置已变化，旧方案未继续投入。请生成新方案并确认执行；已确认积分保留，旧记录会先归档，未完成的纯库存批次可重新规划。',
    FC27_STREAMLINED_MATERIAL_CHANGED: '选中材料已变化或受到锁卡/主阵容保护，已停止；请核对记录后重新生成方案。',
    FC27_STREAMLINED_MATERIAL_MISSING: 'EA 库存中缺少本批选定的卡片，本批尚未贡献。请点“核对并恢复”检查已购卡和移卡记录；仅库存方案可重新生成。',
    FC27_STREAMLINED_PURCHASE_RESTARTED: '本方案已结束。EA 积分和已花金币已保留，已入库的卡回到库存选卡范围。请点“生成方案”规划剩余积分，并核对新预算。',
    FC27_STREAMLINED_INVENTORY_REPLAN_REQUIRED: '已确认旧批未发送。请先核对记录，再按最新库存重算；新方案须确认才会购买或贡献。',
    FC27_STREAMLINED_MATERIALIZE_MOVE_REJECTED: '外部卡移入 Club 被原生接口拒绝，本批尚未贡献。此前已确认的贡献保留；请点击“核对并恢复”检查剩余批次。',
    FC27_STREAMLINED_MATERIALIZE_DUPLICATE_METADATA_UNVERIFIED: '外部卡的重复标记无法安全更新，本次未移动该卡。此前已确认的贡献保留；请刷新原生 Transfer / Unassigned 列表后核对并恢复。',
    FC27_BUY_JOURNAL_READ_FAILED: 'Puzzle 购买记录读取失败，请重新读取或导出诊断；未清除记录、未投入材料。',
    FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED: '当前账号有待核对的 Gallery 购卡记录，请先到 Gallery 购买窗口核对并继续购买。',
    FC27_RECOVERY_REQUIRED: '当前账号有待核对的传统 SBC 提交记录，请先恢复该次提交。',
    FC27_STREAMLINED_INITIATION_UNVERIFIED: '请先通过 EA 原生界面开始此 SBC，再重新生成方案。',
    FC27_STREAMLINED_WRITE_CONTRACT_UNVERIFIED: '当前构建未启用贡献接口。',
    FC27_TRANSACTION_METHOD_UNREVIEWED: 'EA 页面版本兼容校验未通过。方案可以查看，但不会买卡或贡献；请导出诊断。',
    FC27_STREAMLINED_RECONCILIATION_REQUIRED: '本次投入结果尚待核对，请点击“核对并恢复”，不要重复投入。',
    FC27_STREAMLINED_CYCLE_RESET_UNVERIFIED: 'EA 已返回本批完成回执，但归零后的 SBC 状态存在冲突，暂未结清记录。不要重新买卡或重复投入；保留记录并导出诊断。',
    FC27_STREAMLINED_PROGRESS_COUNT_UNVERIFIED: 'EA 返回的 SBC 完成次数格式异常，已保留本批记录。请勿重复投入；可稍后核对并恢复。',
    FC27_STREAMLINED_PROGRESS_READ_FAILED: 'EA 进度读取未成功。已确认批次和积分保留，不会重复投入；请稍后核对并恢复。',
    FC27_STREAMLINED_PROGRESS_READ_TIMEOUT: 'EA 进度读取超时。已确认批次和积分保留；请稍后核对并恢复，不要重新投入旧批次。',
    FC27_STREAMLINED_RECOVERY_REQUIRED: '已有待恢复的贡献记录。请点击“核对并恢复”查看已确认进度和剩余批次；不会重复投入已确认的卡。',
    FC27_STREAMLINED_CONTEXT_CHANGED: '账号、SBC 或积分状态已变化，请重新打开当前 SBC 并生成方案。',
    FC27_STREAMLINED_JOURNAL_ARCHIVE_FAILED: '旧方案记录尚未成功归档，本次未发出贡献请求。已确认积分保留，请稍后重试；不会丢弃旧记录或重复投入。',
    FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED: `旧 SBC（Set ${recovery?.setId ?? '?'} / Challenge ${recovery?.challengeId ?? '?'}，${number(recovery?.currentScore)} / ${number(recovery?.targetScore)} 分）阻断本次贡献：已确认 ${number(recovery?.confirmedBatches)} 批、未发送 ${number(recovery?.waitingBatches)} 批、结果未知 ${number(recovery?.pendingWriteCount)} 批。请点击“核对并恢复”检查旧记录；本次尚未移动或贡献卡片。`,
    FC27_STREAMLINED_CONTRIBUTION_HISTORY_ARCHIVED: '旧贡献回执已完整归档，未发送余批已结束。请刷新列表并重新选择当前卡片；不会重新贡献旧卡。',
    FC27_STREAMLINED_OTHER_TARGET_PURCHASE_RECOVERY_REQUIRED: `本地历史 SBC${typeof recovery?.name === 'string' ? `「${recovery.name.slice(0, 160)}」` : ''}（Set ${recovery?.setId ?? '?'} / Challenge ${recovery?.challengeId ?? '?'}）记录中还有 ${recovery?.pendingWriteCount ?? '?'} 笔待核对请求、${recovery?.unconsumedPurchaseCount ?? '?'} 张采购材料待处理。该记录不代表任务仍在运行；当前已确认积分保留，不会重复买入或投入。`,
    FC27_STREAMLINED_FOREIGN_PURCHASE_ISOLATED: '已恢复当前 SBC 的剩余库存批次。历史待核对记录已隔离保留；本次只用不重叠的 Club/SBC 仓库卡，不买卡、不重跑旧任务。点击“贡献所选批次”继续。',
    FC27_STREAMLINED_FOREIGN_PURCHASE_MATERIAL_RESERVED: '当前剩余批次包含旧任务待核对的同一张卡，暂不投入。已确认积分和旧记录均保留；不会重复买卡或消耗这张卡。',
    FC27_STREAMLINED_FOREIGN_PURCHASE_SCOPE_BLOCKED: '旧任务仍待核对；本次只允许恢复不重叠的 Club/SBC 仓库卡。含补卡、外部卡移动或采购回执的路线暂不执行。',
    FC27_STREAMLINED_FOREIGN_PURCHASE_SCOPE_UNVERIFIED: '旧任务的精确材料范围尚未核验，暂不投入；已确认积分与旧记录保留。',
    FC27_STREAMLINED_MATERIALIZE_SOURCE_MISSING: '原位置已找不到选中的这张卡。请打开 EA 原生转会列表或未分配区查看，再点“刷新列表”重新选卡。',
    FC27_STREAMLINED_MATERIALIZE_SOURCE_UNVERIFIED: 'EA 未能确认这张卡是否仍在原位置。请打开原生转会列表或未分配区刷新，再返回重试。',
    FC27_STREAMLINED_MATERIALIZE_DUPLICATE_BLOCKED: 'Club 已有同版本卡。请点“刷新列表”重新选择，以便先贡献 Club 中的那张。',
    FC27_STREAMLINED_MATERIALIZE_RECOVERY_REQUIRED: recovery?.pendingCount > 0
      ? `SBC（Set ${recovery.setId} / Challenge ${recovery.challengeId}）有 ${recovery.pendingCount} 张外部卡的移入结果待核对。请点击“核对并恢复”，这里只检查是否已进入 Club，不会重复移动、购买或贡献。`
      : '外部卡位置需要重新确认。请打开 EA 原生转会列表或未分配区查看，再点“刷新列表”重新选卡。',
    FC27_STREAMLINED_COMPLETED: '所选目标已达成，无需再次贡献。',
    FC27_STREAMLINED_PREVIOUS_CYCLE_COMPLETED: '上一轮贡献已确认完成，当前页面积分已回到新一轮；不是上次提交失败。已确认记录保留，不会重投。请通过 EA 原生入口开始本轮，再生成新方案。',
    FC27_STREAMLINED_PURCHASE_PENDING: '此路线含待购材料；先完成购买并核对真实实体，才能贡献。',
  };
  return messages[reason] ?? reason ?? '请重新生成方案或核对执行结果。';
}

// Fodder's observed workflow: native work-area entry -> settings -> progress ->
// batches in one window. No private solver, prototype hook or EA writer.
export function mountFc27StreamlinedPanel({ document, readTarget, session, nativeRenderer = null,
  schedule = setInterval, unschedule = clearInterval, now = () => Date.now() } = {}) {
  if (!document?.body || document.getElementById('fcat-streamlined-entry')) return null;
  const add = (parent, tag, value = '') => { const node = document.createElement(tag); node.textContent = value; parent.append(node); return node; };
  const entry = document.createElement('button'); entry.id = 'fcat-streamlined-entry'; entry.type = 'button';
  entry.textContent = 'FCAT 积分解题'; entry.className = 'btn-standard call-to-action';
  entry.style.cssText = 'margin:8px;min-height:38px';
  const externalEntry = document.createElement('button'); externalEntry.id = 'fcat-streamlined-external-entry';
  externalEntry.type = 'button'; externalEntry.className = 'ea-filter-bar-item-view';
  externalEntry.textContent = 'Transfer / Unassigned'; externalEntry.setAttribute('aria-haspopup', 'dialog');
  const host = document.createElement('div'); host.id = 'fcat-streamlined-panel'; document.body.append(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `<style>
    *{box-sizing:border-box} [hidden]{display:none!important}
    dialog{width:min(720px,94vw);max-width:94vw;max-height:88vh;overflow:hidden;background:#17232c;color:#ecf2f5;border:1px solid #53636d;border-radius:10px;padding:16px;font:14px/1.5 Arial,sans-serif}
    dialog::backdrop{background:#000a}header,.tabs{display:flex;gap:10px;align-items:center}header{margin-bottom:12px}header strong{flex:1}
    button,select,input{font:inherit;color:inherit;background:#25353f;border:1px solid #536570;border-radius:5px;padding:6px 9px;min-height:34px}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}button[aria-pressed=true]{color:#b4f2d7;border-color:#b4f2d7}button.primary{background:#b4f2d7;color:#15251f}label{display:grid;gap:5px;min-width:0}.fields{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}.sources{display:flex;flex-wrap:wrap;gap:12px}.sources label{display:flex;align-items:center}input[type=checkbox]{min-height:0}small{display:block;color:#b4c4cd;margin:8px 0}output{display:block;white-space:pre-line;overflow-wrap:anywhere;margin:10px 0}.player-row{display:flex;align-items:center;gap:12px;min-height:92px;padding:8px 0;border-top:1px solid #364956}.player-card{flex:0 0 64px;position:relative;width:64px;height:88px;display:grid;place-items:center}.player-card slot{display:block;position:absolute;inset:0;width:144px;height:200px;transform:scale(.4444444);transform-origin:top left}.player-text{flex:1 1 0;min-width:0;display:flex;flex-direction:column;gap:3px}.player-text strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.player-text span{font-size:12px;color:#b4c4cd}.player-points{flex:0 0 76px;text-align:right;color:#b4f2d7;font-variant-numeric:tabular-nums}.player-price{flex:0 0 82px;text-align:right;font-variant-numeric:tabular-nums}summary{padding:10px 0;cursor:pointer}.result-summary{font-size:16px;color:#b4f2d7}progress{width:100%;height:8px;accent-color:#b4f2d7} @media(max-width:500px){.fields{grid-template-columns:1fr}.player-row{gap:8px}.player-card{flex-basis:54px;width:54px;height:74px}.player-card slot{transform:scale(.375)}.player-points{flex-basis:62px}.player-price{flex-basis:68px}dialog{padding:12px}}
    .player-row{display:grid;grid-template-columns:104px minmax(0,1fr) 90px 112px;min-height:156px}
    .player-card{width:104px;height:145px}.player-card slot{transform:scale(.7222222)}
    .player-card slot::slotted(.gallery-native-card.owned-card){transform:scale(1.75);transform-origin:top left}
    .player-text strong{white-space:normal;overflow-wrap:anywhere;font-size:16px}.player-text span{font-size:14px}
    .player-points,.player-price{font-size:15px}.player-price small{margin:3px 0;font-size:12px}
    .set-overview{border:1px solid #536570;border-radius:6px;padding:0 10px;margin:10px 0;background:#1c2b34}.set-overview summary{font-weight:bold;color:#b4f2d7;padding:8px 0}.set-overview-meta{display:flex;flex-wrap:wrap;gap:8px;color:#b4c4cd;margin:0 0 8px}.set-overview-list{display:grid;gap:4px;margin-bottom:8px}.set-overview-row{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;padding:6px 0;border-top:1px solid #364956}.set-overview-row.current{color:#b4f2d7}.set-overview-row small{margin:0;color:#b4c4cd}.set-overview-warning{color:#ffd48a;margin:4px 0 10px}
    dialog[open]{display:flex;flex-direction:column}.panel-body{min-height:0;overflow:auto;overscroll-behavior:contain}
    footer{flex-shrink:0;padding-top:8px;border-top:1px solid #46545d}
    .activity{display:flex;align-items:center;gap:12px}.activity>div{flex:1;min-width:0}
    footer output{margin:0;max-height:10em;overflow:auto;font-size:13px}footer small{margin:3px 0 0;font-size:12px}footer progress{display:block;margin:4px 0}
    [data-stop]{padding-inline:16px;color:#ffe0d4;border-color:#ad7766;background:#382d2d}
    .actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px;justify-content:flex-end}
    .actions{margin-top:8px}.actions button{font-size:13px;padding:5px 9px}
    [data-options]{display:contents}[data-options] small{width:100%;margin:0;order:-1}
    [data-more]{margin-right:auto;color:#c9d9e1;background:transparent}
    [data-more]::after{content:"▾";margin-left:5px}[data-more][aria-expanded=true]::after{content:"▴"}
    [data-more]:not([hidden]) + [data-options]{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end;order:1;width:100%;max-height:32vh;overflow:auto;padding:8px;border-radius:6px;background:#1e303b}
    @media(max-width:500px){.actions{gap:4px}.actions button{font-size:12px;padding:5px 6px}}
    .inventory-review{border:1px solid #536570;border-radius:6px;padding:0 10px;margin:12px 0}.inventory-review summary{font-weight:bold;color:#b4f2d7}
    .inventory-row{display:grid;grid-template-columns:42px minmax(0,1fr);gap:8px;padding:8px 0;border-top:1px solid #364956}.inventory-row strong{overflow-wrap:anywhere}.inventory-row small{margin:3px 0 0}.inventory-row.consumed{opacity:.65}.inventory-warning{color:#ffd48a}
    .external-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:10px 0}.external-row{display:grid;grid-template-columns:104px minmax(0,1fr);align-items:center;gap:12px;padding:8px 0;border-top:1px solid #364956}.external-choice{display:flex;align-items:center;gap:8px}.external-choice input{flex-shrink:0}.external-row .player-text span{white-space:normal;overflow-wrap:anywhere}
    @media(max-width:500px){.player-row{grid-template-columns:88px minmax(0,1fr);gap:4px 12px;min-height:136px}.player-card{grid-row:1/4;width:88px;height:123px}.player-card slot{transform:scale(.6111111)}.player-card slot::slotted(.gallery-native-card.owned-card){transform:scale(1.75)}.player-text{grid-column:2}.player-points,.player-price{grid-column:2;text-align:left}.player-price small{display:inline;margin-left:8px}}
  </style><dialog aria-label="FCAT 积分解题"><div class="panel-body"><header><strong>FCAT 积分解题</strong><button data-close aria-label="关闭">×</button></header>
    <div data-target></div><div data-set-overview hidden></div><div class="tabs"><button data-local aria-pressed="true">当前 SBC</button><button data-global aria-pressed="false">全局设置</button></div>
    <section data-settings><div class="fields"><label>规划目标<select data-objective><option value="inventory-first">库存优先：Storage → Club → 缺口补卡</option><option value="lowest-value">最低总材料价值（库存+待购）</option><option value="lowest-coins">先最低购卡金币，再库存价值</option><option value="fewest-cards">最少卡数</option></select></label>
    <label>材料范围<select data-mode><option value="inventory-market">库存+补卡</option><option value="inventory">仅库存</option><option value="market">仅市场补卡</option></select></label>
    <label>库存最高评分<input data-rating type="number" min="1" max="99" step="1"></label><label>补卡最高评分<input data-market-rating type="number" min="1" max="99" step="1"></label><label>部分批次等待上限（秒，已搜尽时跳过）<input data-wait type="number" min="0" max="3600" step="1"></label></div><div class="sources"><label><input data-club type="checkbox">Club</label><label><input data-storage type="checkbox">SBC 仓库</label><label><input data-unassigned type="checkbox">未分配</label><label><input data-transfer type="checkbox">转会列表</label></div>
    <small>库存遵循 FSU 材料保护；补卡按当前购买报价来源规划。路线估价不保证市场供应，选择路线不会购买或贡献。</small><button data-save>保存设置</button></section>
    <section data-result></section></div>
    <footer>
      <div class="activity"><div><output data-status aria-live="polite"></output><progress aria-label="执行进度" hidden></progress><small data-clock hidden></small><small data-final-progress hidden></small></div><button data-stop hidden>停止</button></div>
      <div class="actions" data-actions>
        <button data-more hidden aria-expanded="false" aria-controls="plan-options">更多操作</button>
        <div data-options id="plan-options">
          <small data-history-note hidden></small><small data-cancel-note hidden></small>
          <button data-review-stock hidden>查看库存卡</button><button data-recover>核对并恢复</button><button data-cancel-plan hidden>取消当前计划</button><button data-archive-history hidden>退出并归档旧任务</button>
        </div>
        <button data-external-refresh hidden>刷新列表</button><button data-external-prepare class="primary" hidden disabled>准备贡献预览</button>
        <button data-solve class="primary">生成方案</button><button data-contribute disabled hidden>贡献所选批次</button>
      </div>
    </footer></dialog>`;
  const node = key => shadow.querySelector(`[data-${key}]`), dialog = shadow.querySelector('dialog');
  let target = null, origin = null, busy = false, disposed = false, global = false, opened = 0;
  const rendered = new Set();
  let renderGeneration = 0;
  let shown = null, selected = new Set();
  let externalMode = false, externalList = null;
  let executionProgress = null;
  const resetProgress = () => { executionProgress = null; node('clock').hidden = true; node('final-progress').hidden = true; };
  const refreshClock = () => {
    if (!executionProgress || executionProgress.serial !== opened) return;
    const current = executionProgress.active ? now() : executionProgress.endedAt;
    node('clock').textContent = streamlinedExecutionClock(executionProgress.progress,
      current - executionProgress.startedAt, current - executionProgress.phaseAt, executionProgress.active);
    node('clock').hidden = false;
  };
  const beginProgress = (result, phase = 'preflight') => {
    resetProgress();
    const submittedScore = result?.record?.submittedScore ?? result?.plan?.challenge.submittedScore;
    const targetScore = result?.plan?.challenge.targetScore;
    const start = now();
    executionProgress = { serial: opened, startedAt: start, phaseAt: start, active: true, progress: { phase, submittedScore, targetScore } };
    node('status').textContent = streamlinedExecutionProgress(executionProgress.progress);
    const bar = shadow.querySelector('progress'); bar.max = targetScore || 1;
    if (Number.isSafeInteger(submittedScore)) bar.value = submittedScore; else bar.removeAttribute('value');
    bar.hidden = false; refreshClock();
  };
  const executionStep = p => {
    if (!executionProgress || executionProgress.serial !== opened || !executionProgress.active) return;
    if (p.phase !== executionProgress.progress.phase) executionProgress.phaseAt = now();
    executionProgress.progress = p; refreshClock();
  };
  const contributionReady = () => shown?.liveExecutionEnabled === true
    && (shown.plan.route?.groups?.some(g => g.source === 'market')
    ? (shown.record?.submittedScore ?? shown.plan.challenge.submittedScore) < shown.plan.challenge.targetScore
    : selected.size > 0);
  const clearRendered = () => { node('archive-history').hidden = true; node('cancel-plan').hidden = true; node('history-note').hidden = true; node('cancel-note').hidden = true;
    externalList?.dispose(); externalList = null;
    renderGeneration++; for (const dispose of rendered) dispose(); rendered.clear(); };
  const renderCard = (parent, item, generation = renderGeneration) => {
    const card = add(parent, 'div'); card.className = 'player-card';
    const fallback = add(card, 'span', number(item.rating)); fallback.title = '卡面不可用';
    const slot = add(card, 'slot'); slot.name = `streamlined-card-${generation}-${item.key}`;
    let native = null, failed = false, retired = false;
    const release = () => {
      if (native) { try { native.__fcatDealloc?.(); } catch { /* UI disposal only. */ } native.remove(); native = null; }
    };
    const dispose = () => { retired = true; rendered.delete(dispose); release(); };
    const unavailable = () => { if (retired) return; failed = true; release(); rendered.delete(dispose);
      if (generation === renderGeneration && !disposed) { fallback.hidden = false; slot.remove(); }
    };
    try {
      const raw = session.resolveDisplayItem?.(item);
      if (raw) native = (item.source === 'market' ? nativeRenderer?.render : nativeRenderer?.renderOwned)?.({ parent: host, raw, slot: slot.name,
        label: item.name ?? `版本 ${item.definitionId}`, onUnavailable: unavailable });
    } catch { unavailable(); }
    if (native && !failed) { rendered.add(dispose); fallback.hidden = true; }
    else unavailable();
    return dispose;
  };
  const read = () => { try { return readTarget(); } catch { return null; } };
  const same = (a, b) => !!a && !!b && a.anchor === b.anchor && a.setId === b.setId && a.challengeId === b.challengeId;
  const showOptions = expanded => {
    node('more').setAttribute('aria-expanded', String(expanded));
    node('options').hidden = !node('more').hidden && !expanded;
  };
  const setBusy = value => {
    busy = value; entry.disabled = value; externalEntry.disabled = value;
    for (const control of shadow.querySelectorAll('[data-settings] input,[data-settings] select,[data-settings] button,.tabs button,[data-solve],[data-recover],[data-cancel-plan],[data-archive-history]')) control.disabled = value;
    for (const control of shadow.querySelectorAll('[data-result] input')) control.disabled = value || control.dataset.settled === 'true';
    node('contribute').disabled = value || !contributionReady();
    node('external-refresh').disabled = value; node('external-prepare').disabled = value || !externalList?.keys().length;
    externalList?.setBusy();
    // Hide the entire previous preview's controls and explanations in flight.
    // A blocked plan must still expose its recovery path without a menu.
    node('actions').hidden = value;
    if (!value) {
      const compact = shown?.liveExecutionEnabled === true && !node('contribute').hidden
        && !node('cancel-plan').hasAttribute('data-urgent') && (node('history-note').hidden || node('archive-history').dataset.kind === 'restart');
      node('more').hidden = !compact;
      showOptions(false);
      node('solve').classList.toggle('primary', !compact);
      node('contribute').classList.toggle('primary', compact);
    }
    node('stop').hidden = !value; shadow.querySelector('progress').hidden = !value && !executionProgress;
  };
  const close = () => { opened++; session.stop(); resetProgress(); clearRendered(); session.clearPreview?.(); dialog.close(); origin = null; };
  const update = () => {
    target = read();
    if (!target?.anchor?.isConnected) { entry.remove(); externalEntry.remove(); }
    else {
      if (entry.parentNode !== target.anchor) target.anchor.prepend(entry);
      // Same native container and CSS as Club/Storage, without registering an
      // unsupported EA tab or changing the native selected tab. Reattach after
      // native menu reconstruction; wait for the menu rather than add a row.
      const menu = target.anchor.querySelector('.ut-one-click-sbc-work-area-view--tabs > .menu-container');
      if (menu && externalEntry.parentNode !== menu) {
        menu.querySelector('#fcat-streamlined-external-entry')?.remove(); menu.append(externalEntry);
      } else if (!menu) externalEntry.remove();
    }
    if (origin && !same(origin, target)) close();
    refreshClock();
  };
  const applySettings = s => {
    node('objective').value = s.objective; node('mode').value = s.mode; node('rating').value = String(s.maxRating);
    node('market-rating').value = String(s.marketMaxRating ?? 99);
    node('wait').value = String(s.partialWaitMs / 1000);
    for (const key of ['club', 'storage', 'unassigned', 'transfer']) node(key).checked = s.sources.includes(key);
  };
  const renderSetOverview = overview => {
    const container = node('set-overview');
    container.replaceChildren();
    if (!overview || !Number.isSafeInteger(overview.setId)) { container.hidden = true; return; }
    container.hidden = false;
    const details = add(container, 'details'); details.className = 'set-overview'; details.open = true;
    const completed = Number.isSafeInteger(overview.challengesCompletedCount)
      ? overview.challengesCompletedCount : (overview.children ?? []).filter(row => row.completed).length;
    const total = Number.isSafeInteger(overview.challengesCount) ? overview.challengesCount : (overview.children ?? []).length;
    add(details, 'summary', `${overview.name ?? `Set ${overview.setId}`} · 子项目 ${number(completed)} / ${number(total)}`);
    const meta = add(details, 'div'); meta.className = 'set-overview-meta';
    if (Number.isSafeInteger(overview.totalSubmittedScore)) add(meta, 'span', `父 Set 已提交 ${number(overview.totalSubmittedScore)} 分`);
    add(meta, 'span', `Set ${number(overview.setId)}`);
    const rows = add(details, 'div'); rows.className = 'set-overview-list';
    for (const child of overview.children ?? []) {
      const row = add(rows, 'div'); row.className = `set-overview-row${child.current ? ' current' : ''}`;
      const name = add(row, 'span', child.name ?? `Challenge ${number(child.id)}`);
      if (child.current) name.title = '当前打开的子项目';
      const score = child.targetScore == null || child.submittedScore == null
        ? '分数待核实' : `${number(child.submittedScore)} / ${number(child.targetScore)}`;
      add(row, 'span', score);
      add(row, 'small', child.completed ? '已完成' : child.status === 'IN_PROGRESS' ? '进行中' : '未开始');
    }
    if (overview.completeList !== true) {
      const warning = add(details, 'div', 'EA 当前未返回完整子项目列表；FCAT 不会合并父 Set 分数，也不会自动切换或执行其他子项目。');
      warning.className = 'set-overview-warning';
    }
  };
  const selectScope = value => { global = value; node('local').setAttribute('aria-pressed', String(!value)); node('global').setAttribute('aria-pressed', String(value)); };
  const renderTarget = (challenge, score = challenge.submittedScore, prefix = '') => {
    const target = challenge.targetScore;
    node('target').textContent = `${challenge.name ?? 'Streamlined SBC'} · ${prefix}${number(score)} / ${number(target)} · 剩余 ${number(Math.max(0, target - score))}`;
  };
  const loadScope = async value => {
    if (busy) return; const serial = opened; setBusy(true);
    try { const result = await session.readSettings(value); if (serial === opened) { selectScope(value); applySettings(result.settings); } }
    catch (error) { if (serial === opened) node('status').textContent = safeReason(error); }
    finally { setBusy(false); }
  };
  const config = () => ({ objective: node('objective').value, mode: node('mode').value,
    maxRating: Number(node('rating').value), marketMaxRating: Number(node('market-rating').value), partialWaitMs: Number(node('wait').value) * 1000,
    sources: ['club', 'storage', 'unassigned', 'transfer'].filter(key => node(key).checked) });
  const on = (key, handler) => node(key).addEventListener('click', event => { if (event.isTrusted) void handler(); });
  const setExternalMode = value => {
    externalMode = value; node('settings').hidden = value; shadow.querySelector('.tabs').hidden = value;
    if (value) node('set-overview').hidden = true;
    node('solve').hidden = value; node('external-refresh').hidden = !value; node('external-prepare').hidden = !value;
    node('review-stock').hidden = true;
    shadow.querySelector('header strong').textContent = value ? 'Transfer / Unassigned' : 'FCAT 积分解题';
  };
  on('close', close); dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  on('local', () => loadScope(false)); on('global', () => loadScope(true)); on('stop', () => session.stop());
  on('more', () => {
    if (!busy && !node('more').hidden) showOptions(node('options').hidden);
  });
  const offerCancellation = async serial => {
    if (serial !== opened || !origin || !session.inspectCancellation) return;
    let checked;
    try { checked = await session.inspectCancellation(); }
    catch (error) { checked = { reason: safeReason(error) }; }
    if (serial !== opened || !same(origin, read())) return;
    node('cancel-plan').hidden = !checked?.canCancel || !!checked.draftOnly && !externalMode && !shown && !node('result').childElementCount;
    node('cancel-plan').toggleAttribute('data-urgent', !!(checked?.isolation || checked?.previewOnly || checked?.external?.foreign));
    node('cancel-plan').textContent = checked?.isolation ? '取消并隔离旧购卡' : checked?.external?.foreign ? '核对并取消旧贡献' : '取消当前计划';
    node('cancel-note').hidden = !!checked?.draftOnly || !checked?.canCancel && !checked?.reason;
    if (checked?.isolation) {
      const { definitionId, phase } = checked.isolation;
      const stage = { 'buy-pending': '买入结果待确认', bought: '已买入，待入库', 'move-pending': '移入结果待确认', club: '原记录已入库' }[phase];
      renderTarget(checked.challenge);
      node('cancel-note').textContent = `旧购卡（版本 ${definitionId}，${stage}）。可取消旧计划，保留交易记录。隔离的卡不再投入，本题不再补买对应版本。不会退款、移卡或贡献；新预算另行确认。`;
    } else if (checked?.external) {
      const old = checked.external;
      node('cancel-note').textContent = (old.foreign ? '另一题' : '本题') + `的外部卡计划（Set ${old.setId} / 子题 ${old.challengeId}），回执 ${number(old.receiptScore)} 分。`
        + (old.pendingWriteCount ? '先只读核对。' : '')
        + (old.foreign && old.pendingWriteCount ? '卡已消耗但积分不符时，隔离旧题和相关卡片。' : '')
        + '取消将放弃剩余贡献及补位移卡，不会再耗卡。';
      if (node('archive-history').dataset.kind === 'contribution') {
        node('archive-history').hidden = true; node('history-note').hidden = true;
        if (old.foreign) node('status').textContent = '旧贡献任务尚未结束。可点击“核对并取消旧贡献”，再重新规划。';
      }
    } else if (checked?.previewOnly) {
      renderTarget(checked.challenge);
      node('cancel-note').textContent = '可取消并重新计算。原记录将保留，核对前新方案仅供预览。';
    } else if (checked?.canCancel && !checked.draftOnly) {
      const { savedScore, contributionScore, challenge } = checked;
      const separate = Number.isSafeInteger(contributionScore) && contributionScore !== savedScore;
      const drift = challenge && Number.isSafeInteger(savedScore) && (savedScore !== challenge.submittedScore || separate);
      if (drift) {
        node('cancel-plan').setAttribute('data-urgent', '');
        renderTarget(challenge);
      }
      const history = separate ? `旧购卡计划 ${number(savedScore)} 分，另一次贡献 ${number(contributionScore)} 分` : `旧计划 ${number(savedScore)} 分`;
      node('cancel-note').textContent = (drift ? `${history}，当前页面 ${number(challenge.submittedScore)} 分。` : '')
        + '取消只归档本题计划，保留 EA 积分和交易记录，不退款、不耗卡。新预算需重新确认。';
    } else if (checked?.reason) node('cancel-note').textContent = `暂不能取消：${streamlinedExecutionMessage(checked.reason)}`;
  };
  const finishAction = async serial => {
    try { await offerCancellation(serial); }
    finally { if (serial === opened || !origin) setBusy(false); }
  };
  on('cancel-plan', async () => {
    if (busy || node('cancel-plan').hidden || !same(origin, read())) return;
    const serial = opened; setBusy(true);
    try {
      node('status').textContent = '正在核对旧记录，不会购买、移卡或贡献…';
      const outcome = await session.cancelPlan();
      if (serial !== opened) return;
      node('status').textContent = streamlinedExecutionMessage(outcome.reason);
      if (outcome.status !== 'cancelled') return;
      clearRendered(); shown = null; selected.clear(); node('result').replaceChildren(); node('contribute').hidden = true;
      node('review-stock').hidden = true; resetProgress();
      if (externalMode) {
        node('external-prepare').hidden = true;
        node('status').textContent = outcome.previewOnly ? '已退出预览，旧记录尚未核实。可刷新列表重新选卡，核实前不能贡献。'
          : '计划已取消，已确认的积分保留。请点击“刷新列表”重新选卡。';
      }
      if (outcome.isolated) {
        node('status').textContent = '旧题积分与回执不同，已隔离旧题及相关卡片，未标记成功。本题可' + (externalMode ? '刷新列表重新选卡。' : '重新生成方案。');
      } else if (outcome.external && outcome.previewOnly) {
        node('status').textContent = '已退出预览，旧贡献未能核实：' + streamlinedExecutionMessage(outcome.localReason);
      } else if (outcome.external?.foreign) {
        node('status').textContent = '旧贡献已核对并结束，当前题积分未变。请点击' + (externalMode ? '“刷新列表”重新选卡。' : '“生成方案”重新规划。');
      }
      renderTarget(outcome.challenge);
      try { renderSetOverview(session.readSetOverview?.() ?? null); } catch { renderSetOverview(null); }
    } catch (error) { if (serial === opened) node('status').textContent = streamlinedExecutionMessage(safeReason(error)); }
    finally { await finishAction(serial); }
  });
  on('review-stock', () => {
    const review = shadow.querySelector('[data-inventory-review]');
    if (review) { review.open = true; review.scrollIntoView({ block: 'start' }); }
  });
  entry.addEventListener('click', async event => {
    if (!event.isTrusted || disposed || busy) return;
    update(); if (!target) return;
    setExternalMode(false); shown = null; resetProgress(); session.clearPreview?.(); renderSetOverview(null);
    origin = target; const serial = ++opened; dialog.showModal(); node('status').textContent = '读取当前需求…'; node('result').replaceChildren(); node('contribute').hidden = true; clearRendered();
    setBusy(true);
    try {
      const result = await session.readSettings(); if (serial !== opened) return;
      const c = result.challenge, s = result.settings;
      renderTarget(c);
      try { renderSetOverview(session.readSetOverview?.() ?? null); } catch { renderSetOverview(null); }
      applySettings(s);
      node('status').textContent = '规划不会选卡或提交。'; selectScope(false);
    } catch (error) { if (serial === opened) node('status').textContent = safeReason(error); }
    finally { await finishAction(serial); }
  });
  const readExternal = async () => {
    const serial = opened; setBusy(true); clearRendered(); session.clearPreview?.(); resetProgress();
    shown = null; node('result').replaceChildren(); node('contribute').hidden = true; node('external-prepare').hidden = false;
    node('status').textContent = '读取当前外部库存…';
    try {
      const result = await session.readSettings(); if (serial !== opened) return;
      renderTarget(result.challenge);
      const snapshot = await session.readExternalInventory(result.settings); if (serial !== opened) return;
      if (snapshot.status !== 'observed') { node('status').textContent = streamlinedExecutionMessage(snapshot.reason, null, snapshot.protectionFailure); return; }
      externalList = renderStreamlinedExternalSelection({ document, parent: node('result'), snapshot, renderCard,
        isBusy: () => busy, onSelection: keys => { node('external-prepare').disabled = busy || !keys.length; } });
      node('status').textContent = '选择球员后查看完整贡献顺序；此处不移动、不购买、不贡献。';
    } catch (error) { if (serial === opened) node('status').textContent = streamlinedExecutionMessage(safeReason(error)); }
    finally { await finishAction(serial); }
  };
  externalEntry.addEventListener('click', async event => {
    if (!event.isTrusted || disposed || busy) return;
    update(); if (!target) return;
    origin = target; ++opened; setExternalMode(true); dialog.showModal(); await readExternal();
  });
  on('external-refresh', () => { if (!busy && origin && same(origin, read())) return readExternal(); });
  on('save', async () => {
    if (busy) return; setBusy(true);
    try { await session.saveSettings(config(), global); node('status').textContent = global ? '全局默认设置已保存。当前 SBC 独立设置优先。' : '当前 SBC 设置已保存。'; }
    catch (error) { node('status').textContent = safeReason(error); } finally { setBusy(false); }
  });
  const renderResult = result => {
      clearRendered(); node('result').replaceChildren(); node('contribute').hidden = true; shown = null;
      node('review-stock').hidden = true;
      const renderTransfer = output => {
        const transfer = result.inventorySelection?.transfer;
        if (!transfer) return;
        const used = result.items?.filter(item => item.source === 'inventory' && item.pile === 'transfer').length ?? 0;
        add(output, 'small', transfer.selected
          ? `转会列表：读取 ${number(transfer.readCount)} 张 · 合规 ${number(transfer.eligibleCount)} 张 · 本方案采用 ${number(used)} 张。${transfer.clubConflicts ? `已跳过 ${number(transfer.clubConflicts)} 张 Club 已有同版本的转会卡。` : ''}仍在拍卖中或已售的卡不计入。`
          : '转会列表未纳入：如要计算自己的待售/流拍库存，请勾选「转会列表」后重新生成。仍在拍卖中或已售的卡不计入。');
        if (!transfer.selected && result.inventorySelection.eligibleCount === 0 && !externalMode && !result.record
            && !result.recoveryAttempted && !['cancelled', 'completed'].includes(result.status)) {
          const serial = opened, button = add(output, 'button', '纳入转会列表重新预览');
          button.type = 'button';
          button.addEventListener('click', event => {
            if (event.isTrusted && serial === opened && !externalMode) void solve(undefined, { includeTransfer: true });
          });
        }
      };
      const renderSupply = output => {
        if (result.excludedNoSupply > 0) add(output, 'small',
          `已跳过 ${number(result.excludedNoSupply)} 个最近在相同或更低限价内搜空的版本。`);
      };
      const renderBudgetOffer = output => {
        const offer = result.budgetOffer;
        if (!offer || result.record || result.plan?.status === 'ready') return;
        const details = add(output, 'details'), summary = add(details, 'summary', '追加预算');
        summary.dataset.budgetAdditionEntry = '';
        add(details, 'small', `已记录购卡 ${number(offer.spent)} 金币 · 当前剩余预算 ${number(offer.remaining)} 金币。追加只计算当前 SBC 的剩余积分；预览不保存预算、不买卡、不贡献。`);
        const label = add(details, 'label', '追加金额（金币）'), amount = add(label, 'input');
        amount.type = 'number'; amount.min = '1'; amount.step = '1'; amount.dataset.additionalBudget = '';
        const replan = add(details, 'button', '按追加金额预览'); replan.type = 'button';
        replan.addEventListener('click', event => {
          if (!event.isTrusted || busy) return;
          const value = Number(amount.value);
          if (!/^\d+$/.test(amount.value) || !Number.isSafeInteger(value) || value <= 0) {
            node('status').textContent = streamlinedExecutionMessage('FC27_STREAMLINED_BUDGET_ADDITION_INVALID');
            return;
          }
          void solve(value);
        });
      };
      if (!result.plan) {
        const output = node('result');
        if (result.reason === 'FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT' && Number.isSafeInteger(result.remainingBudget)) {
          const limit = result.belowMinimumBuyPrice ? `低于最低买价（${number(STREAMLINED_MIN_BUY_PRICE)} 金币），未查询市场` : '本轮没有预算内的可用补卡';
          add(output, 'div', `${result.budgetAddition ? '追加后预览额度' : '原购卡预算剩余'} ${number(result.remainingBudget)} 金币，${limit}。未买卡、未贡献。`).className = 'result-summary';
        } else if (result.reason === 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY' && result.excludedNoSupply > 0) {
          add(output, 'div', `按当前 ${number(result.remainingBudget)} 金币上限换不到其他补卡。已排除刚搜空的版本，未买卡、未贡献。`).className = 'result-summary';
        } else if (result.reason === 'FC27_STREAMLINED_QUOTES_UNAVAILABLE') {
          add(output, 'div', '报价读取失败或已过期，未生成方案。请检查所选报价来源连接后重新生成。').className = 'result-summary';
          add(output, 'small', `${String(result.quoteSource).toUpperCase()} · ${result.quoteReadError}`);
        } else if (result.reason === 'FC27_STREAMLINED_MARKET_UNAVAILABLE') {
          add(output, 'div', streamlinedMarketMessage(result)).className = 'result-summary';
          if (result.marketError) add(output, 'small', `补卡候选读取失败：${result.marketError}`);
        } else if (result.missingPurchase) {
          add(output, 'div', '旧购卡未核实，未生成新方案。').className = 'result-summary';
        } else if (result.reason) {
          add(output, 'div', `未生成方案：${streamlinedExecutionMessage(result.reason, null, result.protectionFailure)}`).className = 'result-summary';
          if (['FC27_STREAMLINED_PROTECTION_UNVERIFIED', 'FC27_STREAMLINED_FSU_NOT_READY'].includes(result.reason)) add(output, 'small', `${result.reason}${result.protectionFailure?.phase ? ` · ${result.protectionFailure.phase}` : ''}`);
        }
        renderBudgetOffer(output); renderSupply(output); renderTransfer(output); return;
      }
      shown = result;
      renderTarget(result.plan.challenge, result.record?.submittedScore);
      const marketRun = result.plan.route?.groups?.some(group => group.source === 'market') === true;
      const orderedExternal = result.externalSelection === true;
      const addition = result.plan.execution?.budgetAddition;
      node('contribute').textContent = marketRun ? result.record ? '继续原方案购买并贡献'
        : addition ? '确认追加并购买贡献' : '按方案购买并贡献' : orderedExternal ? '按顺序贡献' : '贡献所选批次';
      const output = node('result'), p = result.progress;
      const budgetPartial = result.plan.execution?.budgetPartial === true;
      if (result.plan.execution?.quoteLimited === true) {
        const warning = add(output, 'section'); warning.className = 'inventory-warning';
        add(warning, 'strong', '报价覆盖不完整：待确认方案，不保证全库存/全市场最低价。');
        for (const [key, label] of [['inventory', '库存'], ['market', '补卡']]) {
          const coverage = result.quoteCoverage?.[key];
          if (coverage) add(warning, 'small', `${label}版本报价：有效 ${number(coverage.valid)} / ${number(coverage.requested)} · 失败 ${number(coverage.failed)} · 缺失/过期 ${number(coverage.missing)}；未取得有效报价的卡不参加本方案。`);
        }
        add(warning, 'small', '请核对报价覆盖、库存清单和购买范围；点击执行按钮即确认当前显示内容，无需额外勾选。');
      }
      const inventoryReview = add(output, 'details'); inventoryReview.className = 'inventory-review'; inventoryReview.dataset.inventoryReview = ''; inventoryReview.open = true;
      const inventorySummary = add(inventoryReview, 'summary'), inventoryList = add(inventoryReview, 'div');
      let inventoryPage = 0;
      const updateInventoryReview = () => {
        inventoryList.replaceChildren();
        const rows = streamlinedInventoryPreview(result.plan, [...selected], result.record);
        const consumed = rows.filter(item => item.consumed).length, missing = rows.filter(item => item.missing).length;
        const remaining = rows.length - consumed - missing;
        inventorySummary.textContent = `本方案将消耗的现有库存卡：${number(remaining)} 张${consumed ? ` · 已消耗 ${number(consumed)} 张` : ''}${missing ? ` · 库存缺失，已跳过 ${number(missing)} 张` : ''}`;
        node('review-stock').textContent = `查看库存（${number(remaining)} 张）`; node('review-stock').hidden = !remaining;
        if (!rows.length) { add(inventoryList, 'small', '当前路线/已选批次不消耗现有库存卡。'); return; }
        if (result.plan.policy?.protectFsuLockedPlayers !== true || result.plan.policy?.protectActiveSquad !== true) {
          add(inventoryList, 'small', '旧方案的保护标记未更新；执行前会按当前锁卡和主阵容重新复核。请先逐张核对库存清单。').className = 'inventory-warning';
        }
        inventoryPage = Math.min(inventoryPage, Math.max(0, Math.ceil(rows.length / 50) - 1));
        for (const item of rows.slice(inventoryPage * 50, (inventoryPage + 1) * 50)) {
          const row = add(inventoryList, 'div'); row.className = `inventory-row${item.consumed ? ' consumed' : ''}`;
          add(row, 'strong', number(item.rating));
          const text = add(row, 'div'); add(text, 'strong', item.name ?? `版本 ${item.definitionId}（姓名未取得）`);
          const pile = { club: 'Club', storage: 'SBC 仓库', unassigned: '未分配 → Club', transfer: '转会列表 → Club' }[item.pile] ?? '来源未核验';
          add(text, 'small', `${pile} · ${number(item.points)} 分 · ${item.price == null ? '估值未知' : `估值 ${number(item.price)} 金币`} · ${item.missing ? '库存缺失，已跳过' : item.consumed ? '已消耗' : '将消耗'}`);
        }
        if (rows.length > 50) {
          add(inventoryList, 'small', `显示 ${inventoryPage * 50 + 1}–${Math.min((inventoryPage + 1) * 50, rows.length)} / ${rows.length} 张`);
          for (const [label, delta] of [['上一页', -1], ['下一页', 1]]) {
            const button = add(inventoryList, 'button', label); button.type = 'button';
            button.disabled = delta < 0 ? inventoryPage === 0 : (inventoryPage + 1) * 50 >= rows.length;
            button.addEventListener('click', () => { inventoryPage += delta; updateInventoryReview(); });
          }
        }
      };
      if (marketRun) {
        const label = add(output, 'label', '购卡总预算（金币）'), budget = add(label, 'input');
        budget.type = 'number'; budget.min = '0'; budget.step = '1'; budget.dataset.purchaseBudget = '';
        const proposal = streamlinedPurchaseBudgetPreview(result.plan);
          const replanBudget = result.plan.execution?.replanBudget;
          budget.value = String(result.record?.budget ?? replanBudget ?? proposal.budget);
          if (result.record || replanBudget !== undefined) { budget.dataset.settled = 'true'; budget.disabled = true; }
        add(output, 'small', result.record
          ? `执行预算已冻结：${number(result.record.budget)} 金币；累计已花 ${number(streamlinedTotalPurchaseSpent(result.record))}，本轮剩余 ${number(result.record.budget - result.record.spent)}。继续使用原任务和原单卡上限，不因重新生成而增加预算。`
            : addition ? `已记录购卡 ${number(result.plan.execution.priorPurchaseSpent)} 金币 · 原剩余 ${number(addition.priorRemaining)} + 拟追加 ${number(addition.amount)} = 新可用上限 ${number(replanBudget)} 金币。仅预览；确认执行才生效。`
              : replanBudget !== undefined ? `沿用原任务剩余预算：${number(replanBudget)} 金币；已花金币没有返还或重置。请先核对新方案再确认。`
              : `预算明细：单卡上限合计 ${number(proposal.base)} + 15% 替代预留 ${number(proposal.reserve)} = 建议总预算 ${number(proposal.budget)} 金币。预留仅用于授权市场池内换卡，不提高单卡限价，也不要求花完。`);
        add(output, 'small', `每卡最多尝试 ${number(result.plan.execution?.purchaseAttempts ?? 3)} 次 · 部分批次等待上限 ${number((result.plan.execution?.partialWaitMs ?? 60000) / 1000)} 秒（本批无更多候选时跳过）· 每次点击授权最长 30 分钟；到期保留进度。`);
        const scope = result.plan.execution?.purchaseScope;
        if (scope) {
          const pool = add(output, 'details'), rows = scope.groups.flatMap(group => group.items);
          add(pool, 'summary', `授权市场替代池：${number(rows.length)} 个版本`);
          add(pool, 'small', '同评分、同积分有至少三个版本报价时，低于第三低报价的版本各按一张估算。买不到时按已授权预算和单卡上限换卡，同批可一起贡献。库存仅使用清单中选定的卡。直接贡献的 Club 或 SBC 仓库卡确认缺失时，先贡献其余已就绪材料，再用本池补分。');
          for (const item of rows) add(pool, 'small', `${item.name ?? `版本 ${item.definitionId}`} · ${item.rating} OVR · ${number(item.points)} 分 · 估价 ${number(item.price)} · 上限 ${number(item.purchaseMaxBuy)} 金币`);
        }
      }
      if (result.routes?.length) {
        const routes = add(output, 'div'); routes.className = 'route-list';
        for (const route of result.routes) {
          const button = add(routes, 'button', streamlinedRouteSummary(route));
          button.type = 'button'; button.style.cssText = 'display:block;width:100%;text-align:left;margin:6px 0';
          button.setAttribute('aria-pressed', String(route.id === result.selectedRoute));
          button.addEventListener('click', async event => {
            if (!event.isTrusted || busy) return; const serial = opened; setBusy(true);
            try { const next = await session.selectRoute(route.id); if (serial === opened) { renderResult(next);
              node('status').textContent = next.plan?.execution?.quoteLimited === true ? '报价覆盖不完整：请核对清单，点击执行即确认；尚未购买或贡献。'
                : next.reason ?? '已选择路线，未购买或贡献。'; } }
            catch (error) { if (serial === opened) node('status').textContent = safeReason(error); }
            finally { await finishAction(serial); }
          });
        }
      }
      if (result.record && !marketRun) {
        const waiting = result.record.submittedScore >= p.target ? []
          : result.record.batches.flatMap((batch, index) => batch.state === 'waiting' ? result.plan.batches[index] : []);
        const uncertain = result.record.batches.filter(batch => ['pending', 'unknown'].includes(batch.state)).length;
        add(output, 'div', `已确认 ${number(result.record.submittedScore)} 分 · 待贡献 ${number(waiting.length)} 张 / ${number(waiting.reduce((sum, ref) => sum + ref.points, 0))} 分 · 当前还差 ${number(Math.max(0, p.target - result.record.submittedScore))} 分${uncertain ? ` · ${number(uncertain)} 批待核对` : ''}`).className = 'result-summary';
      } else add(output, 'div', marketRun && result.record
        ? `${result.executionReason === 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY' ? '原方案已暂停（限价内无货）' : '原方案续做'} · 已确认 ${number(result.record.submittedScore)} / ${number(result.plan.challenge.targetScore)} 分 · 还差 ${number(Math.max(0, result.plan.challenge.targetScore - result.record.submittedScore))} 分`
        : budgetPartial ? `${addition ? '追加预算后预计可补' : result.searchComplete ? '原预算内可补' : '原预算内已找到'} ${number(p.added)} 分 · 预计购卡 ${number(result.purchaseCost)} 金币 · 执行后还差 ${number(p.remaining)} 分`
          : `${result.status === 'ready' ? '预计达标' : '部分方案'} · ${number(p.submitted)} 已提交 + ${number(p.added)} 本次 · 还差 ${number(p.remaining)} / 超额 ${number(p.excess)}`).className = 'result-summary';
      if (budgetPartial && !result.record) add(output, 'small', '基于本轮合规库存和参考报价；供货和成交价未确认。点击执行只授权本部分方案，不会自动加买其他批次。');
      if (!marketRun && result.marketBudgetLimited && Number.isSafeInteger(result.remainingBudget)) {
        add(output, 'small', addition ? '本方案只用合规库存，不消耗或追加购卡预算。'
          : `原购卡预算剩余 ${number(result.remainingBudget)} 金币，本方案只用合规库存，不买卡。`);
      }
      renderBudgetOffer(output);
      renderSupply(output);
      renderTransfer(output);
      const total = result.materialValue == null ? null : result.purchaseCost + result.materialValue;
      const inventoryFirst = result.plan.objective === 'inventory-first';
      const quoteLabel = result.belowMinimumBuyPrice ? '余额低于最低买价 · 未查询市场报价'
        : inventoryFirst && !marketRun ? '库存优先 · 未查询市场报价' : String(result.quoteSource).toUpperCase();
      add(output, 'small', `总材料价值 ${number(total)} 金币 · 待购 ${number(result.purchaseCost)} 金币 · 已有材料估值 ${number(result.materialValue)} · ${quoteLabel} · ${number(result.items.length)} 张 / ${number(result.batches.length)} 批`);
      if (orderedExternal) {
        add(output, 'small', '每选一张最多贡献一张。有 Club 同版本时先贡献 Club 卡，再移入所选外部卡。同版本最后移入的一张留在 Club。Club 原来没有同版本时，移入并贡献所选卡。');
        if (result.selectedCount !== undefined) add(output, 'small', `选中外部卡 ${number(result.selectedCount)} 张 · Club 前置 ${number(result.prerequisiteCount)} 张${result.omittedExternalCount ? ` · 达标后不再投入的外部卡 ${number(result.omittedExternalCount)} 张` : ''}`);
      } else if (inventoryFirst) add(output, 'small', '先用合规 SBC Storage，再用 Club 材料；库存不足才补卡，原材料保护不变。');
      if (result.policy) {
        const stats = result.inventoryStats;
        const pileLabels = { club: 'Club', storage: 'SBC 仓库', unassigned: '未分配', transfer: '转会列表' };
        const pileText = stats?.byPile ? ['club', 'storage', 'unassigned', 'transfer'].map(pile => `${pileLabels[pile]} ${number(stats.byPile[pile] ?? 0)}`).join(' / ') : 'Club / SBC 仓库';
        const raw = stats?.rawByPile ? ` · 原始 ${number(stats.rawByPile.club)} / ${number(stats.rawByPile.storage)}` : '';
        add(output, 'small', `FSU 仅不可交易：${result.policy.onlyUntradeable ? '开启' : '关闭'} · 读取库存：${pileText}${raw}`);
        add(output, 'small', result.policy.protectFsuLockedPlayers && result.policy.protectActiveSquad
          ? '锁卡保护：开启 · 当前主阵容保护：开启（首发/替补/预备）'
          : '旧方案：执行前重新核验当前锁卡与主阵容保护。');
      }
      if (!result.searchComplete) add(output, 'small', '搜索已达预算；显示最佳已知方案，不代表全局最优。');
      if (!result.poolComplete) add(output, 'small', '基于当前可读取库存；未确认全量库存。');
      if (result.marketPending) add(output, 'small', '当前未接入可验证的市场候选；此结果仅包含库存。');
      if (result.quoteReadError) add(output, 'small', `报价读取未完成：${result.quoteReadError}`);
      if (result.marketError) add(output, 'small', `补卡候选读取未完成：${result.marketError}`);
      if (result.unknownValueCount) add(output, 'small', `${result.unknownValueCount} 张材料估值未知，不能视作零价。`);
      const needsMove = index => orderedExternal && pendingStreamlinedReplacement(result.record, result.record?.batches?.[index]);
      const settled = index => !!result.record && !needsMove(index) && (result.record.submittedScore >= p.target
        || (marketRun ? result.record.completed === true : result.record.batches?.[index]?.state !== 'waiting'));
      const consumedIds = new Set(result.items.map(item => item.id));
      selected = new Set(result.batches.map((_, index) => index).filter(index => !settled(index)));
      const selection = add(output, 'output'); selection.dataset.selection = '';
      const updateSelection = () => {
        const items = [...selected].flatMap(index => needsMove(index) ? [] : result.batches[index]);
        const points = items.reduce((sum, item) => sum + item.points, 0);
        selection.textContent = marketRun ? '点击执行将授权此目标、总预算、市场替代池/每卡上限及所选库存卡；下方批次仅为预估。'
          : `已选 ${selected.size} 批 · ${items.length} 张 · ${number(points)} 分 · 还差 ${number(Math.max(0, p.target - (result.record?.submittedScore ?? p.submitted) - points))}`;
        if (marketRun && result.record) {
          const r = result.record, rows = r.entries ?? [];
          selection.textContent += `\n已确认 ${number(r.submittedScore)} / ${number(p.target)} 分 · 本次已花 ${number(r.spent)} / ${number(r.budget)} 金币${r.plan?.execution?.priorPurchaseSpent ? ` · 累计 ${number(streamlinedTotalPurchaseSpent(r))}` : ''}`
            + `\n已购待入库 ${rows.filter(e => ['bought', 'move-pending'].includes(e.state)).length} 张 · 已就绪 ${rows.filter(e => ['ready', 'club'].includes(e.state)).length} 张 · 已贡献 ${r.consumedIds?.length ?? 0} 张`;
        }
        node('contribute').disabled = busy || !contributionReady();
        updateInventoryReview();
      };
      updateSelection();
      const generation = renderGeneration;
      result.batches.forEach((batch, index) => {
        const details = add(output, 'details'); details.open = index === 0;
        const summary = add(details, 'summary'), choice = add(summary, 'input'); choice.type = 'checkbox'; choice.checked = !settled(index);
        // Market routes are frozen as one complete purchase/contribution plan;
        // projected batches are informational and cannot be approved alone.
        if (marketRun || orderedExternal) choice.hidden = true;
        choice.dataset.settled = String(settled(index)); choice.disabled = busy || settled(index);
        choice.setAttribute('aria-label', `选择第 ${index + 1} 批`);
        choice.addEventListener('click', event => event.stopPropagation());
        choice.addEventListener('change', () => { if (marketRun || orderedExternal) return; if (choice.checked) selected.add(index); else selected.delete(index); updateSelection(); });
        const pending = batch.filter(item => item.source === 'market');
        summary.append(document.createTextNode(` 第 ${index + 1} 批 · ${number(batch.length)} 张（库存 ${batch.length - pending.length} / 待购 ${pending.length}) · ${number(batch.reduce((sum, i) => sum + i.points, 0))} 分 · 待购 ${number(pending.reduce((sum, item) => sum + item.price, 0))} 金币`));
        let populated = false;
        const populate = () => {
          if (populated || !details.open || generation !== renderGeneration || disposed) return;
          populated = true;
          const list = add(details, 'div'); list.className = 'player-list';
          for (const item of batch) {
            const row = add(list, 'div'); row.className = 'player-row';
            renderCard(row, item, generation);
            const text = add(row, 'div'); text.className = 'player-text';
            add(text, 'strong', item.name ?? `版本 ${item.definitionId}`);
            if (item.replaceWith) add(text, 'span', `确认后从 ${item.replaceWith.pile === 'transfer' ? 'Transfer' : 'Unassigned'} 移入同版本 #${item.replaceWith.id} · ${consumedIds.has(item.replaceWith.id) ? '下批贡献' : '留在 Club'}`);
            add(text, 'span', `${number(item.rating)} OVR · ${number(item.points)} 分`);
            add(text, 'span', item.source === 'market'
              ? '待购 · 市场概念卡'
              : item.pile === 'storage' ? 'SBC 仓库 · 已有'
                : item.pile === 'unassigned' ? '未分配 → Club · 已有'
                  : item.pile === 'transfer' ? '转会列表 → Club · 已有' : 'Club · 已有');
            const points = add(row, 'span', `${number(item.points)} 分`); points.className = 'player-points';
            const price = add(row, 'span', item.price == null ? '估值未知' : `${number(item.price)} 金币`);
            price.className = 'player-price'; price.title = item.source === 'market' ? '待购估价' : '库存材料估值';
            if (item.source === 'market') add(price, 'small', `上限 ${number(item.purchaseMaxBuy)}`);
          }
        };
        details.addEventListener('toggle', populate); populate();
      });
      const skipped = Object.entries(result.excluded ?? {}).map(([key, count]) => `${key}: ${count}`).join(' · ');
      if (skipped) { const details = add(output, 'details'); add(details, 'summary', '材料排除原因'); add(details, 'small', skipped); }
      if (result.policy?.goldRange?.[1] < 99) {
        add(output, 'small', `FSU 金卡上限 ${number(result.policy.goldRange[1])}：高于该上限的库存卡受保护，不会自动投入；市场补卡仍按独立市场上限。`);
      }
      const stock = result.inventorySelection, exclusionBuckets = stock?.buckets;
      if (stock) {
        const reserved = stock.reservedCount ?? 0;
        const used = result.items?.filter(item => item.source === 'inventory').length ?? 0;
        add(output, 'small', `本次库存快照：读取 ${number(stock.readCount + reserved)} 张 · 可用 ${number(stock.eligibleCount)} 张 · 本方案使用 ${number(used)} 张${reserved ? ` · 旧记录保留 ${number(reserved)} 张` : ''}。${stock.eligibleCount === 0 ? '当前没有通过筛选的库存卡。' : ''}`);
      }
      if (Array.isArray(exclusionBuckets) && exclusionBuckets.length) {
        const details = add(output, 'details');
        add(details, 'summary', `库存筛选排除 ${number(stock.readCount - stock.eligibleCount)} 张`);
        const labels = {
          'points-unknown': '积分未验证', rating: '超出库存评分范围或评分未知', 'transfer-club-conflict': '转会卡在 Club 已有同版本',
          'fsu-gold-range': '不在 FSU 金卡评分范围',
          special: '特殊卡或卡种未确认', evolution: '进化卡或进化状态未确认', cosmetic: '装饰卡或状态未确认',
          academy: '学院卡或状态未确认', protected: '受保护的卡', league: '排除的联赛或联赛未知',
          concept: '概念卡或状态未确认', trade: '交易状态不符', loan: '租借或使用期限未确认',
          untradeable: 'Only Untradeable 不满足',
          pile: '不支持的库存位置',
          locked: 'FSU 手动锁卡保护',
          'active-squad': '当前主阵容保护',
          'eligibility-ineligible': '不符合 SBC 条件',
          'eligibility-unknown': 'SBC 资格未确认',
        };
        add(details, 'small', Object.entries(stock.excluded ?? {}).map(([reason, count]) =>
          `${labels[reason] ?? reason} ×${number(count)}`).join(' · '));
        add(details, 'small', exclusionBuckets.map(bucket =>
          `${labels[bucket.reason] ?? bucket.reason} · ${bucket.pile === 'storage' ? 'Storage' : bucket.pile === 'club' ? 'Club' : bucket.pile} · ${bucket.rating == null ? '评分未知' : `${number(bucket.rating)}级`} ×${number(bucket.count)}`
        ).join('; '));
      }
      add(output, 'small', streamlinedConfirmedContribution(result)?.message ?? (result.liveExecutionEnabled ? (marketRun
        ? '点击后按当前路线逐批搜卡、买断、入 Club 并贡献；实际成交不超过每张卡的冻结上限。'
        : orderedExternal ? '点击后将永久消耗上方贡献清单中的卡。标明“留在 Club”的副本仅移入。'
        : '点击贡献将永久消耗所选批次的卡片；可以分批贡献，停止会等待当前批次核对完成。')
        : `当前不能贡献：${streamlinedExecutionMessage(result.executionReason, result.executionRecovery)}`)); node('contribute').hidden = false;
  };
  on('external-prepare', async () => {
    if (busy || !externalList?.keys().length || !origin || !same(origin, read())) return;
    const keys = externalList.keys(), serial = opened; setBusy(true);
    try {
      const result = await session.planExternalSelection(keys); if (serial !== opened) return;
      node('external-prepare').hidden = true;
      renderResult(result);
      node('status').textContent = result.plan ? '贡献预览已生成，尚未移动或消耗。请核对 Club 前置及所选外部卡。'
        : streamlinedExecutionMessage(result.reason);
      if (result.historyAction) showOutcome(result);
    } catch (error) { if (serial === opened) node('status').textContent = streamlinedExecutionMessage(safeReason(error)); }
    finally { await finishAction(serial); }
  });
  const solve = async (additionalBudget, { includeTransfer = false } = {}) => {
    if (busy || !origin || !same(origin, read())) return;
    resetProgress(); node('review-stock').hidden = true;
    const serial = opened; shown = null; setBusy(true); clearRendered(); node('result').replaceChildren(); node('contribute').hidden = true; node('status').textContent = '正在准备候选…';
    try {
      const settings = config();
      if (includeTransfer) {
        settings.mode = 'inventory';
        if (!settings.sources.includes('transfer')) settings.sources.push('transfer');
      }
      const result = await session.plan(settings, { additionalBudget, onProgress: p => {
        if (serial !== opened) return;
        const bar = shadow.querySelector('progress');
        if (p.phase === 'replan-progress' || p.phase === 'replan-storage') {
          bar.removeAttribute('value');
          node('status').textContent = p.phase === 'replan-progress' ? '正在核对 EA 最新积分…' : '正在刷新 Club 和 SBC 仓库…';
          return;
        }
        if (p.phase === 'inventory-reload') {
          bar.removeAttribute('value');
          node('status').textContent = '发现库存卡片标识冲突，正在通过 FSU 重新加载 Club 和 SBC 仓库…';
          return;
        }
        const stage = p.phase === 'market-quotes' && p.refresh ? '刷新过期补卡报价'
          : { quotes: '库存报价', 'replan-club': '重读 Club 库存', 'transfer-inventory': '读取转会列表', 'transfer-club-check': '核对转会卡的 Club 同版本', catalog: '候选分组', 'market-validation': '核对候选积分', 'market-quotes': '补卡报价' }[p.phase];
        bar.max = stage ? p.total || 1 : p.maxNodes || 1;
        bar.value = stage ? p.completed : p.nodes;
        node('status').textContent = stage ? `${stage} ${number(p.completed)} / ${number(p.total)}${p.source ? ` · ${String(p.source).toUpperCase()}` : ''}${Number.isFinite(p.elapsedMs) ? ` · 已等待 ${Math.floor(p.elapsedMs / 1000)} 秒` : ''}`
          : `搜索节点 ${number(p.nodes)} / ${number(p.maxNodes)} · 候选 ${number(p.candidates)} · ${number(p.elapsedMs)} ms`;
      } });
      if (serial !== opened) return;
      node('status').textContent = result.reason === 'FC27_STREAMLINED_REPLAN_PROGRESS_CHANGED' ? streamlinedExecutionMessage(result.reason)
        : result.executionReason === 'FC27_STREAMLINED_REPLAN_PREVIEW_ONLY'
        ? streamlinedExecutionMessage(result.executionReason) : streamlinedPurchaseResumeMessage(result) ?? (result.status === 'cancelled' ? '已停止。'
        : ['FC27_STREAMLINED_PURCHASE_BUDGET_LIMIT', 'FC27_STREAMLINED_BUDGET_ADDITION_UNAVAILABLE', 'FC27_STREAMLINED_BUDGET_ADDITION_INVALID'].includes(result.reason)
          ? streamlinedExecutionMessage(result.reason)
        : result.reason === 'FC27_STREAMLINED_PURCHASE_NO_SUPPLY' && result.excludedNoSupply > 0
          ? '本轮无预算内替代，已保留积分和金币，不需反复生成。'
        : result.plan && includeTransfer ? '库存预览已生成，尚未移卡、买卡或贡献。'
        : result.plan && result.budgetAddition
          ? '追加预算预览已生成，尚未购买或贡献。'
        : result.plan?.execution?.quoteLimited === true ? '部分报价可用：请核对库存消耗和价格，再确认是否执行。'
        : result.reason === 'FC27_STREAMLINED_FSU_NOT_READY'
          ? 'FSU 尚未就绪，请按上方提示检查后重试。'
          : result.reason === 'FC27_STREAMLINED_PROTECTION_UNVERIFIED'
            ? streamlinedExecutionMessage(result.reason, null, result.protectionFailure) : result.reason
            ?? { ready: '方案已生成，尚未购买或贡献。', partial: '部分方案已生成，请核对材料与剩余需求。', blocked: '未生成可执行方案。' }[result.status] ?? result.status);
      renderResult(result);
      if (result.recoveryAttempted || result.reason === 'FC27_STREAMLINED_PROGRESS_CHANGED') showOutcome(result);
    } catch (error) { if (serial === opened) node('status').textContent = streamlinedExecutionMessage(safeReason(error)); }
    finally { await finishAction(serial); }
  };
  on('solve', () => solve());
  const showOutcome = result => {
    if (result.reason === 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED' && !result.record) resetProgress();
    const canArchive = result.historyAction?.canArchive === true && typeof session.archiveHistory === 'function';
    const archiveBlocked = result.historyAction?.canArchive === false && result.historyAction.kind === 'contribution';
    node('archive-history').dataset.kind = result.historyAction?.kind ?? '';
    node('archive-history').hidden = !canArchive; node('history-note').hidden = !canArchive && !archiveBlocked;
    if (archiveBlocked) {
      const labels = {
        FC27_STREAMLINED_HISTORY_NO_CONFIRMED: '没有足够的已确认贡献证据。',
        FC27_STREAMLINED_HISTORY_CONTRIBUTION_PENDING: '仍有贡献请求结果未知，需要先核对回执。',
        FC27_STREAMLINED_HISTORY_PURCHASE_MATERIAL: '旧任务包含购入材料或未结清的购卡记录，需先核对旧采购任务。',
        FC27_STREAMLINED_HISTORY_RECEIPT_UNVERIFIED: '已确认标记缺少完整回执，或回执积分与记录不符。',
        FC27_STREAMLINED_HISTORY_PROGRESS_CHANGED: '旧任务出现过积分变化，尚不能确认实际贡献结果。',
        FC27_STREAMLINED_HISTORY_NO_REMAINDER: '没有可取消的未发送余批。',
        FC27_STREAMLINED_HISTORY_REMAINDER_DISPATCHED: '余批带有请求或回执痕迹，不能当作从未发送。',
      };
      node('history-note').textContent = `暂不能结束旧任务：${labels[result.historyAction.reason] ?? '旧任务状态未核验。'} 请保留记录并导出诊断，不必反复点击恢复。`;
    }
    if (canArchive) {
      const old = result.recovery ?? result.purchaseRecovery?.recovery ?? result.warning?.recovery;
      const name = typeof old?.name === 'string' ? `「${old.name.slice(0, 160)}」` : '';
      const contribution = result.historyAction.kind === 'contribution';
      node('archive-history').textContent = contribution ? '结束旧贡献余批并归档' : '退出并归档旧任务';
      node('history-note').textContent = contribution
        ? `旧 SBC（Set ${old?.setId ?? '?'} / Challenge ${old?.challengeId ?? '?'}）已确认 ${number(old?.confirmedBatches)} 批、未发送 ${number(old?.waitingBatches)} 批，没有未知请求。确认不再继续旧任务时，可结束余批；完整回执保留，不移动或消耗任何卡。`
        : `确认不再执行历史任务${name}（Set ${old?.setId ?? '?'} / Challenge ${old?.challengeId ?? '?'}）时，可退出活动队列。完整记录仍保留，不会把未知请求算作成功；其材料继续隔离。此操作不买卡、不移动、不贡献。`;
      if (result.historyAction.kind === 'restart') {
        node('archive-history').textContent = result.record?.inventoryReplanRequired ? '按最新库存重算' : '结束并保留预算';
        node('history-note').textContent = result.record?.inventoryReplanRequired
          ? '已确认原批未发送。按当前库存和剩余积分重算，旧回执与预算保留；这里只出方案，不买卡、不贡献。'
          : `要重新选卡，可结束本方案。已确认积分与购卡记录保留，已入库的卡可按当前库存规则重新选择。${result.record?.spent > 0 || result.record?.plan?.execution?.replanBudget !== undefined
            ? '同一 SBC 仍使用原剩余预算。' : '新方案的预算由你重新确认。'}`;
      }
      if (contribution && old?.replacementPending) node('history-note').textContent += ' 此记录还有外部卡待移入 Club。结束余批会取消后续移卡，可在原生库存手动移入。';
    }
    const confirmed = streamlinedConfirmedContribution(result);
    const previousCycle = result.reason === 'FC27_STREAMLINED_PREVIOUS_CYCLE_COMPLETED';
    if (executionProgress) {
      executionProgress.active = false; executionProgress.endedAt = now(); refreshClock();
      const record = result.record;
      if (record) {
        const spent = Number.isSafeInteger(record.spent) ? ` · 已花费 ${number(record.spent)} / ${number(record.budget)} 金币${record.plan?.execution?.priorPurchaseSpent ? ` · 累计 ${number(streamlinedTotalPurchaseSpent(record))}` : ''}` : '';
        node('final-progress').textContent = `${previousCycle ? '上一轮已确认' : '已确认'} ${number(confirmed?.submittedScore ?? record.submittedScore)} / ${number(confirmed?.targetScore ?? record.plan?.challenge.targetScore)} 分${spent}`;
        node('final-progress').hidden = false;
        const bar = shadow.querySelector('progress'); bar.max = record.plan?.challenge.targetScore || 1;
        if (confirmed || Number.isSafeInteger(record.submittedScore)) bar.value = confirmed?.submittedScore ?? record.submittedScore; else bar.removeAttribute('value');
      }
    }
    const labels = { completed: '目标已达成，奖励状态需另行核对。', partial: '本次贡献已确认，可继续剩余批次。',
      stopped: '已停止；已确认的成交和贡献保留，可核对并恢复。', recovered: '已恢复记录，未重复贡献。', observed: '已读取上次记录。', absent: '没有待恢复的贡献记录。',
      'recovery-required': '结果尚未确认，请核对并恢复；不会重复贡献。', rejected: 'EA 拒绝了本次贡献，请重新规划。' };
    node('status').textContent = result.missingPurchase ? '在 Club 和未分配中未能核实原卡。本次没有买卡、移卡或贡献。'
      : confirmed ? confirmed.message : streamlinedPurchaseResumeMessage(result) ?? (result.reason ? streamlinedExecutionMessage(result.reason, result.recovery, result.protectionFailure)
      : result.status === 'absent' ? '当前 SBC 没有待恢复的贡献记录，请点击“生成方案”。' : labels[result.status] ?? result.status);
    if (archiveBlocked && result.reason === 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED') {
      const old = result.recovery;
      node('status').textContent = `旧 SBC（Set ${old?.setId ?? '?'} / Challenge ${old?.challengeId ?? '?'}）尚未结束：已确认 ${number(old?.confirmedBatches)} 批、未发送 ${number(old?.waitingBatches)} 批、结果未知 ${number(old?.pendingWriteCount)} 批。阻断原因见下方。`;
    }
    if (canArchive && result.historyAction.kind === 'contribution'
        && result.reason === 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED') {
      node('status').textContent = '旧贡献任务尚有未发送余批。请先点击“结束旧贡献余批并归档”，再刷新列表重新选择；本次尚未移动或消耗卡片。';
    }
    if (result.warning?.reason === 'FC27_STREAMLINED_FOREIGN_PURCHASE_ISOLATED') {
      node('status').textContent = streamlinedExecutionMessage(result.warning.reason, result.warning.recovery);
    }
    if (result.replacementPending) node('status').textContent = `本批贡献已确认，外部卡移入 Club 待核对。请点击“核对并恢复”，再按顺序继续。原 SBC 已关闭时可在原生库存手动移入。\n${result.reason}`;
    if (result.reason === 'FC27_STREAMLINED_MATERIALIZE_MOVE_REJECTED') {
      const detail = [];
      if (['transfer', 'unassigned'].includes(result.source)) detail.push(result.source === 'transfer' ? 'Transfer' : 'Unassigned');
      if (Number.isSafeInteger(result.offset)) detail.push(`本批第 ${result.offset + 1} 张外部卡`);
      if (Number.isSafeInteger(result.definitionId)) detail.push(`版本 ${result.definitionId}`);
      if (Number.isSafeInteger(result.httpStatus)) detail.push(result.httpStatus === 0 ? '原生状态 0（未提供 HTTP 状态）' : `HTTP ${result.httpStatus}`);
      if (/^FC27_NATIVE_ERROR_\d{1,10}$/.test(result.localReason)) detail.push(`EA ${result.localReason.slice('FC27_NATIVE_ERROR_'.length)}`);
      if (detail.length) node('status').textContent += `\n${detail.join(' · ')}`;
    }
    if (result.record) {
      const score = confirmed?.submittedScore ?? result.record.submittedScore;
      renderTarget(result.record.plan.challenge, score, previousCycle ? '上一轮 ' : '');
    }
  };
  on('contribute', async () => {
    if (busy || !contributionReady()) return;
    const serial = opened, result = shown, indices = result.externalSelection
      ? result.batches.map((_, index) => index) : [...selected].sort((a, b) => a - b);
    const marketRun = result.plan.route?.groups?.some(group => group.source === 'market') === true;
    setBusy(true);
    beginProgress(result);
    try {
      const outcome = await session.contribute({ fingerprint: result.plan.fingerprint, batchIndices: indices, allowPartial: result.plan.status === 'partial',
        ...(marketRun ? { budget: Number(shadow.querySelector('[data-purchase-budget]').value) } : {}),
        acknowledgeQuoteCoverage: true, acknowledgeBudgetAddition: marketRun && !!result.plan.execution?.budgetAddition }, {
        onProgress: p => {
          if (serial !== opened) return;
          executionStep(p);
          if (Number.isSafeInteger(p.submittedScore)) {
            renderTarget(result.plan.challenge, p.submittedScore);
          }
          const materializeLabel = { 'checking-source': '检查外部卡', 'checking-club': '核对 Club',
            'journal-pending': '写入恢复记录', 'move-request': '请求移入 Club',
            'move-acknowledged': '移动回执已确认', 'club-readback': '核对 Club 回读', confirmed: '移入 Club 已确认' }[p.stage];
          if (marketRun || ['batch-cooldown', 'progress-backoff'].includes(p.phase)) {
            node('status').textContent = streamlinedExecutionProgress(p);
            const bar = shadow.querySelector('progress'); bar.max = p.targetScore || 1; bar.value = p.submittedScore;
            return;
          }
          const label = p.phase === 'materialize' && materializeLabel ? materializeLabel
            : { validation: '复核材料', materialize: '移入 Club', contribution: '贡献中', reconciliation: '核对回执', confirmed: '已确认' }[p.phase];
          node('status').textContent = `第 ${p.index + 1} 批 · ${label} · 已确认 ${number(p.submittedScore)} 分`;
          const bar = shadow.querySelector('progress'); bar.max = indices.length;
          bar.value = indices.indexOf(p.index) + (p.phase === 'confirmed' ? 1 : 0);
        },
      });
      if (serial !== opened) return;
      renderResult({ ...result, record: outcome.record, confirmation: outcome.confirmation,
        executionReason: outcome.reason ?? (outcome.status === 'completed' ? 'FC27_STREAMLINED_COMPLETED' : result.executionReason),
        liveExecutionEnabled: result.liveExecutionEnabled && ['partial', 'stopped', 'paused'].includes(outcome.status)
          && !['FC27_STREAMLINED_PURCHASE_NO_SUPPLY', 'FC27_STREAMLINED_BUDGET_PARTIAL_DONE'].includes(outcome.reason) });
      showOutcome(outcome);
    } catch (error) { if (serial === opened) showOutcome({ reason: safeReason(error) }); }
    finally { await finishAction(serial); }
  });
  on('recover', async () => {
    if (busy) return;
    const serial = opened;
    // Recovery can return absence, another target or an error. None of those
    // outcomes may leave the previous preview enabled for contribution.
    shown = null; selected.clear(); session.clearPreview?.(); clearRendered();
    if (externalMode) node('external-prepare').hidden = true;
    node('review-stock').hidden = true;
    node('result').replaceChildren(); node('contribute').hidden = true;
    setBusy(true);
    beginProgress(null, 'recovery');
    try {
      const outcome = await session.recover(); if (serial !== opened) return;
      if (outcome.preview) renderResult(outcome.preview);
      showOutcome(outcome);
    } catch (error) { if (serial === opened) showOutcome({ reason: safeReason(error) }); }
    finally { await finishAction(serial); }
  });
  on('archive-history', async () => {
    if (busy || node('archive-history').hidden) return;
    const serial = opened; setBusy(true);
    let replan = false;
    try {
      const outcome = await session.archiveHistory(); if (serial !== opened) return;
      if (outcome.status === 'archived') {
        replan = outcome.planFreshInventory === true;
        shown = null; selected.clear(); clearRendered(); node('result').replaceChildren();
        node('contribute').hidden = true; node('review-stock').hidden = true; resetProgress();
        shadow.querySelector('progress').hidden = true;
      }
      showOutcome(outcome);
    } catch (error) { if (serial === opened) showOutcome({ reason: safeReason(error) }); }
    finally { await finishAction(serial); }
    if (replan && serial === opened) await solve();
  });
  update(); const timer = schedule(update, 900);
  return Object.freeze({ dispose: () => { disposed = true; close(); unschedule(timer); entry.remove(); externalEntry.remove(); host.remove(); } });
}
