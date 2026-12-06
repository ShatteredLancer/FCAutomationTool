import { GALLERY_TTL_MS } from './fc27-gallery-catalog.js';
import { marketTrafficMessages } from '../../trading/market-traffic-messages.js';
import { diffGalleryCatalog } from '../../gallery/catalog.js';
import { createGalleryScoreQueue } from '../../gallery/score-queue.js';
import { GALLERY_SCORE_ENGINE } from '../../gallery/scoring.js';
import { galleryCategoryScoring } from '../../gallery/category-scoring.js';
import { planGalleryGrade, planGalleryGradeSteps } from '../../gallery/planner.js';
import { planGalleryJointSteps } from '../../gallery/joint-planner.js';
import { galleryRewardOptions } from '../../gallery/catalog-rewards.js';
import { runGalleryPlan } from '../../gallery/cooperative-plan.js';
import { reconcileGalleryTargets } from '../../gallery/targets.js';
import { browseGallerySets, orderGalleryCategories } from '../../gallery/browse.js';
import { filterGalleryCards, paginateGalleryCards, reconcileGallerySelection, selectCheapestGalleryCards, summarizeGallerySelection } from '../../gallery/selection.js';
import { previewGallerySelectionSteps, runGalleryGradeOverview } from '../../gallery/preview.js';
import { benchmarkGalleryPlans, planGallerySequentialSteps } from '../../gallery/benchmark.js';
import { planGalleryRemainderSteps, isGalleryPurchaseReplanSafe, replanableGalleryFailures } from '../../gallery/replan.js';
import { isGalleryOwned } from '../../gallery/planner.js';
import { galleryFirstOwnerHistoryAction } from '../../gallery/first-owner-history.js';
import { mountFc27BulkListView } from './fc27-bulk-list-view.js';
import { mountFc27FodderListView } from './fc27-fodder-list-view.js';
import { mountFc27FodderBuyView } from './fc27-fodder-buy-view.js';
import { priceGalleryPlanningTargets } from '../../gallery/planning-prices.js';
import { mountFc27PurchaseResults } from './fc27-purchase-results.js';
import { updatePurchaseDialogProgress } from './fc27-purchase-dialog.js';
import { DEFAULT_GALLERY_PLANNING_TIMEOUT_MS } from '../../gallery/planning-settings.js';
import { mountGalleryRoadmap } from './fc27-gallery-roadmap.js';
import { mountGalleryLevel } from './fc27-gallery-level.js';
import { galleryRoadmapMaterialKey } from '../../gallery/roadmap-session.js';
import { galleryPlanSlots } from '../../gallery/plan-slots.js';

// Enhancer exe/gPt chooses one image for a set; YPt/mPt is the separate
// multi-image category presentation. The caller retains the selected image.
export function selectGallerySetIcon(candidates, random = Math.random) {
  const images = candidates.filter(value => typeof value === 'string' && value.startsWith('https://'));
  return images.length ? images[Math.floor(random() * images.length)] : null;
}

// Enhancer mPt/YPt samples up to three available category images once per
// mounted category. Cache the result so background progress cannot flicker it.
export function selectGalleryCategoryIcons(candidates, random = Math.random) {
  const remaining = [...new Set(candidates.filter(value => typeof value === 'string' && value.startsWith('https://')))];
  const selected = [];
  while (remaining.length && selected.length < 3) selected.push(remaining.splice(Math.floor(random() * remaining.length), 1)[0]);
  return selected;
}

// Enhancer c8: compact only exact thousands; full values stay in titles.
export function formatGalleryThreshold(value) {
  return Number.isFinite(value) ? value > 0 && value % 1000 === 0
    ? new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
    : value.toLocaleString() : '未知';
}

// Enhancer JAe/yPt: each segment spans the previous threshold to this one.
// Known progress is useful even before a full lineup exists. An uncertain
// interval is projected using its known lower score, never the upper estimate.
export function galleryGradeSegments(grades, summary) {
  const score = Number.isFinite(summary?.low?.total) ? summary.low.total : null;
  return grades.map((grade, index) => {
    const previous = grades[index - 1]?.threshold ?? 0;
    const reached = score !== null && score >= grade.threshold;
    return { grade, reached, current: reached && !(score >= grades[index + 1]?.threshold),
      fraction: score === null ? 0 : grade.threshold > previous
        ? Math.max(0, Math.min(1, (score - previous) / (grade.threshold - previous))) : 1 };
  });
}

export function sameGalleryRuntimeCards(left, right) {
  if (left === right) return true;
  if (!(left instanceof Map) || !(right instanceof Map) || left.size !== right.size) return false;
  for (const [id, card] of left) if (!right.has(id) || right.get(id) !== card) return false;
  return true;
}

export function galleryPlanningStateKey(detail) {
  const progress = detail?.progress;
  const fields = ['eaId', 'playerEaId', 'collected', 'inClub', 'held', 'gradingScore', 'galleryScore',
    'firstOwned', 'holographic', 'overall', 'nationEaId', 'clubEaId', 'leagueEaId', 'rarityEaId',
    'positions', 'weakFoot', 'skillMoves'];
  const expired = detail?.priceSnapshot?.expiresAt != null && Date.now() >= detail.priceSnapshot.expiresAt;
  const quotes = detail?.priceSnapshot ? expired ? {} : detail.priceSnapshot.freshPrices : detail?.prices;
  return JSON.stringify([GALLERY_SCORE_ENGINE, detail?.status, detail?.scope, detail?.stale === true, detail?.poolStale === true,
    detail?.pool?.revision, progress?.complete !== false, progress?.candidateOnly === true, progress?.poolComplete !== false,
    (progress?.rows ?? []).map(row => fields.map(key => row[key] ?? null)).sort((a, b) => a[0] - b[0]),
    (progress?.rows ?? []).map(row => [row.eaId, quotes?.[row.eaId] ?? null]).sort((a, b) => a[0] - b[0])]);
}

// Gallery presentation. All mutations use the injected, account-scoped buyer.
export function mountFc27GalleryView({ document, shadow, host, provider, loadSet = null, loadPrices = null, loadPlanningPrices = null, accountScope = () => null,
  assets = null, prices = null, marketCompare = null, diagnosticLog = null, nativeRenderer = null, gradePlanner = planGalleryGrade, targetStore = null, sync = null, purchase = null, setFirstOwner = null,
  planStore = null, scoreCache = null, accounting = null, listing = null, relist = null, tradePreferences = null, planningSettings = null, galleryLevel = null, galleryReference = null,
  timers = document.defaultView,
  visible = () => host.isConnected && host.getClientRects().length > 0 && document.visibilityState !== 'hidden' }) {
  const node = id => shadow.getElementById(id);
  let roadmap = null, roadmapTarget = null, levelPanel = null;
  let roadmapBusy = false, catalogRefreshDeferred = false;
  const runningPlanSurfaces = new Map();
  const roadmapProgressKeys = new WeakMap();
  const roadmapProgressKey = progress => {
    if (!progress) return null;
    if (!roadmapProgressKeys.has(progress)) roadmapProgressKeys.set(progress,
      galleryRoadmapMaterialKey(progress));
    return roadmapProgressKeys.get(progress);
  };
  const planningTimeout = async (current, output) => {
    if (!planningSettings) return DEFAULT_GALLERY_PLANNING_TIMEOUT_MS;
    try {
      const expected = accountScope(), value = await planningSettings.read();
      if (!current()) return null;
      if (planningSettings.scope() !== expected) throw Error('FC27_GALLERY_CONTEXT_CHANGED');
      return value.timeoutMs;
    } catch { if (current() && output?.isConnected) output.textContent = '方案计算设置读取失败，请在 Settings 中重试。'; return null; }
  };
  const categoryIconSelections = new Map();
  const enhancerList = listing ? mountFc27BulkListView({ document, parent: shadow, host, nativeRenderer, service: listing, accountScope }) : null;
  let fodderList = null, fodderBuy = null, openingTrade = false;
  const bulkList = listing ? { async open(options) {
    if (openingTrade) return; openingTrade = true;
    const identity = accountScope();
    try {
      const prefs = await tradePreferences?.read();
      if (identity !== accountScope()) return;
      if (prefs?.style === 'fodder') {
        fodderList ??= mountFc27FodderListView({ document, parent: shadow, service: listing, accountScope, isActive: () => active && !disposed });
        await fodderList.open(options);
      } else await enhancerList.open(options);
    } catch { node('gallery-progress-note').textContent = '交易设置读取失败，请重试。'; }
    finally { openingTrade = false; }
  }, dispose() { enhancerList?.dispose(); fodderList?.dispose(); } } : null;
  const listingButton = node('gallery-list-purchased');
  let listingRange = null;
  if (listingButton) {
    listingButton.hidden = !bulkList;
    if (bulkList) {
      listingRange = document.createElement('select'); listingRange.id = 'gallery-list-range';
      listingRange.setAttribute('aria-label', '挂牌范围');
      for (const [value, text] of [['purchased', '挂牌已购卡'], ['set', '挂牌可售卡']]) {
        const option = document.createElement('option'); option.value = value; option.textContent = text;
        option.disabled = value === 'set'; listingRange.append(option);
      }
      const listingControls = document.createElement('div'); listingControls.className = 'gallery-list-controls';
      listingButton.before(listingControls); listingControls.append(listingRange, listingButton);
      listingButton.textContent = '挂牌';
    }
    listingButton.addEventListener('click', event => {
      if (!event.isTrusted || !bulkList) return;
      if (listingRange?.value !== 'set') { void bulkList.open(); return; }
      const set = result?.catalog?.categories.flatMap(category => category.sets).find(row => row.id === selectedSetId);
      const detail = details.get(selectedSetId);
      if (!set || !detail?.pool || detail.stale || detail.poolStale) {
        node('gallery-progress-note').textContent = '当前集合卡池尚未就绪或已过期，请先刷新当前集合，再打开挂牌可售卡。';
        return;
      }
      const target = { source: result.source, set, pool: detail.pool };
      void bulkList.open({ target, isTargetCurrent: () => selectedSetId === set.id && result.source === target.source });
    });
  }
  const relistStartButton = node('gallery-relist-start');
  const relistRange = node('gallery-relist-range');
  const relistStopButton = node('gallery-relist-stop');
  const relistStatus = node('gallery-relist-status');
  const relistRecoverButton = node('gallery-relist-recover');
  if (node('gallery-relist-controls')) node('gallery-relist-controls').hidden = !relist;
  let relistBusy = false;
  const relistIdentity = () => { try { return accountScope(); } catch { return null; } };
  const relistText = value => {
    if (!value) return '';
    if (value.status === 'armed') return `自动重挂已启用：${value.range === 'all' ? '全部未售' : '本批'}，每 ${value.minutes} 分钟检查 · 已执行 ${value.runs ?? 0}/2 轮`;
    if (value.status === 'waiting-time') return `自动重挂已启用：${value.range === 'all' ? '全部未售' : '本批'}，等待下一次检查`;
    if (value.status === 'running') return '自动重挂处理中';
    if (value.status === 'completed') return '自动重挂授权已完成';
    if (value.status === 'disarmed') return '自动重挂已停止';
    if (value.status === 'blocked') return `自动重挂已停止：${value.reason ?? '状态未确认'}`;
    return '';
  };
  const showRelist = value => {
    if (relistStatus) { relistStatus.hidden = !value || value.status === 'absent'; relistStatus.textContent = relistText(value) || (value?.status === 'waiting-operation' ? '其他操作正在执行，请稍后重试' : ''); }
    const enabled = ['armed', 'waiting-time', 'running'].includes(value?.status);
    for (const control of [relistStartButton, relistRange, node('gallery-relist-minutes')]) if (control) control.disabled = relistBusy || enabled || value?.pending != null;
    if (enabled) {
      if (relistRange && ['batch', 'all'].includes(value.range)) relistRange.value = value.range;
      if ([1, 5, 10].includes(value.minutes)) node('gallery-relist-minutes').value = String(value.minutes);
    }
    if (relistStopButton) { relistStopButton.hidden = !enabled; relistStopButton.disabled = relistBusy; }
    if (relistRecoverButton) { relistRecoverButton.hidden = !['running', 'blocked'].includes(value?.status); relistRecoverButton.disabled = relistBusy; }
  };
  const refreshRelist = async () => {
    if (typeof relist?.read !== 'function' || relistBusy) return;
    const identity = relistIdentity();
    try {
      const value = await relist.read();
      if (identity === relistIdentity()) showRelist(value);
    } catch {
      if (relistStatus) { relistStatus.hidden = false; relistStatus.textContent = '自动重挂状态读取失败'; }
    }
  };
  const runRelist = async action => {
    if (!relist || relistBusy) return;
    const identity = relistIdentity(); relistBusy = true;
    try {
      const value = await action(); relistBusy = false;
      if (identity === relistIdentity()) showRelist(value);
    } catch {
      relistBusy = false;
      if (identity === relistIdentity()) showRelist({ status: 'blocked', reason: '状态无法确认，请导出诊断日志' });
    }
  };
  const armRelist = range => void runRelist(() => relist.arm({ approved: true, range, minutes: Number(node('gallery-relist-minutes')?.value ?? 10) }));
  relistStartButton?.addEventListener('click', event => { if (event.isTrusted) armRelist(relistRange?.value ?? 'batch'); });
  if (relistStopButton) {
    relistStopButton.hidden = !relist;
    relistStopButton.addEventListener('click', event => {
      if (!event.isTrusted || typeof relist?.disarm !== 'function') return;
      relist.stop(); void runRelist(() => relist.disarm());
    });
  }
  relistRecoverButton?.addEventListener('click', event => { if (event.isTrusted) void runRelist(() => relist.poll({ recover: true })); });
  const add = (parent, tag, value = '', className = '') => {
    const child = document.createElement(tag); child.textContent = value; child.className = className; parent.append(child); return child;
  };
  const diag = input => {
    try { return Promise.resolve(diagnosticLog?.record?.({ area: 'gallery', ...input })).catch(() => false); }
    catch { return Promise.resolve(false); }
  };
  let accountingBusy = false;
  const refreshAccounting = async (reconcile = false) => {
    if (!accounting || accountingBusy || disposed || !active) return;
    const identity = scope(), output = node('gallery-accounting-summary'), button = node('gallery-accounting-refresh');
    if (!output || !button) return;
    accountingBusy = true; button.disabled = true;
    if (reconcile) output.textContent = '正在核对出售成交…';
    try {
      const value = await (reconcile ? accounting.reconcile() : accounting.inspect());
      if (disposed || !active || identity !== scope()) return;
      node('gallery-accounting').hidden = false;
      if (value?.status !== 'observed') output.textContent = `出售账本未确认（${value?.reason ?? '读取失败'}），请重试或导出日志。`;
      else {
        output.textContent = `净成本 ${count(value.netCost)} · 已买 ${count(value.spent)} · 税后收入 ${count(value.netRevenue)} · 已售 ${value.sold}/${value.entries}${value.unknown ? ` · ${value.unknown} 张状态待确认` : ''}`;
        output.title = `成交总额 ${count(value.grossRevenue)}，EA 税 ${count(value.tax)}；未确认出售的卡仍计入成本。`;
      }
      if (value?.status === 'blocked') void diag({ event: 'accounting', phase: 'reconcile', status: 'failed', reason: value.reason });
    } catch {
      if (identity === scope()) { node('gallery-accounting').hidden = false; output.textContent = '出售账本读取失败，请重试；没有发送挂牌请求。'; }
    } finally { accountingBusy = false; button.disabled = false; }
  };
  node('gallery-accounting-refresh')?.addEventListener('click', event => { if (event.isTrusted) void refreshAccounting(true); });
  let buying = false, purchaseSummary = null;
  let purchaseResults = null;
  let purchaseReplan = null;
  const refreshPurchases = async () => {
    if (typeof purchase?.inspect !== 'function' || buying) return;
    const identity = scope();
    try {
      const value = await purchase.inspect();
      if (disposed || !active || identity !== scope()) return;
      purchaseSummary = value;
      node('gallery-purchase-resume').hidden = value.status !== 'observed'
        || !(value.recovery || value.remaining > 0 || value.collection?.status === 'pending');
      const status = node('gallery-purchase-journal-status');
      if (status) {
        status.hidden = value.status !== 'blocked';
        status.textContent = value.status === 'blocked' ? purchaseReasonText(value.reason) : '';
      }
    } catch {
      if (disposed || !active || identity !== scope()) return;
      purchaseSummary = null;
      node('gallery-purchase-resume').hidden = true;
      const status = node('gallery-purchase-journal-status');
      if (status) { status.hidden = false; status.textContent = '读取购买记录失败；未发送买卡请求，请重试或导出诊断日志。'; }
    }
  };
  const purchaseReasonText = reason => ({
    FC27_GALLERY_PURCHASE_JOURNAL_READ_FAILED: '读取旧购买记录失败；未发送买卡请求，请重试，仍失败请导出诊断日志。',
    FC27_GALLERY_PURCHASE_JOURNAL_WRITE_FAILED: '购买记录写入失败；未发送后续买卡请求，请检查存储并导出诊断日志。',
    FC27_GALLERY_PURCHASE_JOURNAL_UNCONFIRMED: '购买记录格式或保存状态无法确认；未继续下单，请保留记录并导出诊断日志。',
    FC27_GALLERY_PURCHASE_RECEIPT_UNCONFIRMED: '买入结果无法确认，未自动重试；请核对购买记录后再继续。',
    FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED: '购买记录仍有未核对回执，未重新下单；请使用当前购买记录继续恢复。',
  })[reason] ?? (reason ? `购买记录无法确认，未开始买卡（${reason}）。` : '购买记录检查失败，未开始买卡。');
  const runPurchase = async input => {
    if (buying || typeof purchase !== 'function' || checkScope() === false) return;
    if (tradePreferences) {
      if (openingTrade || fodderBuy?.isBusy()) return;
      openingTrade = true;
      const identity = scope();
      try {
        const prefs = await tradePreferences.read();
        if (identity !== scope() || !active || disposed) return;
        if (prefs.style === 'fodder') {
          fodderBuy ??= mountFc27FodderBuyView({ document, parent: shadow, purchase, accountScope: scope,
            host, nativeRenderer, readCard: definitionId => {
              for (const detail of details.values()) {
                const raw = detail.runtimeCards?.get?.(definitionId);
                if (raw) return raw;
              }
              return null;
            },
            isActive: () => active && !disposed, onChanged: () => { void refreshPurchases(); } });
          await fodderBuy.open(input); return;
        }
      } catch { node('gallery-purchase-journal-status').textContent = '交易设置读取失败，未下单。'; return; }
      finally { openingTrade = false; }
    }
    const identity = scope(); buying = true;
    const dialog = node('gallery-purchase-dialog'), output = node('gallery-purchase-message');
    node('gallery-purchase-close').hidden = true; node('gallery-purchase-stop').hidden = false;
    node('gallery-purchase-stop').disabled = false;
    node('gallery-purchase-progress').value = 0; output.textContent = '正在核对购买清单…';
    purchaseResults?.dispose(); purchaseResults = null;
    node('gallery-purchase-results')?.replaceChildren(); if (!dialog.open) dialog.showModal();
    if (purchase.refreshPrices) purchaseResults = mountFc27PurchaseResults({ document, parent: node('gallery-purchase-results'),
      refreshPrices: purchase.refreshPrices, isCurrent: () => !disposed && active && identity === scope(),
      retry: retry => runPurchase({ resume: true, expectedOperationId: retry.operationId, retry }),
      resume: () => runPurchase({ resume: true, expectedOperationId: purchaseSummary?.operationId }) });
    const phases = { search: '查价', buying: '买入', bought: '已买入', moving: '入库', completed: '已入库',
      'already-collected': '已收集，跳过', failed: '未买到，继续其余卡', progress: '处理中' };
    try {
      const outcome = await purchase({ ...input, approved: true,
        isCurrent: () => !disposed && active && identity === scope(),
        onProgress: progress => {
          if (disposed || !active || identity !== scope()) return;
          purchaseResults?.show(progress, { running: true });
          updatePurchaseDialogProgress(dialog, progress);
          output.textContent = `${phases[progress.phase] ?? '处理中'} ${progress.index}/${progress.total} · 已购买 ${progress.purchased} 张 · ${count(progress.spent)} 金币`;
        } });
      if (disposed || !active || identity !== scope()) return;
      const diagnosticStatus = ({ purchased: 'success', partial: 'partial', 'recovery-required': 'recovery-required' })[outcome.status] ?? 'blocked';
      void diag({ event: 'purchase-result', phase: 'execute', status: diagnosticStatus,
        reason: outcome.reason, count: outcome.purchased ?? 0, requestedCount: outcome.total ?? 0, spent: outcome.spent ?? 0 });
      output.textContent = `${outcome.status === 'purchased' ? '购买完成' : '购买未完成'} · 已购买 ${outcome.purchased ?? 0} 张 · ${count(outcome.spent ?? 0)} 金币`;
      if (outcome.status !== 'purchased') output.textContent += ` · ${outcome.reason ?? outcome.status}`;
      const purchaseMessages = {
        ...marketTrafficMessages,
        FC27_GALLERY_PURCHASE_RECOVERY_REQUIRED: '购买记录仍有未核对回执，未重新下单；请使用当前购买记录继续恢复。',
        FC27_GALLERY_PURCHASE_RECEIPT_UNCONFIRMED: '买入结果无法确认，未自动重试；请核对购买记录后再继续。',
        FC27_GALLERY_PURCHASE_JOURNAL_UNCONFIRMED: '购买记录格式或保存状态无法确认，未继续下单；请保留记录并导出诊断日志。',
        FC27_GALLERY_PURCHASE_JOURNAL_READ_FAILED: '读取旧购买记录失败，未发送新的买卡请求；请重试，仍失败请导出诊断日志。',
        FC27_GALLERY_PURCHASE_JOURNAL_WRITE_FAILED: '写入购买记录失败，未发送后续买卡请求；请检查存储并导出诊断日志。',
        FC27_GALLERY_COLLECTION_UNCONFIRMED: '收集状态无法确认，已停止后续购买；请刷新后重试。',
      };
      if (outcome.reason && purchaseMessages[outcome.reason]) output.textContent += ` · ${purchaseMessages[outcome.reason]}`;
      output.textContent += ` · 购卡去向：${outcome.destination === 'unassigned' ? 'Unassigned' : 'Club'}；挂牌/重挂需单独操作。`;
      if (outcome.accountingWarning) {
        output.textContent += ` · 成交已保留，出售账本未更新（${outcome.accountingWarning}），请核对账本，不要重复购买。`;
        void diag({ event: 'accounting', phase: 'purchase', status: 'failed', reason: outcome.accountingWarning });
      }
      if (outcome.collection?.status === 'pending') output.textContent += ' · 收集待确认；再次核对不会重复买入';
      if (outcome.failures?.length) output.textContent += ` · ${outcome.failures.length} 张未完成，可续购`;
      const resultList = node('gallery-purchase-results');
      updatePurchaseDialogProgress(dialog, outcome);
      if (purchaseResults) purchaseResults.show(outcome);
      else if (resultList) {
        resultList.replaceChildren();
        for (const item of outcome.results ?? []) {
          const state = ({ waiting: '待处理', 'buy-pending': '成交核对中', bought: '已买入，待入库', 'move-pending': '入库中',
            'move-rejected': '入库失败', club: 'Club', unassigned: 'Unassigned', collected: '已确认收集' })[item.state] ?? item.reason ?? item.state;
          add(resultList, 'li', `${item.name || item.definitionId} · ${state}${item.price == null ? '' : ` · ${count(item.price)} 金币`}`);
        }
      }
      purchaseReplan = null;
      if (isGalleryPurchaseReplanSafe(outcome) && outcome.status !== 'purchased' && input.replanContext?.targets?.length) {
        const remaining = replanableGalleryFailures(outcome);
        if (remaining.length) {
          purchaseReplan = { ...input.replanContext, outcome };
          const acquired = (outcome.results ?? []).filter(item => ['club', 'unassigned', 'acquired', 'collected'].includes(item.state)).length;
          const replan = add(resultList ?? dialog, 'li', `已确认 ${acquired} 张；剩余 ${remaining.length} 张可重新计算方案`, 'gallery-replan-ready');
          const replanButton = add(replan, 'button', '重新规划剩余目标'); replanButton.type = 'button';
          replanButton.addEventListener('click', event => { if (event.isTrusted && !buying) { node('gallery-purchase-close').click(); renderPurchaseReplan(purchaseReplan); } });
        }
      }
    } catch { output.textContent = '购买结果待核对，记录已保留，请勿重复下单。'; }
    finally {
      buying = false; node('gallery-purchase-stop').hidden = true; node('gallery-purchase-close').hidden = false;
      void refreshPurchases();
    }
  };
  const renderPurchaseReplan = input => {
    const target = node(input?.mode === 'joint' ? 'gallery-joint-output' : 'gallery-set-detail');
    if (!target || !input?.targets?.length || !input.outcome) return;
    const message = input.mode === 'joint' ? target
      : target.querySelector('.gallery-plan-output') ?? add(target, 'div', '', 'gallery-plan-output');
    message.replaceChildren();
    message.textContent = '正在根据已确认收集和剩余预算重新规划…';
    const identity = scope(), token = ++planningEpoch;
    const catalogAtStart = result?.catalog, setAtStart = selectedSetId, jointAtStart = jointMode;
    const current = () => !disposed && active && identity === scope() && token === planningEpoch
      && message.isConnected && result?.catalog === catalogAtStart && selectedSetId === setAtStart && jointMode === jointAtStart;
    void (async () => {
      const targets = loadPlanningPrices ? await priceGalleryPlanningTargets(input.targets, { load: loadPlanningPrices, current,
        onProgress: state => { message.textContent = `读取 ${state.source} 报价 ${state.index}/${state.total}`; } }) : input.targets;
      const maxMs = await planningTimeout(current, message);
      if (maxMs == null) return null;
      const steps = planGalleryRemainderSteps({ targets, outcome: input.outcome,
        ledger: input.ledger, budget: input.budget, mode: input.mode ?? (targets.length === 1 ? 'single' : 'joint') });
      return runGalleryPlan(steps, {
      current,
      maxMs,
      progress: state => { message.textContent = state.scoringWork ? `正在计分… ${count(state.scoringWork)} 次评估` : `正在重算… ${state.evaluations} 个候选`; },
      });
    })().then(plan => {
      if (!plan || !current()) return;
      message.replaceChildren();
      if (plan.status === 'ready') {
        attachPlanPrices(plan, plan.targets.map(target => target.priceSnapshot));
        add(message, 'small', '原购买结果已保留；以下仅是新的本地替代方案，需要再次点击购买。', 'gallery-unknown');
        for (const candidate of plan.plans) {
          const detail = add(message, 'details'); add(detail, 'summary', `${candidate.items.length} 张 · ${candidate.totalPrice == null ? '报价未知' : `${count(candidate.totalPrice)} 🪙`}${candidate.score == null ? '' : ` · 最终 ${count(candidate.score)} 分`}`);
          const list = add(detail, 'ul');
          for (const item of candidate.items) add(list, 'li', `${item.name ?? item.eaId} · ${item.version ?? '版本未知'} · ${purchasePriceText(item)}`);
          const executionBudget = plan.remainingBudget ?? input.budget;
          purchaseButton(detail, candidate.items, `${input.binding ?? 'gallery'}:replan:${candidate.items.map(item => item.eaId).join(',')}`, {
            budget: executionBudget, label: '购买替代方案',
            replanContext: { targets: plan.targets, ledger: plan.ledger, budget: input.budget, mode: input.mode },
            valid: () => current() && !buying });
        }
      } else if (plan.status === 'achieved') add(message, 'small', '当前目标已达到，无需继续购买。');
      else add(message, 'small', `剩余目标暂不可规划：${plan.reason ?? plan.status}`, 'gallery-unknown');
    }).catch(() => { if (current()) message.textContent = '剩余目标重规划失败，原 Journal 保留。'; });
  };
  const purchaseButton = (parent, items, binding, { budget = null, label = '批量购买', valid = () => true,
    progress = null, targetGrade = null, replanContext = null } = {}) => {
    if (typeof purchase !== 'function' || !items.length) return null;
    const button = add(parent, 'button', label, 'primary gallery-purchase'); button.type = 'button';
    const identity = scope();
    const blocked = (reason, message) => {
      let notice = parent.querySelector('.gallery-purchase-error');
      if (!notice) { notice = add(parent, 'small', '', 'gallery-purchase-error'); notice.setAttribute('role', 'status'); }
      notice.textContent = message;
      void diag({ event: 'purchase-click', phase: 'preflight', status: 'blocked', reason });
    };
    button.addEventListener('click', event => {
      if (!event.isTrusted) { blocked('FC27_GALLERY_PURCHASE_CLICK_UNTRUSTED', '请直接点击购买按钮'); return; }
    if (buying || fodderBuy?.isBusy()) { blocked('FC27_GALLERY_PURCHASE_BUSY', '已有购买正在处理，请等待当前购买结束'); return; }
      if (identity !== scope()) { blocked('FC27_GALLERY_ACCOUNT_CHANGED', '账号已变化，请重新打开当前集合'); return; }
      if (!valid()) {
        blocked('FC27_GALLERY_PURCHASE_PLAN_STALE', '数据或报价已更新，请重新生成方案后再购买');
        return;
      }
      const numericTarget=typeof targetGrade==='number' && replanContext?.mode==='single'?replanContext.targets?.[0]:null;
      if(numericTarget && galleryPlanSlots({set:numericTarget.set,progress:details.get(numericTarget.set.id)?.progress ?? numericTarget.progress,
        items,confirmedOnly:true}).status!=='complete'){
        blocked('FC27_GALLERY_SCORING_SLOTS_INCOMPLETE','冲分目标尚未凑齐已确认可计分人数；仅持有未确认收藏的卡不算已填槽，请同步收藏后重算。');return;
      }
      parent.querySelector('.gallery-purchase-error')?.remove();
      void diag({ event: 'purchase-click', phase: 'preflight', status: 'accepted', count: items.length });
      const pricedItems = items.map(item => {
        if (item.priceReference) return item;
        const snapshot = replanContext?.targets?.find(target => target.priceSnapshot?.references?.[item.eaId])?.priceSnapshot
          ?? [...details.values()].find(value => value.priceSnapshot?.references?.[item.eaId])?.priceSnapshot;
        return snapshot ? { ...item, priceReference: snapshot.references[item.eaId], pricePolicy: snapshot.policy } : item;
      });
      void runPurchase({ items: pricedItems, binding, budget, progress, targetGrade,
        replanContext: replanContext ? structuredClone(replanContext) : null });
    });
    return button;
  };
  node('gallery-purchase-stop').addEventListener('click', event => {
    if (event.isTrusted && buying) { purchase?.stop?.(); node('gallery-purchase-stop').disabled = true;
      node('gallery-purchase-message').textContent = '当前成交核对完成后停止…'; }
  });
  node('gallery-purchase-close').addEventListener('click', () => { if (!buying) node('gallery-purchase-dialog').close(); });
  node('gallery-purchase-dialog').addEventListener('cancel', event => { if (buying) event.preventDefault(); });
  node('gallery-purchase-resume').addEventListener('click', async event => {
    if (!event.isTrusted || buying || purchaseSummary?.status !== 'observed') return;
    if (tradePreferences) {
      try { if ((await tradePreferences.read()).style === 'fodder') { void runPurchase({ resume: true, expectedOperationId: purchaseSummary.operationId }); return; } }
      catch { node('gallery-purchase-journal-status').textContent = '交易设置读取失败，未下单。'; return; }
    }
    if (!purchase.refreshPrices || !purchaseSummary.retryContext) {
      void runPurchase({ resume: true, expectedOperationId: purchaseSummary.operationId }); return;
    }
    const identity = scope(), operationId = purchaseSummary.operationId;
    purchaseResults?.dispose(); node('gallery-purchase-results').replaceChildren();
    purchaseResults = mountFc27PurchaseResults({ document, parent: node('gallery-purchase-results'),
      refreshPrices: purchase.refreshPrices, isCurrent: () => !disposed && active && identity === scope(),
      retry: retry => runPurchase({ resume: true, expectedOperationId: operationId, retry }),
      resume: () => runPurchase({ resume: true, expectedOperationId: operationId }) });
    purchaseResults.show(purchaseSummary);
    updatePurchaseDialogProgress(node('gallery-purchase-dialog'), purchaseSummary);
    node('gallery-purchase-message').textContent = '上次购买结果；修改仅作用于本次重试。';
    node('gallery-purchase-stop').hidden = true; node('gallery-purchase-close').hidden = false;
    const dialog = node('gallery-purchase-dialog'); if (!dialog.open) dialog.showModal();
  });
  const asset = (kind, id) => {
    try { const value = assets?.[kind]?.(id); return typeof value === 'string' && /^https:\/\/www\.ea\.com\//i.test(value) ? value : ''; }
    catch { return ''; }
  };
  const image = (parent, src, alt, className = '') => {
    if (!src) return null;
    const img = document.createElement('img'); img.src = src; img.alt = alt || ''; img.loading = 'lazy'; img.decoding = 'async';
    img.className = className; img.referrerPolicy = 'no-referrer'; parent.append(img); return img;
  };
  const showEmblems = (parent, selected, candidates, name, className, kind) => {
    const fallback = () => {
      const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
      const initials = words.length > 1 ? words.slice(0, 2).map(word => [...word][0]).join('') : [...name].slice(0, 2).join('');
      const badge = add(parent, 'span', initials.toLocaleUpperCase(), `${className}-fallback`);
      badge.dataset.kind = kind; badge.setAttribute('role', 'img');
      badge.setAttribute('aria-label', `${name} 简称徽标`);
    };
    if (!selected.length) { fallback(); return; }
    const remaining = [...new Set(candidates)].filter(src => !selected.includes(src));
    for (const src of selected) {
      const img = image(parent, src, name, className);
      img.addEventListener('error', () => {
        if (img.parentNode !== parent) return;
        if (remaining.length) { img.src = remaining.shift(); return; }
        img.remove();
        if (!parent.childElementCount) fallback();
      });
    }
  };
  const nativeCards = new Map();
  let cardSequence = 0, disposed = false;
  const releaseCard = entry => {
    nativeCards.delete(entry.id);
    try { entry.native.__fcatDealloc?.(); } catch { /* UI cleanup only. */ }
    entry.native.remove();
  };
  const disposeNativeCards = () => {
    for (const entry of nativeCards.values()) releaseCard(entry);
  };
  const releaseDetachedCards = () => {
    for (const entry of nativeCards.values()) {
      if (!entry.slot.isConnected) releaseCard(entry);
    }
  };
  const renderTextCard = (parent, row) => {
    const fallback = add(parent, 'div', '', 'gallery-text-card');
    add(fallback, 'strong', String(row.overall ?? '—'), 'gallery-text-card-rating');
    add(fallback, 'span', row.name, 'gallery-text-card-name');
    add(fallback, 'small', `${row.version ?? '版本未知'} · ${row.positions?.[0] ?? '位置未知'}`, 'gallery-text-card-meta');
    fallback.title = 'EA 原生卡面暂未取得';
    return fallback;
  };
  const cardImage = (parent, row, runtimeCards, setId) => {
    if (!active || disposed || jointMode) return;
    const raw = runtimeCards?.get?.(row.eaId);
    if (!raw) { renderTextCard(parent, row); return; }
    const existing = nativeCards.get(row.eaId);
    if (existing && existing.raw === raw && existing.setId === setId) {
      parent.append(existing.slot);
      return;
    }
    if (existing) releaseCard(existing);
    let native, fallbackRendered = false;
    const slot = add(parent, 'slot'); slot.name = `gallery-card-${++cardSequence}`;
    const fallback = () => {
      if (fallbackRendered || disposed || !active || !slot.isConnected || selectedSetId !== setId) return;
      const container = slot.parentElement;
      fallbackRendered = true; slot.remove();
      if (nativeCards.get(row.eaId)?.slot === slot) nativeCards.delete(row.eaId);
      // A native EA view may have returned its wrapper before reporting a
      // missing Hero/Holographics asset.  Remove that wrapper explicitly so a
      // failed native card cannot remain as a blank white panel beside the
      // text fallback.
      try { native?.__fcatDealloc?.(); } catch { /* UI cleanup only. */ }
      try { native?.remove?.(); } catch { /* UI cleanup only. */ }
      const text = renderTextCard(container, row);
      container.insertBefore(text, container.querySelector('.gallery-card-select'));
    };
    try {
      // Slotted light-DOM children inherit EA's global card styles. Do not
      // copy stylesheets or rebuild a portrait/card shell inside our shadow.
      native = nativeRenderer?.render?.({ parent: host, raw, slot: slot.name,
        label: `${row.name} ${row.version ?? ''}`, onUnavailable: fallback });
      if (native && !fallbackRendered) { nativeCards.set(row.eaId, { id: row.eaId, raw, setId, slot, native }); return; }
    } catch { /* Fall through to text-only card. */ }
    fallback();
  };
  const cachedPrice = (row, detail = null) => {
    try {
      const value = detail?.prices?.[row.eaId] ?? (typeof prices === 'function' ? prices(row.eaId, row) : prices?.[row.eaId]);
      return Number.isSafeInteger(value) && value > 0 ? value : null;
    } catch { return null; }
  };
  const priceExpired = detail => detail?.priceSnapshot?.expiresAt != null && Date.now() >= detail.priceSnapshot.expiresAt;
  const planningPrices = detail => detail?.priceSnapshot
    ? priceExpired(detail) ? {} : detail.priceSnapshot.freshPrices : detail?.prices;
  const needsPriceRefresh = detail => !detail?.priceSnapshot || priceExpired(detail)
    || detail.priceSnapshot.expiresAt == null && !Object.keys(detail.priceSnapshot.freshPrices ?? {}).length;
  const priceForPlan = async (value, set, current, output) => {
    if (!loadPlanningPrices) return;
    const [priced] = await priceGalleryPlanningTargets([{ set, progress: value.progress }], { load: loadPlanningPrices, current,
      onProgress: state => { if (current()) output.textContent = `读取 ${state.source} 报价 ${state.index}/${state.total}`; } });
    if (!current()) throw Error('FC27_PUBLIC_PRICE_CONTEXT_CHANGED');
    Object.assign(value, { priceSnapshot: priced.priceSnapshot, prices: priced.prices });
  };
  const attachPlanPrices = (plan, snapshots) => {
    for (const candidate of plan?.plans ?? []) for (const item of candidate.items ?? []) {
      const snapshot = snapshots.find(snapshot => snapshot?.references?.[item.eaId]);
      if (snapshot) { item.priceReference = structuredClone(snapshot.references[item.eaId]); item.pricePolicy = { ...snapshot.policy }; }
    }
    return plan;
  };
  const purchasePriceText = item => item.priceReference
    ? `FUT.GG ${count(item.priceReference.futgg)} / FUTBIN ${count(item.priceReference.futbin)} · 估价 ${count(item.price)} · 上限 ${count(item.priceReference.maxBuy)}`
    : item.price == null ? '价格未知' : `${count(item.price)} 🪙`;
  const statusIcon = (parent, value, label) => {
    const icon = add(parent, 'span', value === true ? '✓' : value === false ? '○' : '?', `gallery-status-icon ${value === true ? 'is-yes' : value === false ? 'is-no' : 'is-unknown'}`);
    icon.title = label; icon.setAttribute('aria-label', label); return icon;
  };
  const gradeTrack = (parent, grades, summary = null) => {
    const state = summary?.status ?? '';
    const uncertain = ['uncertain', 'partial'].includes(state);
    const track = add(parent, 'div', '', `gallery-grade-track ${state}`); track.setAttribute('role', 'list');
    if (uncertain) track.title = '进度按已确认贡献下限显示，EA 等级仍待核实。';
    for (const { grade, reached, current, fraction } of galleryGradeSegments(grades, summary)) {
      const cell = add(track, 'span', '', `gallery-grade-cell grade-${String(grade.name).toLowerCase()} ${current && !uncertain ? 'is-current' : ''}`); cell.setAttribute('role', 'listitem');
      const bar = add(cell, 'span', '', 'gallery-grade-bar'); const fill = add(bar, 'i'); fill.style.width = `${Math.round(fraction * 100)}%`;
      const diamond = add(cell, 'span', '', `gallery-grade-diamond grade-${String(grade.name).toLowerCase()} ${reached ? 'is-reached' : ''} ${current && !uncertain ? 'is-current' : ''}`);
      add(diamond, 'span', grade.name, 'gallery-grade-letter');
      diamond.title = `${grade.name} · ${count(grade.threshold)} 分 · ${grade.rewards.map(reward => reward.label).join('、') || '无奖励'}${grade.rewardsComplete ? '' : ' · 未提供非代币奖励'}`;
      diamond.setAttribute('aria-label', `${grade.name} 档，${count(grade.threshold)} 分${reached ? uncertain ? '，已确认贡献下限已达到，EA 等级待核实' : '，已达到' : ''}`);
      const threshold = add(cell, 'small', formatGalleryThreshold(grade.threshold), 'gallery-grade-threshold');
      threshold.title = `${count(grade.threshold)} 分`;
    }
    return track;
  };
  const date = value => Number.isFinite(new Date(value).getTime()) ? new Date(value).toLocaleString() : '未知';
  const count = value => Number.isFinite(value) ? value.toLocaleString() : '未知';
  const state = value => value === true ? '是' : value === false ? '否' : '未知';
  // Enhancer presents one compact reward summary on category and set cards.
  // Keep the aggregation local to the public catalogue; reward receipts and
  // EA claim state never enter this projection.
  const summarizeRewards = sets => {
    const byType = new Map();
    for (const set of sets ?? []) for (const grade of set.grades ?? []) for (const reward of grade.rewards ?? []) {
      const type = String(reward.type ?? 'unknown');
      const previous = byType.get(type) ?? { type, value: 0 };
      previous.value += Number.isSafeInteger(reward.value) ? reward.value : 0;
      byType.set(type, previous);
    }
    return [...byType.values()].filter(row => row.value > 0);
  };
  const renderRewardSummary = (parent, sets, className = 'gallery-reward-summary') => {
    // Enhancer QAe only renders types resolved to an EA EventToken icon.
    // Public FUT.GG item rewards carry asset IDs in value, not quantities;
    // they remain available in grade details, never in the currency summary.
    const rewards = summarizeRewards(sets).map(reward => ({ ...reward, icon: asset('reward', reward.type) }))
      .filter(reward => reward.icon);
    if (!rewards.length) return null;
    const summary = add(parent, 'span', '', className);
    summary.setAttribute('aria-label', '奖励汇总');
    for (const reward of rewards) {
      const item = add(summary, 'span', '', 'gallery-reward-token');
      item.dataset.rewardType = reward.type;
      add(item, 'span', count(reward.value), 'gallery-reward-token-value');
      image(item, reward.icon, reward.type, 'gallery-reward-token-icon');
      item.title = `${reward.type} ${count(reward.value)}`;
      item.setAttribute('aria-label', item.title);
    }
    return summary;
  };
  let scoreRenderTimer = null;
  const scoredSets = new Set();
  const scoreQueue = createGalleryScoreQueue({ cache: scoreCache, selectionMode: 'enhancer', onUpdate: setId => {
    scoredSets.add(setId);
    if (disposed || !active || scoreRenderTimer !== null) return;
    scoreRenderTimer = setTimeout(() => {
      scoreRenderTimer = null;
      if (disposed || !active) return;
      const changed = new Set(scoredSets); scoredSets.clear();
      updateCategoryScores();
      const sets = result?.catalog?.categories.flatMap(category => category.sets) ?? [];
      for (const card of node('gallery-set-list').querySelectorAll('.gallery-set')) {
        if (!changed.has(card.dataset.setId)) continue;
        const set = sets.find(row => row.id === card.dataset.setId), detail = details.get(set?.id);
        const summary = set && scoreSummary(detail, set, 3);
        const label = card.querySelector('.gallery-summary'), grades = card.querySelector('.gallery-grades');
        if (!summary || !label || !grades) continue;
        renderSetScore(label, summary);
        grades.replaceChildren(); gradeTrack(grades, set.grades, summary);
      }
      if ([...changed].some(id => jointTargets.has(id))) renderJoint();
      if (changed.has(selectedSetId) && !activePlans && !foregroundSync && !jointMode && selectedSetId && details.has(selectedSetId)) {
        const set = result?.catalog?.categories.flatMap(category => category.sets).find(row => row.id === selectedSetId);
        const value = details.get(selectedSetId), summary = set && scoreSummary(value, set, 3);
        const target = node('gallery-set-detail'), section = target.querySelector('.gallery-score');
        if (section && summary) {
          const fragment = document.createDocumentFragment(); renderScoring(fragment, summary, value); section.replaceWith(fragment);
          const track = target.querySelector('.gallery-overview .gallery-grade-track');
          if (track) { const next = document.createDocumentFragment(); gradeTrack(next, set.grades, summary); track.replaceWith(next); }
          const select = target.querySelector('.gallery-plan select');
          if (select && !select.dataset.edited && summary.nextGrade) select.value = summary.nextGrade;
          const ids = new Set(summary.lineup?.map(row => String(row.eaId)) ?? []);
          for (const card of target.querySelectorAll('.gallery-card')) {
            card.querySelector('.gallery-score-member')?.remove();
            if (ids.has(card.dataset.definitionId)) add(card.querySelector('.gallery-player-meta'), 'span', '计分阵容成员', 'badge gallery-score-member');
          }
        }
      }
    }, 100);
  } });
  const scoreSummary = (value, set, priority = 1) => {
    if (!active || !value?.progress || !result?.catalog) return null;
    return scoreQueue.read(scope(), { set, catalog: result.catalog, progress: value.progress }, { priority });
  };
  const updateCategoryScores = ({ enqueue = false } = {}) => {
    if (!active || !result?.catalog) return;
    const identity = scope();
    for (const category of result.catalog.categories) {
      const counts = galleryCategoryScoring(category.sets.map(set => {
        const detail = details.get(set.id);
        const summary = detail?.progress ? enqueue ? scoreSummary(detail, set, 0)
          : scoreQueue.peek(identity, set.id) ?? scoreSummary(detail, set, 0) : null;
        return { detail, summary };
      }));
      const { completed, total } = counts;
      const button = [...node('gallery-categories').children].find(row => row.dataset.categoryId === category.id);
      const area = button?.querySelector('.gallery-category-score');
      if (!area) continue;
      const text = `已计分 ${completed}/${total}`;
      area.querySelector('span').textContent = text;
      const bar = area.querySelector('progress'); bar.max = Math.max(1, total); bar.value = completed;
      bar.setAttribute('aria-label', `${category.name}：${text}`);
      area.dataset.scoreCounts = JSON.stringify(counts);
      area.title = '已完成计分的集合数量；具体分数和加成见集合详情。';
    }
  };
  const scoreText = summary => {
    if (summary?.status === 'calculating') return '计分中…';
    if (!summary || summary.status === 'unavailable') return '计分规则待核实';
    if (!summary.low || summary.status === 'partial') return '计分数据未完整同步';
    const points = summary.low.total === summary.high.total ? count(summary.low.total) : `${count(summary.low.total)}–${count(summary.high.total)}`;
    if (!summary.full) return `${points} 分 · 还缺 ${summary.missingCards} 张计分卡，暂不计等级`;
    if (summary.status === 'uncertain') return `${points} 分 · 等级待核实`;
    return `${points} 分 · 计算等级 ${summary.grade ?? '未达 D'}`;
  };
  const compactScore = summary => !summary?.low ? summary?.status === 'calculating' ? '计分中…' : '计分待同步'
    : `${count(summary.low.total)}${summary.low.total !== summary.high?.total ? `–${count(summary.high?.total)}` : ''} 分`;
  const renderSetScore = (label, summary) => {
    label.replaceChildren();
    label.title = `候选阵容估分 · ${scoreText(summary)}`;
    label.setAttribute('aria-label', label.title);
    if (!summary?.low) { label.textContent = compactScore(summary); return; }
    const range = summary.low.total !== summary.high?.total;
    add(label, 'strong', `${count(summary.low.total)}${range ? `–${count(summary.high.total)}` : ''}`, 'gallery-set-total');
    const gem = add(label, 'span', '', 'gallery-score-gem'); gem.setAttribute('aria-hidden', 'true');
    if (summary.low.bonus > 0 || range && summary.high.bonus > 0) {
      const bonus = add(label, 'span', `(+${count(summary.low.bonus)}${range ? `–${count(summary.high.bonus)}` : ''})`, 'gallery-set-bonus');
      bonus.title = `加成 ${count(summary.low.bonus)}${range ? `–${count(summary.high.bonus)}` : ''} 分`;
    }
    if (['uncertain', 'partial'].includes(summary.status)) add(label, 'span', '待核', 'gallery-unknown');
  };
  const renderScoring = (target, summary, value) => {
    const section = add(target, 'section', '', 'gallery-score');
    const uncertain = ['uncertain', 'partial'].includes(summary?.status);
    const heading = uncertain ? '本地估算区间' : '候选阵容估分';
    add(section, 'strong', `${value.stale || value.poolStale || result?.stale ? '快照 · ' : ''}${heading}：${scoreText(summary)}`);
    if (!summary?.low) {
      if (summary?.status === 'calculating') { add(section, 'small', '正在后台计算，可继续浏览或切换页面。'); return; }
      add(section, 'small', summary?.reason === 'base-score-unknown' ? '部分已收集卡缺少 EA 基础分；公开估值不会代替账号分值。' : '目录包含未识别的计分条件，保留收集进度并等待规则适配。');
      return;
    }
    add(section, 'small', `基础分 ${count(summary.low.base)} ＋ 已知加成 ${count(summary.low.bonus)} · 计分 ${summary.lineup.length} 张`);
    add(section, 'small', 'EA 当前分数取决于主机已选卡片；可按“计分阵容”换卡后 Regrade 核对。此候选不保证最高分。');
    if (uncertain) add(section, 'small', `${count(summary.low.total)} 是已确认贡献下限，不是 EA 当前分数。缺失的首任历史或规则差异未核实前，不能据此判断还需多少分才能升档。`, 'gallery-unknown');
    if (summary.zeroScoreCards) add(section, 'small', `${summary.zeroScoreCards} 张已收集版本的 EA 基础分为 0，按参考规则不计入计分人数。`);
    if (summary.full && !uncertain && summary.nextGrade) add(section, 'p', `下一档 ${summary.nextGrade}：按已知贡献还差 ${count(summary.pointsToNext)} 分`);
    else if (summary.full && !uncertain) add(section, 'p', '按已知贡献达到最高档门槛');
    if (summary.full && summary.low.total !== summary.high.total) {
      add(section, 'small', `同一计分组合的条件等级：${summary.lowGrade ?? '未达 D'}–${summary.highGrade ?? '未达 D'}。区间仅针对已选组合，不代表所有组合的最高分。`, 'gallery-unknown');
    }
    const names = { firstOwned: 'First Owner 历史', holographic: '闪卡属性', weakFoot: '逆足', skillMoves: '花式',
      nationEaId: '国籍', clubEaId: '俱乐部', leagueEaId: '联赛', playerEaId: '球员身份', positions: '位置', overall: '评分', rarityEaId: '卡种' };
    if (summary.unknownFields.length) add(section, 'small', `未知：${summary.unknownFields.map(field => names[field] ?? field).join('、')}。已知贡献不计未知项，区间另一端按未知项满足条件计算；重新同步未必能找回已离队卡的首任历史。`, 'gallery-unknown');
    if (summary.unknownFields.includes('firstOwned')) add(section, 'small', `首任证据：${summary.lineup.filter(row => row.firstOwned === true).length} 张已确认，${summary.lineup.filter(row => row.firstOwned == null).length} 张待核实。`, 'gallery-unknown');
    if (summary.lineup.some(row => row.firstOwnedHistoryUnverified)) add(section, 'small', 'Some first-owner history needs verification. Previous records are preserved, but are not counted as confirmed bonuses. Current Club cards or your explicit first-owner declarations can resolve these entries.', 'gallery-unknown');
    if (summary.ruleDifference) add(section, 'small', `分组规则有差异：同组合 Fodder ${count(summary.low.total)}–${count(summary.high.total)}，FUT.GG ${count(summary.comparison.low.total)}–${count(summary.comparison.high.total)}；EA 规则仍待对照。`, 'gallery-unknown');
    if (summary.collectionUnknown) add(section, 'small', '收集状态尚未完整，当前仅计算已确认收集卡。', 'gallery-unknown');
    if (summary.lineup.some(row => row.firstOwnedSource === 'enhancer-history')) add(section, 'small',
      '已复用此账号在本机 Enhancer 中保存的首任历史；该记录可能包含手工标记。', 'gallery-history-source');
    add(section, 'small', `${summary.selection === 'enhancer-seeds' ? '按 Enhancer 的基础分与标签候选方式选出计分阵容。'
      : summary.selection === 'bounded-search' ? '有界换阵选出组合，不保证全局最优。' : ''}本地计算参考等级，不代表 EA 已确认等级或奖励可领取；首任证据来自当前 Club、历史观测或本地标记。`);
    const explanation = add(section, 'details'); add(explanation, 'summary', '计分卡片与加成明细');
    const selected = add(explanation, 'ul', '', 'gallery-lineup');
    for (const row of summary.lineup) add(selected, 'li', `${row.name ?? row.eaId} · ${row.version ?? ''} · EA ${count(row.gradingScore)}`);
    add(explanation, 'p', '只计收益最高的十项加成；每项按匹配卡片的基础分向下取整。');
    const bonuses = add(explanation, 'ul', '', 'gallery-bonuses');
    for (const tag of summary.low.tags) {
      const high = summary.high.tags.find(row => row.id === tag.id);
      const suffix = tag.bonus > 0 && !tag.counted ? ' · 未进前十，不计入' : tag.counted ? ' · 计入' : '';
      add(bonuses, 'li', `${tag.name}：${tag.count} 张 · ${count(tag.matched)} × ${tag.pct}% = ${count(tag.bonus)}${suffix}${high.bonus !== tag.bonus ? ` · 未知项满足时 ${count(high.bonus)}` : ''}${tag.next ? ` · 再 ${tag.next.needed} 张达 ${tag.next.pct}%` : ''}`);
    }
  };
  const renderPlan = (target, value, set, summary) => {
    if (typeof gradePlanner !== 'function' || !value?.progress || !result?.catalog) return;
    const surfaceKey = materialBinding(value, set);
    const liveProgress=()=>details.get(set.id)?.progress;
    const running = runningPlanSurfaces.get(set.id);
    if (running?.key === surfaceKey) { target.append(running.section); return; }
    if (running) {
      planningEpoch++; runningPlanSurfaces.delete(set.id);
      rememberPlanNotice(set.id, { event: running.event, grade: running.grade,
        message: '收集状态或目录已更新，旧计算已停止，请重新生成。' });
    }
    const section = add(target, 'section', '', 'gallery-plan');
    add(section, 'strong', '指定等级补卡方案');
    const row = add(section, 'div', '', 'row');
    const select = document.createElement('select');
    for (const grade of set.grades) { const option = document.createElement('option'); option.value = grade.name; option.textContent = `${grade.name} · ${count(grade.threshold)} 分`; select.append(option); }
    if (summary?.nextGrade) select.value = summary.nextGrade;
    const notice = planNotices.get(set.id);
    if (notice?.grade && set.grades.some(grade => grade.name === notice.grade)) {
      select.value = notice.grade; select.dataset.edited = 'true';
    }
    if (roadmapTarget?.setId === set.id && set.grades.some(grade => grade.name === roadmapTarget.grade)) {
      select.value = roadmapTarget.grade;
      select.dataset.edited = 'true';
      add(section, 'small', `整体路线目标 ${roadmapTarget.grade}；如需周转，可先少量买入并确认收集后再卖回，不要求一次买齐。`);
    }
    const cachedGoal=planCache.get(set.id);
    const scoreTarget=roadmapTarget?.setId===set.id ? roadmapTarget.scoreTarget
      : cachedGoal?.stale!==true && typeof cachedGoal?.plan?.targetGrade==='number' ? cachedGoal.plan.targetGrade : null;
    if(Number.isSafeInteger(scoreTarget) && scoreTarget>0 && scoreTarget<=100000000){
      const option=document.createElement('option');option.value=`points:${scoreTarget}`;option.textContent=`冲级计分目标 · ${count(scoreTarget)} 分（非 XP）`;
      select.append(option);select.value=option.value;select.dataset.edited='true';
      add(section,'small','来自整体冲级路线的本地计分目标，允许同档位继续提分；购买前仍独立核价，不代表已达到某个 EA 等级。');
    }
    const chosenTarget=()=>/^points:[1-9]\d{0,8}$/.test(select.value)?Number(select.value.slice(7)):select.value;
    select.addEventListener('change', () => {
      select.dataset.edited = 'true';
      rememberPlanNotice(set.id, { grade: select.value });
      section.querySelectorAll('.gallery-plan-notice').forEach(node => node.remove());
      if (roadmapTarget?.setId === set.id) {roadmapTarget.grade = select.value;roadmapTarget.scoreTarget=typeof chosenTarget()==='number'?chosenTarget():null;}
      jointAdd.disabled=restoringTargets || value.status!=='observed' || value.stale===true || value.poolStale===true || typeof chosenTarget()==='number';
    });
    row.append(select);
    const button = add(row, 'button', '生成方案'); button.type = 'button';
    const overviewButton = add(row, 'button', '各档费用'); overviewButton.type = 'button';
    const jointAdd = add(row, 'button', '+', 'gallery-joint-add'); jointAdd.type = 'button';
    jointAdd.title = '加入联合目标'; jointAdd.setAttribute('aria-label', '加入联合目标');
    jointAdd.disabled = restoringTargets || value.status !== 'observed' || value.stale === true || value.poolStale === true || typeof chosenTarget()==='number';
    jointAdd.addEventListener('click', event => {
      if (!event.isTrusted) return;
      if (restoringTargets) return;
      if (checkScope() === false) return;
      jointTargets.set(set.id, select.value); invalidateJoint(); renderJoint(); renderSets(); persistTargets();
      jointAdd.title = '已加入联合目标';
    });
    const output = add(section, 'div', '', 'gallery-plan-output'); output.setAttribute('aria-live', 'polite');
    const overview = add(section, 'div', '', 'gallery-grade-overview'); overview.setAttribute('aria-live', 'polite');
    const rewardText = snapshot => {
      if (!snapshot) return '请重新生成';
      const text = snapshot.rewards.map(reward => `${reward.label} ×${count(reward.quantity)}`).join('、');
      return `${text || (snapshot.rewardsComplete ? '无' : '未提供')}${snapshot.rewardsComplete ? '' : '（目录未提供全部奖励）'}`;
    };
    const showRewardChange = (parent, current, projected) => {
      const line = add(parent, 'small', '', 'gallery-reward-estimate');
      if (!current || !projected) { line.textContent = '奖励预估：请重新生成方案'; return; }
      const before = new Map(current.rewards.map(reward => [reward.key, reward.quantity]));
      const changes = projected.rewards.map(reward => ({ ...reward, quantity: reward.quantity - (before.get(reward.key) ?? 0) }))
        .filter(reward => reward.quantity !== 0);
      line.textContent = `目录预估 · ${current.grade ?? '未达档'} → ${projected.grade ?? '未达档'} · 累计奖励：${rewardText(current)} → ${rewardText(projected)}`;
      if (changes.length) line.textContent += ` · 差额：${changes.map(reward => `${reward.label} ${reward.quantity > 0 ? '+' : ''}${count(reward.quantity)}`).join('、')}`;
      else line.textContent += ' · 差额 0';
    };
    const overviewKey = JSON.stringify([scope(), set, result.catalog.tags, value.progress, planningPrices(value)]);
    const showOverview = plan => {
      overview.replaceChildren();
      if (!plan) return;
      add(overview, 'small', '目录奖励预估 · 领取状态未知；不抵扣购卡费用。', 'gallery-unknown');
      for (const item of plan.grades ?? []) {
        // If the user already generated this exact grade, reuse that result
        // instead of showing a second bounded search with a different winner.
        const saved = planCache.get(set.id)?.plan;
        const candidate = saved?.status === 'ready' && saved.targetGrade === item.grade
          ? saved.plans?.[0] ?? item.candidate : item.candidate;
        const line = add(overview, 'div', '', 'gallery-grade-overview-row');
        add(line, 'strong', `${item.grade} · ${count(item.threshold)} 分`);
        add(line, 'span', item.status === 'achieved' ? '已达到 · 0 金币'
          : candidate?.totalPrice == null ? item.status === 'ready' ? '报价未知' : (item.reason ?? '暂不可达') : `${count(candidate.totalPrice)} 金币`);
        if (candidate?.score != null) add(line, 'small', `${count(candidate.score)} 分 · ${candidate.items?.length ?? 0} 张补卡`);
        add(line, 'small', `本档：${rewardText(item.rewards?.tier)} · 累计：${rewardText(item.rewards?.cumulative)}`, 'gallery-reward-estimate');
      }
    };
    const show = (plan, expectedPlanBinding = planCache.get(set.id)?.binding) => {
      output.replaceChildren();
      if (!plan || plan.status === 'unavailable') { add(output, 'small', `暂不可规划：${plan?.reason ?? '输入不完整'}`, 'gallery-unknown'); return; }
      if (plan.collectionUnknownCount) add(output, 'small', `${plan.collectionUnknownCount} 张卡收集状态待核实，已排除其计分和采购；按其余已确认卡规划。`, 'gallery-unknown');
      if(plan.pendingCollectionCount)add(output,'small',`${plan.pendingCollectionCount} 张持有卡尚未确认画廊收藏，未计入已填槽，也不会重复采购；请同步收藏状态后重算。`,'gallery-unknown');
      if (plan.status === 'achieved') {
        const slots=galleryPlanSlots({set,progress:value.progress,scoringLineupIds:plan.scoringLineupIds ?? null,confirmedOnly:typeof plan.targetGrade==='number'});
        if(slots.status!=='complete'){add(output,'small','当前可计分人数不足或尚未核验，旧的已达标结果不再适用，请重新生成。','gallery-unknown');return;}
        add(output,'small',`已有可计分 ${slots.scoringCount}/${slots.required} 人；${typeof plan.targetGrade==='number'?`已达到目标 ${count(plan.targetGrade)} 分`:`当前已达到 ${plan.targetGrade} 档`}，无需补卡 · 0 金币。`);
        showRewardChange(output, plan.currentRewards, plan.currentRewards);
        add(output, 'small', '目录奖励预估 · 领取状态未知。', 'gallery-unknown');
        return;
      }
      const reasons = { 'search-time-exhausted': '本次计算达到时间上限，尚不能确认无解；可在 Settings 增加时间上限后重试', 'search-budget-exhausted': '搜索预算耗尽，尚不能确认无解',
        'candidate-search-truncated': '候选范围未完整搜索，尚不能确认无解',
        'beam-search-truncated': '有界搜索未找到方案，尚不能确认无解',
        'score-selection-bounded': '计分选队使用有界搜索，尚不能确认无解',
        'score-conditions-unknown': '部分计分属性待核实', 'collection-status-unknown': '收集状态待核实',
        'existing-score-unknown': '已收集卡的 EA 基础分待核实', 'target-unreachable': '当前材料达不到目标' };
      if (plan.status !== 'ready') {
        add(output, 'small', reasons[plan.reason] ?? '暂未找到可行方案', 'gallery-unknown');
        if (plan.bestScore != null) {
          const distance = plan.distanceToTarget == null ? '' : ` · 还差 ${count(plan.distanceToTarget)} 分`;
          add(output, 'small', `已检查到的最佳组合：${count(plan.bestScore)} 分${distance} · ${plan.bestCandidate?.totalPrice == null ? '报价未完整' : `${count(plan.bestCandidate.totalPrice)} 金币`}`);
          if (plan.bestCandidate?.ids?.length) {
            const details = add(output, 'details'); add(details, 'summary', '最佳已知补卡组合（搜索未完成，不代表全局最优）');
            const list = add(details, 'ul');
            for (const item of plan.bestCandidate.items ?? plan.bestCandidate.ids.map(eaId => ({ eaId }))) {
              add(list, 'li', `${item.name ?? item.eaId} · ${item.score == null ? '分数未知' : `${count(item.score)} 分`} · ${item.price == null ? '报价未知' : `${count(item.price)} 金币`}`);
            }
          }
        }
        return;
      }
      add(output, 'small', `找到 ${plan.plans.length} 个候选方案；只读结果，不代表 EA 已确认等级。`);
      add(output, 'small', '目录奖励预估 · 领取状态未知；不抵扣购卡费用。', 'gallery-unknown');
      if (plan.timeExhausted) add(output, 'small', '已达到搜索时限，金额为目前找到的可行方案，仍可能有更便宜的组合。', 'gallery-unknown');
      else if (!plan.searchComplete) add(output, 'small', '有界候选方案，不保证最低总价。', 'gallery-unknown');
      if (plan.costAudit) add(output, 'small', `按单卡价格选取的完整组合为 ${count(plan.costAudit.totalPrice)} 金币、${count(plan.costAudit.score)} 分（目标 ${count(plan.costAudit.target)}）。`, 'gallery-unknown');
      for (const [index, candidate] of plan.plans.entries()) {
        const details = add(output, 'details');
        details.open = index === 0;
        const scoreNote = candidate.currentScore != null
          ? `当前 ${count(candidate.currentScore)} + 新增 ${count(candidate.addedScore ?? 0)} = ${count(candidate.score)} 分`
          : `${count(candidate.score)} 分`;
        const heading = add(details, 'summary', `方案 ${index + 1} · ${candidate.items.length} 张 · ${candidate.totalPrice == null ? '报价未知' : `${count(candidate.totalPrice)} 🪙`} · ${scoreNote}`);
        showRewardChange(heading, plan.currentRewards, candidate.rewards);
        const slots=galleryPlanSlots({set,progress:value.progress,items:candidate.items,scoringLineupIds:candidate.scoringLineupIds ?? null,
          confirmedOnly:typeof candidate.targetGrade==='number'});
        const slotNote=slots.status==='complete'
          ? slots.witnessed && slots.purchaseCount===slots.purchaseRows
            ? `本方案复用 ${slots.ownedCount} 张已有卡，需购 ${slots.purchaseCount} 张，最终 ${slots.scoringCount}/${slots.required} 张计分`
            : `已有可计分 ${slots.ownedCount} 人＋拟购可计分 ${slots.purchaseCount} 人；可凑齐 ${slots.scoringCount}/${slots.required} 人（采购清单 ${slots.purchaseRows} 张）`
          : `本方案计分人数未核验完整：${slots.scoringCount}/${slots.required} 人；请重新生成，暂不购买。`;
        add(details,'p',slotNote,'gallery-plan-completeness');
        if(slots.ownedIds.length){
          const byId=new Map(value.progress.rows.map(row=>[row.eaId,row]));
          const confirmed=slots.ownedIds.every(id=>byId.get(id)?.collected===true);
          const reused=add(details,'details');add(reused,'summary',`${slots.witnessed?confirmed?'本方案复用的已收集卡':'本方案复用的已收集或持有卡':'已有可计分候选'}（${slots.ownedIds.length} 人）`);
          const ownList=add(reused,'ul');
          for(const id of slots.ownedIds){const card=byId.get(id);add(ownList,'li',`${card?.name ?? id} · ${card?.version ?? '版本未知'} · ${card?.collected===true?'已收集':'已持有，收藏确认待同步'}，无需重买`);}
        }
        const list = add(details, 'ul');
        for (const item of candidate.items) add(list, 'li', `${item.name ?? item.eaId} · ${item.version ?? '版本未知'} · ${purchasePriceText(item)}${item.scoreSource === 'catalog' ? ' · 公开估分' : ''}`);
        if (candidate.missingPriceIds.length) add(details, 'small', `${candidate.missingPriceIds.length} 张卡缺少报价，执行前必须重新查价。`, 'gallery-unknown');
        if (candidate.unknownFields?.length) add(details, 'small', '部分计分属性未知，方案按已知贡献计算。', 'gallery-unknown');
        if(slots.status!=='complete')continue;
        purchaseButton(details, candidate.items, `set:${set.id}:${value.pool?.revision}:${candidate.items.map(item => item.eaId).join(',')}`,
          { progress: value.progress, targetGrade: candidate.targetGrade,
            replanContext: { targets: [{ set, catalog: result.catalog, progress: value.progress,
              prices: planningPrices(value), priceSnapshot: value.priceSnapshot, targetGrade: candidate.targetGrade,
              ...(typeof candidate.targetGrade==='number'?{confirmedCollectionOnly:true}:{}),scope: currentScope }],
              mode: 'single', ledger: { receipts: [], excludedIds: [], quotes: {} }, budget: null },
            valid: () => currentDetailMatches(set.id, expectedPlanBinding)
              && galleryPlanSlots({set,progress:liveProgress(),items:candidate.items,
                scoringLineupIds:candidate.scoringLineupIds ?? null,confirmedOnly:typeof candidate.targetGrade==='number'}).status==='complete' });
      }
    };
    const saved = planCache.get(set.id);
    if (saved?.plan) {
      show(saved.plan);
      if (saved.binding !== planBinding(value, set))
        add(output, 'small', '集合数据或报价已更新，以下保留上次方案；请重新生成以确认金额。', 'gallery-unknown');
    }
    if (saved?.overview) {
      showOverview(saved.overview);
      if (saved.overviewBinding !== planBinding(value, set)) add(overview, 'small', '数据或报价已更新，保留上次各档费用；请重新计算。', 'gallery-unknown');
    }
    if (notice?.message) add(notice.event === 'grade-overview' ? overview : output, 'small', notice.message, 'gallery-unknown gallery-plan-notice');
    button.addEventListener('click', async event => {
      if (!event.isTrusted) return;
      rememberPlanNotice(set.id, { grade: select.value });
      section.querySelectorAll('.gallery-plan-notice').forEach(node => node.remove());
      button.disabled = true; output.replaceChildren(); add(output, 'small', '正在计算…');
      overviewButton.disabled = true; select.disabled = true;
      const chosenGrade = chosenTarget(), surface = { key: surfaceKey, section, grade: chosenGrade, event: 'grade-plan' };
      runningPlanSurfaces.set(set.id, surface);
      const run = setPlanningRun(set, value, output, surface);
      activePlans++;
      const current = run.checkpoint;
      const cancel = add(row, 'button', '取消'); cancel.type = 'button';
      cancel.addEventListener('click', () => { run.stop('FC27_GALLERY_PLAN_USER_CANCELLED'); planningEpoch++; run.report(); });
      try {
      await priceForPlan(value, set, current, output);
      const maxMs = await planningTimeout(current, output);
      if (maxMs == null || !run.capturePrices()) return;
      const binding = run.binding();
      const input = { set, catalog: result.catalog, progress: value.progress, prices: planningPrices(value), targetGrade: chosenGrade,
        ...(typeof chosenGrade==='number'?{confirmedCollectionOnly:true}:{}),
        ...(gradePlanner === planGalleryGrade ? { lineupSearch: true } : {}) };
      const started = performance.now();
      run.captureReplay(input);
        const plan = gradePlanner === planGalleryGrade
          ? await runGalleryPlan(planGalleryGradeSteps(input), { current: run.current, checkpoint: current, maxMs,
            onTiming: values => { for (const [key, value] of Object.entries(values)) run.metrics[key] = Math.round(value); },
            progress: value => { output.textContent = value.seedWork ? `正在建立候选组合… ${count(value.seedWork)} 个计分步骤`
              : value.scoringWork ? `正在计分复核… ${count(value.scoringWork)} 个内部步骤`
              : `正在计算… ${count(value.evaluations)} 个${value.completeLineups ? '完整组合' : '候选'} · ${Math.floor((performance.now() - started) / 1000)} 秒${value.bestPrice != null ? ` · 当前候选最低 ${count(value.bestPrice)} 金币（待最终复核）` : ''}`; } })
          : await gradePlanner(input);
        const plannedSlots=plan && ['ready','achieved'].includes(plan.status)?galleryPlanSlots({set,progress:value.progress,
          items:plan.plans?.[0]?.items ?? [],scoringLineupIds:plan.plans?.[0]?.scoringLineupIds ?? plan.scoringLineupIds ?? null,confirmedOnly:typeof plan.targetGrade==='number'}):null;
        if (plan) void diag({ event: 'grade-plan', phase: 'planner',
          replayInput: input,
          ...run.metrics,
          durationMs: Math.floor(performance.now() - started), deadlineMs: maxMs,
          status: plan.status === 'ready' || plan.status === 'achieved' ? 'success' : 'blocked',
          reason: /^[a-z]+(?:-[a-z]+)*$/.test(plan.reason ?? '') ? `FC27_GALLERY_${plan.reason.replaceAll('-', '_').toUpperCase()}` : undefined,
          count: plan.candidateCount, requestedCount: plan.requestedCandidates,
          quotedCount: plan.quotedCandidateCount, unknownCount: plan.collectionUnknownCount, eaScoreCount: plan.scoreSourceCounts?.ea,
          catalogScoreCount: plan.scoreSourceCounts?.catalog, targetScore: plan.threshold,
          currentScore: plan.currentScore, evaluations: plan.evaluations,
          requiredSlots:set.requiredCards,
          ...(plannedSlots?{acceptedCount:plannedSlots.scoringCount,ownedCount:plannedSlots.ownedCount,purchaseCount:plannedSlots.purchaseCount}:{}),
          searchComplete: plan.searchComplete === true, scopeTruncated: plan.scopeTruncated === true,
          beamTruncated: plan.beamTruncated === true, budgetExhausted: plan.budgetExhausted === true,
          timeExhausted: plan.timeExhausted === true, expandedCount: plan.omittedCandidates,
          cheapestPrice: plan.costAudit?.totalPrice, cheapestScore: plan.costAudit?.score,
          bestPrice: plan.bestCandidate?.totalPrice ?? plan.plans?.[0]?.totalPrice,
          bestScore: plan.bestScore ?? plan.plans?.[0]?.score,
          bestDistance: plan.distanceToTarget, missingPriceCount: plan.missingPriceCount,
        });
        if (plan && current()) {
          attachPlanPrices(plan, [value.priceSnapshot]);
          savePlanCache(set, value, { binding, plan });
          show(plan);
          output.scrollIntoView({ block: 'nearest' });
          if (planCache.get(set.id)?.overview) showOverview(planCache.get(set.id).overview);
        }
        if (!plan) run.stop('FC27_GALLERY_PLAN_INTERRUPTED');
      } catch (error) { run.fail(error); }
      finally { run.report(); button.disabled = false; overviewButton.disabled = false; select.disabled = false; cancel.remove();
        finishSetPlanning(set.id, surface); }
    });
    overviewButton.addEventListener('click', async event => {
      if (!event.isTrusted || overviewButton.disabled) return;
      rememberPlanNotice(set.id, { grade: select.value });
      section.querySelectorAll('.gallery-plan-notice').forEach(node => node.remove());
      const cached = loadPlanningPrices ? null : overviewCache.get(overviewKey);
      if (cached) { showOverview(cached); return; }
      overviewButton.disabled = true; button.disabled = true; select.disabled = true; overview.textContent = '正在计算各档费用…';
      const surface = { key: surfaceKey, section, grade: select.value, event: 'grade-overview' };
      runningPlanSurfaces.set(set.id, surface);
      const run = setPlanningRun(set, value, overview, surface, 'grade-overview');
      const current = run.checkpoint;
      activePlans++;
      try {
        await priceForPlan(value, set, current, overview);
        const maxMs = await planningTimeout(current, overview);
        if (maxMs == null || !run.capturePrices()) return;
        const binding = run.binding();
        const isCurrent = current;
        const plan = await runGalleryGradeOverview({ set, catalog: result.catalog, progress: value.progress, prices: planningPrices(value),
          lineupSearch: gradePlanner === planGalleryGrade }, {
          current: isCurrent, timeoutMs: maxMs,
          progress: state => { overview.textContent = `正在计算各档费用… ${state.completed}/${state.total}`; },
          runGrade: async ({ steps, grade, index, total, timeoutMs }) => {
            const started = performance.now();
            run.captureReplay({ set, catalog: result.catalog, progress: value.progress, prices: planningPrices(value),
              targetGrade: grade.name, lineupSearch: gradePlanner === planGalleryGrade });
            const labelProgress = state => {
              const elapsed = Math.min(timeoutMs, Math.floor(performance.now() - started));
              const detail = state.seedWork ? ` · 候选计分 ${count(state.seedWork)} 步`
                : state.scoringWork ? ` · 复核 ${count(state.scoringWork)} 个内部步骤`
                : ` · ${count(state.evaluations)} 个${state.completeLineups ? '完整组合' : '候选'}${state.bestPrice != null ? ` · 候选 ${count(state.bestPrice)} 金币` : ''}`;
              overview.textContent = `正在计算各档费用… ${index + 1}/${total} · ${grade.name} 档 ${Math.floor(elapsed / 1000)}/${Math.ceil(timeoutMs / 1000)} 秒${detail}`;
            };
            labelProgress({ evaluations: 0 });
            const gradeResult = await runGalleryPlan(steps, { current: run.current, checkpoint: isCurrent, maxMs: timeoutMs, progress: labelProgress,
              onTiming: values => { for (const [key, value] of Object.entries(values)) run.metrics[key] = (run.metrics[key] ?? 0) + Math.round(value); } });
            return gradeResult ? { ...gradeResult, elapsedMs: Math.floor(performance.now() - started) } : gradeResult;
          },
        });
        if (plan && current()) {
          if (plan.status === 'observed' || plan.status === 'partial') {
            overviewCache.set(overviewKey, plan);
            savePlanCache(set, value, { overviewBinding: binding, overview: plan });
            while (overviewCache.size > 8) overviewCache.delete(overviewCache.keys().next().value);
          }
          showOverview(plan);
          if (plan.status === 'partial') add(overview, 'small', '费用计算未完成；已显示部分档位，可单独选择目标档位计算。', 'gallery-unknown');
        }
        if (!plan) run.stop('FC27_GALLERY_PLAN_INTERRUPTED');
      } catch (error) { run.fail(error); }
      finally { run.report(); overviewButton.disabled = false; button.disabled = false; select.disabled = false;
        finishSetPlanning(set.id, surface); }
    });
  };
  const setIconSelections = new Map();
  let categoryId = null, result = null, pending = null, timer = null, active = false;
  let selectedSetId = null, selection = 0, scopeTimer = null, filter = 'all', cardPage = 1, cardQuery = '', cardOrder = 'catalog';
  const selectedCards = new Map();
  let selectionSource = null;
  let selectionBudget = '';
  const updateFooterGeometry = () => {
    const footer = node('gallery-selection-footer');
    if (!footer || footer.hidden) return;
    const box = shadow.querySelector('.body')?.getBoundingClientRect();
    const viewport = document.defaultView?.innerWidth ?? 0;
    if (!box || box.width <= 0) return;
    const inset = Math.min(24, box.width * .04), left = Math.max(8, box.left + inset);
    footer.style.left = `${left}px`;
    footer.style.width = `${Math.max(0, Math.min(box.width - inset * 2, viewport - left - 8))}px`;
  };
  const selectionContext = () => {
    const rows = new Map(), prices = {}, confirmedMissing = new Set();
    if (!selectedCards.size) return { rows: [], prices, valid: true };
    for (const detail of details.values()) {
      const fresh = detail.status === 'observed' && detail.stale !== true && detail.poolStale !== true;
      for (const row of detail.progress?.rows ?? []) {
        const id = String(row.eaId), previous = rows.get(id);
        if (!previous || row.collected === true || fresh && previous.collected !== true) rows.set(id, row);
        if (fresh && !isGalleryOwned(row) && row.collected === false) confirmedMissing.add(id);
      }
      Object.assign(prices, planningPrices(detail) ?? {});
    }
    return { rows: [...rows.values()], prices, valid: [...selectedCards.keys()].every(id => confirmedMissing.has(id)) };
  };
  const showBrowseLevel = () => {
    const detail = selectedSetId !== null, category = categoryId !== null;
    if (listingRange) {
      listingRange.querySelector('[value="set"]').disabled = !detail || jointMode;
      if (!detail || jointMode) listingRange.value = 'purchased';
    }
    node('gallery-summary').hidden = detail || category;
    node('gallery-sets').hidden = detail || !category;
    node('gallery-set-detail').hidden = !detail;
    const back = node('gallery-back');
    back.hidden = !detail && !category;
    back.setAttribute('aria-label', detail ? '返回集合' : '返回分类');
    back.title = detail ? '返回集合' : '返回分类';
    node('gallery-browse-title').textContent = detail
      ? result?.catalog?.categories.flatMap(row => row.sets).find(row => row.id === selectedSetId)?.name ?? ''
      : result?.catalog?.categories.find(row => row.id === categoryId)?.name ?? '';
    node('gallery-browse-nav').hidden = jointMode || !detail && !category;
    node('gallery-selection-footer').hidden = !active || !detail || jointMode;
    updateFooterGeometry();
  };
  const details = new Map();
  const emblemPool = set => {
    const detail = details.get(set.id);
    return detail?.pool?.items ?? detail?.progress?.rows ?? [];
  };
  // Display state only; never used to price or authorize a purchase. It must
  // survive detail DOM replacement without extending the market cache TTL.
  const comparisonViews = new Map();
  const overviewCache = new Map();
  // Planning output is independent from the DOM. A sync/render cycle may
  // replace the detail subtree, but it must not erase the user's last plan.
  const planCache = new Map();
  // Small, account-scoped choices/notices only, not quotes/approvals or a new
  // persistent history. A redraw must not change the requested grade or erase
  // why a plan stopped. Retry clears the notice, account/source clear both.
  const planNotices = new Map();
  const rememberPlanNotice = (id, notice) => {
    planNotices.delete(id); planNotices.set(id, notice);
    while (planNotices.size > 20) planNotices.delete(planNotices.keys().next().value);
  };
  const restoringPlans = new Map();
  const setIdentity = set => ({ id: set?.id, name: set?.name, slug: set?.slug, requiredCards: set?.requiredCards,
    rules: set?.rules,
    grades: (set?.grades ?? []).map(grade => ({ name: grade.name, threshold: grade.threshold, rewards: grade.rewards })) });
  const planBinding = (value, set) => JSON.stringify([scope(), result?.source, setIdentity(set), result?.catalog?.tags, galleryPlanningStateKey(value)]);
  const materialBinding = (value, set) => planBinding({ ...value, prices: {}, priceSnapshot: null }, set);
  // Catalog observations may be new objects with identical business content.
  // Revalidate only this set/rules/material; freeze quotes after our read and
  // recheck at cooperative slice boundaries, not on every scoring micro-yield.
  const setPlanningRun = (set, value, output, surface, event = 'grade-plan') => {
    ++planningEpoch;
    const identity = scope(), expectedMaterial = materialBinding(value, set), metrics = {};
    let expectedBinding = null, reason = null, failed = false, reported = false, replayInput = null;
    const stop = code => { reason ??= code; return false; };
    const current = () => {
      if (reason) return false;
      if (disposed || !active || selectedSetId !== set.id || jointMode || !output.isConnected) return stop('FC27_GALLERY_PLAN_VIEW_CHANGED');
      // A followed, unrelated set can invalidate joint planning's epoch.
      // This single-set run is owned by its own surface, not that global epoch.
      if (runningPlanSurfaces.get(set.id) !== surface) return stop('FC27_GALLERY_PLAN_REPLACED');
      return true;
    };
    const checkpoint = () => {
      if (identity !== scope()) return stop('FC27_GALLERY_PLAN_ACCOUNT_CHANGED');
      if (!current()) return false;
      const latest = details.get(set.id), liveSet = currentGallerySet(set.id);
      if (!liveSet || materialBinding(latest, liveSet) !== expectedMaterial) return stop('FC27_GALLERY_PLAN_INPUT_CHANGED');
      if (expectedBinding !== null && planBinding(latest, liveSet) !== expectedBinding) return stop('FC27_GALLERY_PLAN_QUOTES_CHANGED');
      return true;
    };
    return { current, checkpoint, stop, metrics, binding: () => expectedBinding,
      captureReplay(input) { replayInput = input; },
      capturePrices() {
        if (!checkpoint()) return false;
        // A harmless sync may replace the detail while the price read was
        // pending. Associate these same fresh quotes with its current twin.
        const latest = details.get(set.id);
        if (!loadPlanningPrices && planBinding(latest, set) !== planBinding(value, set)) return stop('FC27_GALLERY_PLAN_QUOTES_CHANGED');
        if (latest !== value) Object.assign(latest, { priceSnapshot: value.priceSnapshot, prices: value.prices });
        expectedBinding = planBinding(value, set);
        return checkpoint();
      },
      fail(error) {
        if (!checkpoint()) return;
        failed = true;
        stop(/^FC27_[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'FC27_GALLERY_GRADE_PLANNER_FAILED');
      },
      report() {
        if (!reason || reported) return;
        reported = true;
        void diag({ event, phase: 'planner', status: failed ? 'failed' : 'cancelled', reason, replayInput, ...metrics });
        if (disposed || identity !== scope() || runningPlanSurfaces.get(set.id) !== surface) return;
        const messages = {
          FC27_GALLERY_PLAN_USER_CANCELLED: '计算已取消，可重新生成。',
          FC27_GALLERY_PLAN_INPUT_CHANGED: '当前合集规则或收集状态已更新，计算已停止，请重新生成。',
          FC27_GALLERY_PLAN_QUOTES_CHANGED: '报价已更新或到期，计算已停止，请重新生成以核价。',
          FC27_GALLERY_PLAN_VIEW_CHANGED: '已离开当前合集，计算已停止。',
          FC27_GALLERY_PLAN_REPLACED: '已开始其他计算，本次计算已停止。',
          FC27_GALLERY_PLAN_PRICE_UNAVAILABLE: '当前所选价格来源没有返回可用报价，尚未开始计算；未购买。请稍后重试或检查价格来源。',
          FC27_GALLERY_PLAN_PRICE_TIMEOUT: '本轮查价已达到 90 秒上限，所选来源未返回可用报价；未购买。可稍后重新生成。',
        };
        const message = messages[reason] ?? (failed ? `方案生成失败：${reason}。请重试或导出诊断日志。` : '本次计算已中断，可重新生成；未进行购买。');
        rememberPlanNotice(set.id, { event, message, grade: surface.grade });
        if (output.isConnected) {
          output.replaceChildren();
          add(output, 'small', message, 'gallery-unknown gallery-plan-notice');
        }
      },
    };
  };
  const finishSetPlanning = (id, surface) => {
    activePlans = Math.max(0, activePlans - 1);
    if (runningPlanSurfaces.get(id) === surface) runningPlanSurfaces.delete(id);
    if (catalogRefreshDeferred) queueMicrotask(() => {
      if (!activePlans && !roadmapBusy && active && !disposed && catalogRefreshDeferred) check();
    });
  };
  const savePlanCache = (set, value, patch) => {
    const current = planCache.get(set.id) ?? { binding: planBinding(value, set), overviewBinding: planBinding(value, set), plan: null, overview: null, stale: false };
    const next = { ...current, ...patch, binding: patch.binding ?? current.binding, stale: false };
    planCache.set(set.id, next);
    if (planStore && currentScope && result?.source) {
      const scopeAtStart = currentScope, source = result.source, record = { binding: next.binding, overviewBinding: next.overviewBinding, plan: next.plan, overview: next.overview };
      void Promise.resolve(planStore.save(scopeAtStart, source, set.id, record)).catch(() => {});
    }
    return next;
  };
  const restorePlanCache = async (set, value) => {
    if (!planStore || !currentScope || !result?.source) return;
    const scopeAtStart = currentScope, source = result.source;
    if (planCache.has(set.id)) return;
    const key = JSON.stringify([scopeAtStart, source, set.id]);
    if (restoringPlans.has(key)) return restoringPlans.get(key);
    const task = Promise.resolve().then(async () => { try {
      const loaded = await planStore.load(scopeAtStart, source, set.id);
      if (disposed || scopeAtStart !== currentScope || source !== result?.source || planCache.has(set.id)) return;
      if (loaded?.status === 'observed') {
        const record = loaded.record;
        const expected = planBinding(details.get(set.id) ?? value, currentGallerySet(set.id) ?? set);
        planCache.set(set.id, { binding: record.binding, overviewBinding: record.overviewBinding, plan: record.plan, overview: record.overview, stale: record.binding !== expected });
      }
    } catch { /* A missing cache never blocks live collection reads. */ }
    finally { if (restoringPlans.get(key) === task) restoringPlans.delete(key); } });
    restoringPlans.set(key, task);
    return task;
  };
  const currentGallerySet = id => result?.catalog?.categories?.flatMap(category => category.sets ?? [])
    .find(set => set.id === id) ?? null;
  // A sync refresh is allowed to replace the detail object while preserving
  // the same account, set, cards and prices.  Buttons must follow that
  // semantic state instead of retaining the old object reference.  The
  // reference check was the reason a plan button silently did nothing after
  // leaving and re-entering a set.
  const thisDetailCurrent = (value, id) => details.get(id) === value && selectedSetId === id && !jointMode;
  const currentDetailMatches = (id, expectedBinding) => {
    const current = details.get(id), set = currentGallerySet(id);
    if (!set || selectedSetId !== id || jointMode || current?.status !== 'observed'
      || current.stale || current.poolStale) return false;
    return planBinding(current, set) === expectedBinding
      && planCache.get(id)?.binding === expectedBinding;
  };
  const jointTargets = new Map();
  const catalogObjective = () => node('gallery-joint-objective').value === 'catalog';
  let jointMode = false;
  let targetsIdentity = null, targetsEpoch = 0, restoringTargets = false;
  let planningEpoch = 0;
  let activePlans = 0;
  let jointRun = null;
  let syncing = false, syncRefresh = null;
  let foregroundSync = null, resumeBackground = false;
  let autoSyncKey = null;
  const targetStatus = text => { node('gallery-target-status').textContent = text; };
  const targetValue = () => ({ targets: [...jointTargets].map(([setId, grade]) => ({ setId, grade })),
    budget: node('gallery-joint-budget').value.trim() ? Number(node('gallery-joint-budget').value) : null });
  const persistTargets = () => {
    if (!targetStore || restoringTargets || !currentScope || !result?.source) return;
    const scopeAtStart = currentScope, source = result.source, epoch = targetsEpoch;
    const value = targetValue();
    if (value.budget !== null && (!Number.isSafeInteger(value.budget) || value.budget < 0)) {
      targetStatus('请输入非负整数预算，当前输入未保存'); return;
    }
    targetStatus('正在保存目标…');
    void Promise.resolve().then(() => targetStore.save(scopeAtStart, source, value)).then(saved => {
      if (!disposed && epoch === targetsEpoch && scopeAtStart === currentScope && source === result?.source) {
        targetStatus(saved?.status === 'observed' ? '' : '目标保存失败，当前选择仍可使用');
      }
    }).catch(() => { if (!disposed && epoch === targetsEpoch) targetStatus('目标保存失败，当前选择仍可使用'); });
  };
  const reconcileTargets = () => {
    if (!result?.catalog || result.stale || result.cached === true || result.status !== 'observed' || restoringTargets) return;
    const before = targetValue(), after = reconcileGalleryTargets({ ...before, budget: null }, result.catalog);
    if (JSON.stringify(before.targets) === JSON.stringify(after.targets)) return;
    jointTargets.clear(); for (const row of after.targets) jointTargets.set(row.setId, row.grade);
    invalidateJoint(); persistTargets();
  };
  const restoreTargets = () => {
    if (!targetStore || !currentScope || !result?.source) return;
    const identity = JSON.stringify([currentScope, result.source]);
    if (targetsIdentity === identity) return;
    targetsIdentity = identity;
    const epoch = ++targetsEpoch, scopeAtStart = currentScope, source = result.source;
    restoringTargets = true; targetStatus('正在恢复目标…');
    node('gallery-joint-budget').disabled = true;
    void Promise.resolve().then(() => targetStore.load(scopeAtStart, source)).then(saved => {
      if (disposed || epoch !== targetsEpoch || scopeAtStart !== scope() || source !== result?.source) return;
      if (saved?.status === 'observed') {
        jointTargets.clear(); for (const row of saved.targets) jointTargets.set(row.setId, row.grade);
        node('gallery-joint-budget').value = saved.budget === null ? '' : String(saved.budget);
        targetStatus('');
      } else targetStatus('目标恢复失败，暂用当前页面选择');
    }).catch(() => { if (!disposed && epoch === targetsEpoch) targetStatus('目标恢复失败，暂用当前页面选择'); })
      .finally(() => {
        if (disposed || epoch !== targetsEpoch) return;
        if (checkScope() === false || source !== result?.source) return;
        restoringTargets = false; node('gallery-joint-budget').disabled = false;
        reconcileTargets(); renderJoint(); renderSets();
        if (!activePlans && !jointMode && selectedSetId && details.has(selectedSetId)) {
          const set = result?.catalog.categories.flatMap(category => category.sets).find(set => set.id === selectedSetId);
          if (set) renderSetDetail(details.get(selectedSetId), set);
        }
      });
  };
  const invalidateJoint = (message = '') => {
    planningEpoch++;
    const output = node('gallery-joint-output');
    const hadPlan = output.hasChildNodes();
    output.replaceChildren();
    if (message && hadPlan) add(output, 'small', message, 'gallery-unknown');
  };
  const renderJoint = () => {
    const container = node('gallery-joint-targets'); container.replaceChildren();
    node('gallery-joint-count').textContent = String(jointTargets.size);
    node('gallery-joint-plan').disabled = !jointTargets.size || restoringTargets || jointRun === planningEpoch;
    const rewardSelect = node('gallery-joint-reward'), previousReward = rewardSelect.value;
    rewardSelect.replaceChildren(); rewardSelect.hidden = !catalogObjective();
    for (const choice of galleryRewardOptions([...jointTargets.keys()].map(id => ({ set: currentGallerySet(id) })))) {
      const option = document.createElement('option'); option.value = choice.key; option.textContent = choice.label; rewardSelect.append(option);
    }
    if ([...rewardSelect.options].some(row => row.value === previousReward)) rewardSelect.value = previousReward;
    if (catalogObjective() && !rewardSelect.options.length) node('gallery-joint-plan').disabled = true;
    if (!jointTargets.size) { add(container, 'small', '尚无联合目标'); return; }
    const sets = result?.catalog?.categories.flatMap(category => category.sets) ?? [];
    for (const [id, grade] of jointTargets) {
      const set = sets.find(set => set.id === id);
      const row = add(container, 'div', '', 'gallery-joint-target'); row.dataset.setId = id;
      if (!set) {
        add(row, 'strong', id); add(row, 'small', '集合暂不在当前目录，目标保留待核实');
        const remove = add(row, 'button', '×'); remove.title = '移除目标'; remove.setAttribute('aria-label', `移除 ${id}`);
        remove.disabled = restoringTargets;
        remove.addEventListener('click', event => { if (!event.isTrusted || checkScope() === false) return; jointTargets.delete(id); invalidateJoint(); renderJoint(); renderSets(); persistTargets(); });
        continue;
      }
      add(row, 'strong', set.name);
      const select = document.createElement('select'); select.setAttribute('aria-label', `${set.name} 目标等级`);
      for (const grade of set.grades) { const option = document.createElement('option'); option.value = grade.name;
        option.textContent = `${grade.name} · ${count(grade.threshold)}`; select.append(option); }
      select.value = grade; select.disabled = restoringTargets || catalogObjective(); row.append(select);
      select.addEventListener('change', () => { if (restoringTargets || checkScope() === false) return; jointTargets.set(id, select.value); invalidateJoint(); persistTargets(); });
      const remove = add(row, 'button', '×'); remove.title = '移除目标'; remove.setAttribute('aria-label', `移除 ${set.name}`);
      remove.disabled = restoringTargets;
      remove.addEventListener('click', event => { if (!event.isTrusted || checkScope() === false) return; jointTargets.delete(id); invalidateJoint(); renderJoint(); renderSets(); persistTargets(); });
      const value = details.get(id);
      if (!value?.progress || value.status !== 'observed' || value.stale || value.poolStale) add(row, 'small', '集合状态待更新', 'gallery-unknown');
      else add(row, 'small', scoreText(scoreSummary(value, set)));
      if (typeof loadSet === 'function' && ['futgg', 'fodder'].includes(result.source)) {
        const open = add(row, 'button', '查看卡片', 'gallery-target-open');
        open.addEventListener('click', event => { if (!event.isTrusted) return; setJointMode(false); void loadSetDetails(set); });
      }
    }
  };
  const setJointMode = enabled => {
    if (jointMode !== enabled) planningEpoch++;
    jointMode = enabled;
    node('gallery-browse').hidden = enabled; node('gallery-joint').hidden = !enabled;
    node('gallery-mode-browse').setAttribute('aria-pressed', String(!enabled));
    node('gallery-mode-joint').setAttribute('aria-pressed', String(enabled));
    showBrowseLevel();
    if (enabled) { disposeNativeCards(); renderJoint(); }
    else if (selectedSetId && details.has(selectedSetId)) {
      const set = result?.catalog.categories.flatMap(category => category.sets).find(set => set.id === selectedSetId);
      if (set) renderSetDetail(details.get(selectedSetId), set);
    }
  };
  const showJointPlan = (plan, inputs = []) => {
    const output = node('gallery-joint-output'); output.replaceChildren();
    if (plan.collectionUnknownCount) add(output, 'small', `${plan.collectionUnknownCount} 条收集状态待核实，已排除其计分和采购；按其余已确认卡规划。`, 'gallery-unknown');
    const rewardEstimate = plan.rewardEstimate;
    if (rewardEstimate) {
      const note = add(output, 'small', `目录预估 · ${rewardEstimate.label} · 当前 ${count(rewardEstimate.baselineQuantity)}`, 'gallery-unknown');
      note.title = '每个集合累计已达到的各级目录奖励；不同奖励不折算金币。领取状态未知。';
    }
    if (plan.status === 'achieved' && rewardEstimate) { add(output, 'p', '所选目录奖励已达当前目录上限，无需补卡。领取状态未确认。'); return; }
    if (plan.status === 'achieved') { add(output, 'p', '当前联合目标已达到，无需补卡。'); return; }
    if (plan.status !== 'ready') {
      const messages = { 'search-time-exhausted': '本次计算达到时间上限，尚不能确认无解；可在 Settings 增加时间上限后重试', 'target-state-unknown': '集合状态待更新', 'price-unknown': '缺少有效报价，预算方案尚未确定',
        'search-budget-exhausted': '搜索预算耗尽，尚不能确认无解', 'candidate-search-truncated': '候选范围不完整，尚不能确认无解',
        'beam-search-truncated': '有界搜索未找到方案，尚不能确认无解', 'score-selection-bounded': '计分选队尚未穷尽，尚不能确认无解',
        'score-conditions-unknown': '部分计分属性待核实', 'collection-status-unknown': '已确认材料尚未找到方案，未知收集卡排除后不能确认无解', 'budget-unreachable': '当前预算不足',
        'target-unreachable': '当前材料达不到联合目标', 'version-facts-conflict': '集合间的版本状态不一致，需要更新',
        'budget-invalid': '请输入非负整数预算', 'target-context-mismatch': '集合账号或平台不一致',
        'reward-budget-required': '目录预估需要总预算', 'reward-type-unknown': '请选择目录奖励类型',
        'reward-improvement-not-found': '本次有界搜索未找到更高目录奖励，不代表全局无解' };
      add(output, 'p', messages[plan.reason] ?? '联合规划暂不可用', 'gallery-unknown');
      for (const target of plan.targets ?? []) add(output, 'small', `${target.name} · ${target.targetGrade} · 已知贡献还差 ${count(target.pointsMissing)} 分`);
      return;
    }
    if (!plan.searchComplete) add(output, 'small', rewardEstimate ? '有界目录预估，不保证奖励最多或总价最低。' : '有界候选方案，不保证最低总价。', 'gallery-unknown');
    if (plan.costAudit) add(output, 'small', `按单卡价格选取的完整组合为 ${count(plan.costAudit.totalPrice)} 金币，最低目标计分 ${count(plan.costAudit.score)} 分。`, 'gallery-unknown');
    for (const [index, planRow] of plan.plans.entries()) {
      const detail = add(output, 'details'); detail.open = index === 0;
      add(detail, 'summary', `方案 ${index + 1} · ${planRow.items.length} 张 · ${planRow.totalPrice == null ? '报价未知' : `${count(planRow.totalPrice)} 🪙`}`);
      if (planRow.remainingBudget != null) add(detail, 'small', `剩余预算 ${count(planRow.remainingBudget)} 🪙`);
      if (planRow.estimated) add(detail, 'small', '包含公开估分', 'gallery-unknown');
      if (planRow.rewardEstimate) {
        const estimate = planRow.rewardEstimate;
        add(detail, 'strong', `${estimate.label} · ${count(estimate.baselineQuantity)} → ${count(estimate.projectedQuantity)}（目录差额 +${count(estimate.change)}）`);
        if (estimate.projectedTargets.some(target => !target.rewardsComplete)) add(detail, 'small', '目录未提供全部奖励', 'gallery-unknown');
      }
      if (inputs.length && !rewardEstimate) {
        const benchmark = add(detail, 'button', '对照逐集合'); benchmark.type = 'button';
        const comparison = add(detail, 'output', '', 'gallery-joint-benchmark');
        const frozen = structuredClone(inputs), identity = scope();
        benchmark.addEventListener('click', async event => {
          if (!event.isTrusted || benchmark.disabled) return;
          benchmark.disabled = true; comparison.textContent = '计算逐集合基准…';
          const token = ++planningEpoch;
          try {
            const maxMs = await planningTimeout(() => active && !disposed && token === planningEpoch && identity === scope() && comparison.isConnected, comparison);
            if (maxMs == null) return;
            const baseline = await runGalleryPlan(planGallerySequentialSteps({ targets: frozen }), {
              current: () => active && !disposed && token === planningEpoch && identity === scope() && comparison.isConnected,
              maxMs,
            });
            if (!baseline) return;
            const value = baseline.status === 'observed' ? benchmarkGalleryPlans({ jointPlan: planRow, individualPlans: baseline.plans }) : baseline;
            comparison.textContent = value.status === 'observed'
              ? `逐集合 ${count(value.separatePrice)} 金币 · 联合 ${count(value.jointPrice)} 金币 · 差额 ${count(value.savings)} 金币`
              : `基准未完整计算 · ${value.reason ?? '待核实'}`;
          } catch { void diag({ event: 'joint-benchmark', phase: 'planner', status: 'failed', reason: 'FC27_GALLERY_JOINT_BENCHMARK_FAILED' }); if (comparison.isConnected) comparison.textContent = '基准暂不可用'; }
          finally { benchmark.disabled = false; }
        });
      }
      const targets = add(detail, 'table');
      for (const target of planRow.targets) {
        const row = add(targets, 'tr'); add(row, 'th', `${target.name} · ${target.targetGrade ?? '未达档位'}`);
        add(row, 'td', `${count(target.score)} 分`);
        add(row, 'td', target.rewards.map(reward => reward.label).join('、') || '无目录奖励');
      }
      add(detail, 'small', '奖励为目录内容，未确认可领或新增收益。');
      const list = add(detail, 'ul');
      for (const item of planRow.items) add(list, 'li', `${item.name ?? item.eaId} · ${item.version ?? ''} · ${purchasePriceText(item)}${item.targetIds.length > 1 ? ` · 共用 ${item.targetIds.length} 个目标` : ''}`);
      const targetsBinding = JSON.stringify([...jointTargets]);
      const jointBinding = () => JSON.stringify([targetValue().budget, node('gallery-joint-objective').value, node('gallery-joint-reward').value,
        [...jointTargets].map(([id, grade]) => [id, grade,
        planBinding(details.get(id), currentGallerySet(id))]).sort((a, b) => a[0].localeCompare(b[0]))]);
      const jointSemanticBinding = jointBinding();
      // Replanning after explicit market failures preserves this scenario's
      // achieved grades rather than silently reverting to the old selectors.
      const replanTargets = planRow.rewardEstimate ? inputs.flatMap(target => {
        const grade = planRow.targets.find(row => row.setId === target.set.id)?.targetGrade;
        return grade ? [{ ...target, targetGrade: grade }] : [];
      }) : inputs;
      purchaseButton(detail, planRow.items, `joint:${targetsBinding}:${planRow.items.map(item => item.eaId).join(',')}`,
        { budget: targetValue().budget,
          replanContext: { targets: replanTargets, mode: 'joint', ledger: { receipts: [], excludedIds: [], quotes: {} }, budget: targetValue().budget },
          valid: () => jointMode && JSON.stringify([...jointTargets]) === targetsBinding
            && jointBinding() === jointSemanticBinding });
    }
  };
  node('gallery-mode-browse').addEventListener('click', () => setJointMode(false));
  node('gallery-mode-joint').addEventListener('click', () => setJointMode(true));
  node('gallery-joint-objective').addEventListener('change', () => {
    if (checkScope() === false) return;
    invalidateJoint(); renderJoint();
  });
  node('gallery-joint-reward').addEventListener('change', () => { if (checkScope() !== false) invalidateJoint(); });
  node('gallery-joint-budget').addEventListener('input', event => { if (!event.isTrusted || checkScope() === false) return; invalidateJoint(); persistTargets(); });
  node('gallery-joint-plan').addEventListener('click', async event => {
    if (!event.isTrusted || restoringTargets) return;
    checkScope();
    const sets = result?.catalog?.categories.flatMap(category => category.sets) ?? [];
    const targets = [];
    for (const [id, targetGrade] of jointTargets) {
      const value = details.get(id), set = sets.find(set => set.id === id);
      if (!set || !value?.progress || value.status !== 'observed' || value.stale || value.poolStale) {
        void diag({ event: 'joint-plan', phase: 'preflight', status: 'blocked', reason: 'FC27_GALLERY_JOINT_TARGET_STATE_UNKNOWN', count: targets.length });
        showJointPlan({ status: 'partial', reason: 'target-state-unknown' }); return;
      }
      targets.push({ set, catalog: result.catalog, progress: value.progress, prices: planningPrices(value),
        scope: currentScope, targetGrade });
    }
    const rawBudget = node('gallery-joint-budget').value.trim(), budget = rawBudget ? Number(rawBudget) : null;
    const catalogRewardKey = catalogObjective() ? node('gallery-joint-reward').value : null;
    if (catalogObjective() && budget === null) { showJointPlan({ status: 'unavailable', reason: 'reward-budget-required' }); return; }
    const token = ++planningEpoch, identity = scope();
    jointRun = token;
    const current = () => !disposed && active && token === planningEpoch && identity === scope() && jointMode;
    const button = node('gallery-joint-plan'); button.disabled = true;
    const output = node('gallery-joint-output'); output.textContent = '正在计算…';
    const cancel = add(node('gallery-joint-controls') ?? button.parentElement, 'button', '取消');
    cancel.addEventListener('click', () => { planningEpoch++; output.textContent = '计算已取消'; });
    try {
      const maxMs = await planningTimeout(current, output);
      if (maxMs == null) return;
      if (loadPlanningPrices) {
        const priced = await priceGalleryPlanningTargets(targets, { load: loadPlanningPrices, current,
          onProgress: state => { output.textContent = `读取 ${state.source} 报价 ${state.index}/${state.total}`; } });
        targets.splice(0, targets.length, ...priced);
        for (const target of targets) Object.assign(details.get(target.set.id), { prices: target.prices, priceSnapshot: target.priceSnapshot });
      }
      const refreshIds = loadPlanningPrices ? [] : [...new Set(targets.filter(target => {
        const value = details.get(target.set.id);
        return needsPriceRefresh(value);
      }).flatMap(target => target.progress.rows.filter(row => row.collected === false && !isGalleryOwned(row)).map(row => row.eaId)))].sort((a, b) => a - b);
      if (refreshIds.length && typeof loadPrices === 'function') {
        output.textContent = '正在更新公开报价…';
        const snapshots = [];
        for (let start = 0; start < refreshIds.length; start += 250) {
          if (!current()) return;
          snapshots.push(await loadPrices(refreshIds.slice(start, start + 250)));
        }
        if (!current()) return;
        const priceSnapshot = { prices: {}, freshPrices: {}, expiresAt: null };
        for (const snapshot of snapshots) {
          Object.assign(priceSnapshot.prices, snapshot?.prices ?? {});
          Object.assign(priceSnapshot.freshPrices, snapshot?.freshPrices ?? {});
          if (snapshot?.expiresAt != null) priceSnapshot.expiresAt = Math.min(priceSnapshot.expiresAt ?? Infinity, snapshot.expiresAt);
        }
        for (const target of targets) {
          const previous = details.get(target.set.id);
          if (!needsPriceRefresh(previous)) continue;
          const value = { ...previous, priceSnapshot, prices: priceSnapshot.prices };
          details.set(target.set.id, value); target.prices = planningPrices(value);
        }
      }
      void diag({ event: 'joint-plan', phase: 'planner', status: 'started', count: targets.length });
      const plan = await runGalleryPlan(planGalleryJointSteps({ targets, budget, catalogRewardKey }), { current, maxMs,
        progress: value => { output.textContent = value.scoringWork ? `正在计分… ${count(value.scoringWork)} 次评估` : `正在计算… ${value.evaluations} 个候选`; } });
      if (plan) void diag({ event: 'joint-plan', phase: 'planner', status: plan.status === 'ready' || plan.status === 'achieved' ? 'success' : 'blocked',
        replayInput: { targets, budget, catalogRewardKey },
        reason: /^[a-z]+(?:-[a-z]+)*$/.test(plan.reason ?? '') ? `FC27_GALLERY_JOINT_${plan.reason.replaceAll('-', '_').toUpperCase()}` : undefined,
        evaluations: plan.evaluations, count: targets.length, requestedCount: plan.candidateCount,
        retainedCount: plan.candidateCount, expandedCount: plan.omittedCandidates,
        quotedCount: plan.quotedCandidateCount, unknownCount: plan.collectionUnknownCount, bestPrice: plan.plans?.[0]?.totalPrice,
        beamTruncated: plan.beamTruncated === true, budgetExhausted: plan.budgetExhausted === true,
        timeExhausted: plan.timeExhausted === true,
        searchComplete: plan.searchComplete === true, scopeTruncated: plan.scopeTruncated === true });
      if (plan && current()) showJointPlan(attachPlanPrices(plan, targets.map(target => target.priceSnapshot)), targets);
    } catch { void diag({ event: 'joint-plan', phase: 'planner', status: 'failed', reason: 'FC27_GALLERY_JOINT_PLANNER_FAILED', count: targets.length }); if (current()) showJointPlan({ status: 'unavailable', reason: 'planner-failed' }); }
    finally {
      if (jointRun === token) { jointRun = null; button.disabled = !jointTargets.size || restoringTargets; }
      cancel.remove();
    }
  });
  const invalidated = new Set();
  let detailRequest = null;
  const scope = () => { try { return accountScope(); } catch { return null; } };
  let currentScope = scope();
  const checkScope = () => {
    const next = scope();
    if (next === currentScope) return true;
    scoreQueue.cancel(); scoredSets.clear(); overviewCache.clear(); planCache.clear(); planNotices.clear();
    currentScope = next; selection++; selectedSetId = null; details.clear(); comparisonViews.clear();
    runningPlanSurfaces.clear();
    roadmapTarget = null; roadmap?.close();
    levelPanel?.setActive(false); if (active) levelPanel?.setActive(true);
    if (node('gallery-accounting')) { node('gallery-accounting').hidden = true; node('gallery-accounting-summary').textContent = ''; }
    selectedCards.clear(); selectionSource = null; selectionBudget = ''; cardPage = 1;
    foregroundSync = null; resumeBackground = false;
    if (syncing) sync?.stop();
    jointTargets.clear(); node('gallery-joint-budget').value = '';
    node('gallery-joint-objective').value = 'grade';
    targetsIdentity = null; ++targetsEpoch; restoringTargets = false;
    node('gallery-joint-budget').disabled = false; targetStatus('');
    invalidateJoint(); restoreTargets(); renderJoint();
    disposeNativeCards(node('gallery-set-detail'));
    node('gallery-set-detail').replaceChildren();
    categoryId = null; showBrowseLevel();
    if (result) { renderSets(); updateCategoryScores(); }
    updateSyncButton(); void refreshShared();
    return false;
  };

  const renderSetDetail = (value, set) => {
    const target = node('gallery-set-detail'); target.replaceChildren(); showBrowseLevel();
    node('gallery-selection-footer').replaceChildren(); node('gallery-selection-footer').hidden = true;
    const heading = add(target, 'div', '', 'gallery-detail-heading');
    const headingIdentity = add(heading, 'div', '', 'gallery-identity');
    add(headingIdentity, 'h3', set.name);
    if (sync) {
      const button = add(heading, 'button', '同步当前集合', 'gallery-sync-current'); button.title = '同步当前集合';
      // Background work must not disable a foreground collection refresh.
      button.disabled = foregroundSync?.setId === set.id;
      button.addEventListener('click', event => {
        if (event.isTrusted) void loadSetDetails(set, { force: true });
      });
    }
    if (!value || value.status === 'loading') {
      add(target, 'p', '正在读取卡池和账号状态…');
      const rows = value?.preview?.progress?.rows ?? value?.preview?.pool?.items;
      if (rows?.length) {
        const list = add(target, 'div', '', 'gallery-card-list');
        for (const item of paginateGalleryCards(rows, { page: cardPage }).rows) {
          const row = item.name ? item : { ...item, name: item.cardName, version: item.rarityName };
          const card = add(list, 'article', '', 'gallery-player-card gallery-card');
          const art = add(card, 'div', '', 'gallery-player-art');
          cardImage(art, row, value.preview.runtimeCards, set.id);
          const meta = add(card, 'div', '', 'gallery-player-meta');
          add(meta, 'strong', row.name);
          add(meta, 'span', [row.overall, row.version].filter(Boolean).join(' · '));
        }
      }
      releaseDetachedCards();
      return;
    }
    if (!value.progress) {
      releaseDetachedCards();
      add(target, 'p', value.reason ?? '集合卡池或账号进度暂不可用', 'gallery-unknown'); return;
    }
    const progress = value.progress;
    const summary = scoreSummary(value, set, 3);
    if (value.status !== 'observed') add(target, 'small', `账号状态未同步 · ${value.reason ?? '读取失败'}`, 'gallery-unknown');
    if (value.priceError) add(target, 'small', `价格读取失败 · ${value.priceError}`, 'gallery-unknown');
    if (value.priceSnapshot?.deferred) add(target, 'small', '大合集展示报价按需读取；点击“生成方案”时按所选来源核价，不预查全目录。', 'gallery-unknown');
    else if (value.priceSnapshot?.stale || priceExpired(value)) add(target, 'small', '报价快照待更新', 'gallery-unknown');
    const first = progress.rows[0];
    const emblems = add(headingIdentity, 'div', '', 'gallery-emblems');
    image(emblems, asset('club', first?.clubEaId), '俱乐部徽章', 'gallery-emblem');
    image(emblems, asset('league', first?.leagueEaId), '联赛标志', 'gallery-emblem');
    const overview = add(target, 'div', '', 'gallery-overview');
    const unconfirmed = progress.totals.unknown === progress.totals.total && progress.totals.total > 0;
    add(overview, 'strong', unconfirmed ? '?' : String(progress.totals.collected), 'gallery-big-count');
    add(overview, 'span', unconfirmed ? '待同步' : progress.candidateOnly ? '候选内已收集' : '已确认收集', 'gallery-muted');
    add(overview, 'span', `计分名额 ${set.requiredCards} 张`, 'gallery-muted');
    add(overview, 'span', `${progress.totals.missing} 缺失 · ${progress.totals.unknown} 待核实`, 'gallery-muted');
    add(overview, 'span', progress.candidateOnly
      ? `高分候选 ${progress.totals.total} / 全部 ${progress.poolSize ?? '?'}`
      : `卡池 ${progress.totals.total}`, 'gallery-muted');
    gradeTrack(overview, set.grades, summary);
    const rewards = add(target, 'details', '', 'gallery-rewards');
    add(rewards, 'summary', '等级奖励');
    for (const grade of set.grades) {
      const row = add(rewards, 'div', '', 'gallery-reward-row');
      add(row, 'strong', grade.name);
      add(row, 'span', `${count(grade.threshold)} 分`);
      add(row, 'span', grade.rewards.map(reward => reward.label).join('、') || (grade.rewardsComplete ? '无奖励' : '非代币奖励未提供'));
    }
    const facts = add(target, 'details', '', 'gallery-facts'); add(facts, 'summary', '收集状态详情');
    add(facts, 'small', `Club 可见 ${progress.totals.inClub} / 未知 ${progress.totals.clubUnknown} · 首任可见 ${progress.totals.firstOwned} / 未知 ${progress.totals.firstOwnedUnknown}`);
    add(facts, 'small', 'Club 来自当前缓存；未看到不等于没有。公开分值与 EA 单卡基础分分别显示。');
    if (value.stale) add(target, 'small', `更新未成功，保留最近快照 · ${value.reason ?? ''}`, 'gallery-unknown');
    if (value.poolStale) add(target, 'small', '公共卡池暂时无法更新，使用上次卡池。', 'gallery-unknown');
    if (value.fetchedAt) add(target, 'small', `收集状态读取于 ${date(value.fetchedAt)}`);
    renderScoring(target, summary, value);
    const cachedPlan = planCache.get(set.id);
    if (cachedPlan) cachedPlan.stale = cachedPlan.binding !== planBinding(value, set);
    renderPlan(target, value, set, summary);
    if (selectionSource !== result?.source) {
      selectedCards.clear(); selectionSource = result?.source ?? null; cardPage = 1;
    }
    const filters = add(target, 'div', '', 'row gallery-card-filters');
    for (const [key, label] of [['all','全部'],['collected','已收集'],['missing','未收集'],['unknown','待核实'],['held','持有'],['lineup','计分阵容'],['firstOwned','First Owner']]) {
      const button = add(filters, 'button', label); button.setAttribute('aria-pressed', String(filter === key));
      button.addEventListener('click', event => { if (!event.isTrusted) return; filter = key; cardPage = 1; renderSetDetail(value, set); });
    }
    const cardTools = add(target, 'div', '', 'row gallery-card-tools');
    const search = add(cardTools, 'input'); search.type = 'search'; search.value = cardQuery; search.placeholder = '搜索球员'; search.setAttribute('aria-label', '搜索球员');
    const order = document.createElement('select'); order.setAttribute('aria-label', '卡片排序');
    for (const [key, label] of [['catalog', '目录顺序'], ['name', '名称'], ['score', 'Gallery 分数'], ['price', '价格']]) { const option = document.createElement('option'); option.value = key; option.textContent = label; option.selected = cardOrder === key; order.append(option); }
    cardTools.append(order);
    const clear = add(cardTools, 'button', '×'); clear.title = '清除选择'; clear.setAttribute('aria-label', '清除选择'); clear.type = 'button'; clear.disabled = !selectedCards.size;
    const missingRows = progress.rows.filter(row => !isGalleryOwned(row) && row.collected === false);
    const cheapCount = add(cardTools, 'input'); cheapCount.type = 'number'; cheapCount.min = '1'; cheapCount.max = String(Math.max(1, missingRows.length));
    cheapCount.value = String(Math.max(1, set.requiredCards - progress.totals.collected)); cheapCount.setAttribute('aria-label', '最低价选卡数量'); cheapCount.className = 'gallery-cheapest-count';
    const cheapest = add(cardTools, 'button', '最低价 N 张'); cheapest.type = 'button'; cheapest.disabled = typeof purchase !== 'function' || !missingRows.length;
    const filtered = filterGalleryCards(progress.rows, { filter, query: cardQuery, order: cardOrder, prices: planningPrices(value) ?? {}, lineupIds: summary?.lineup?.map(row => row.eaId) ?? [] });
    const page = paginateGalleryCards(filtered, { page: cardPage, pageSize: 24 }); cardPage = page.page;
    add(cardTools, 'span', `${page.total ? `${(page.page - 1) * page.pageSize + 1}-${Math.min(page.page * page.pageSize, page.total)}` : 0} / ${page.total}`, 'gallery-card-page');
    const previous = add(cardTools, 'button', '←'); previous.type = 'button'; previous.title = '上一页'; previous.setAttribute('aria-label', '上一页'); previous.disabled = page.page <= 1;
    const next = add(cardTools, 'button', '→'); next.type = 'button'; next.title = '下一页'; next.setAttribute('aria-label', '下一页'); next.disabled = page.page >= page.pages;
    const reconciled = reconcileGallerySelection(selectedCards, selectionContext().rows);
    selectedCards.clear(); for (const [id, row] of reconciled) selectedCards.set(id, row);
    const list = add(target, 'div', '', 'gallery-card-list');
    const selectionBar = node('gallery-selection-footer'); selectionBar.hidden = typeof purchase !== 'function' || !selectedCards.size;
    const selectedBuy = typeof purchase === 'function' ? add(selectionBar, 'button', 'Buy 0', 'primary gallery-purchase') : null;
    const selectionSummary = add(selectionBar, 'span', '', 'gallery-selection-summary');
    const preview = add(selectionBar, 'div', '', 'gallery-selection-preview'); preview.setAttribute('role', 'status');
    let selectedSummary, previewEpoch = 0;
    const updateSelected = () => {
      const context = selectionContext();
      selectedSummary = summarizeGallerySelection(selectedCards, context.rows, context.prices);
      if (selectedBuy) { selectedBuy.disabled = !selectedSummary.count || buying || !context.valid || value.status !== 'observed' || value.stale || value.poolStale; selectedBuy.textContent = `Buy ${selectedSummary.count}`; }
      selectionBar.hidden = typeof purchase !== 'function' || !selectedSummary.count;
      updateFooterGeometry();
      clear.disabled = !selectedSummary.count;
      selectionSummary.textContent = `${selectedSummary.count} 张 · ${selectedSummary.totalPrice == null ? '报价未知' : `${count(selectedSummary.totalPrice)} 金币`}`;
      for (const button of list.querySelectorAll('.gallery-card-select')) {
        const id = button.closest('[data-definition-id]').dataset.definitionId, added = selectedCards.has(id);
        button.textContent = added ? 'Added' : 'Buy'; button.setAttribute('aria-pressed', String(added));
        button.style.color = added ? '#152c22' : ''; button.style.opacity = added ? '1' : ''; button.style.fontWeight = added ? '700' : '';
        button.setAttribute('aria-label', `${added ? '移除' : '添加'} ${button.dataset.cardName}`);
      }
      const token = ++previewEpoch;
      if (!selectedSummary.count) { preview.replaceChildren(); return; }
      preview.textContent = '预计等级计算中…';
      void runGalleryPlan(previewGallerySelectionSteps({ set, catalog: result.catalog, progress,
        selectedIds: selectedSummary.selected.map(row => row.eaId) }), { current: () => token === previewEpoch && thisDetailCurrent(value, set.id) && preview.isConnected,
        maxMs: 1500 }).then(summary => {
        if (!summary) return;
        preview.textContent = `预计 ${scoreText(summary)}${summary.estimated ? ' · 公开估分' : ''}`;
      }).catch(() => { if (preview.isConnected && token === previewEpoch) preview.textContent = '预计等级暂不可用'; });
    };
    if (selectedBuy) {
      const budget = add(selectionBar, 'input'); budget.type = 'number'; budget.min = '0'; budget.max = '165000000'; budget.step = '1'; budget.value = selectionBudget;
      budget.placeholder = '总预算（可选）'; budget.setAttribute('aria-label', '购买总预算'); budget.style.maxWidth = '160px';
      budget.addEventListener('input', event => { if (event.isTrusted) selectionBudget = budget.value; });
      selectedBuy.addEventListener('click', event => {
        if (!event.isTrusted || !thisDetailCurrent(value, set.id) || value.stale || value.poolStale || buying || checkScope() === false) return;
        const context = selectionContext();
        if (!context.valid) return;
        const currentSelection = summarizeGallerySelection(selectedCards, context.rows, context.prices);
        if (currentSelection.count !== selectedCards.size) { updateSelected(); return; }
        const total = budget.value.trim() ? Number(budget.value) : null;
        void runPurchase({ items: currentSelection.selected.map(row => ({ eaId: row.eaId, name: row.name, definitionId: row.eaId })), binding: `cards:${result.source}:${[...selectedCards.keys()].sort().join(',')}`, budget: total });
      });
    }
    clear.disabled = !selectedCards.size;
    clear.addEventListener('click', event => { if (!event.isTrusted) return; selectedCards.clear(); updateSelected(); });
    cheapest.addEventListener('click', event => {
      if (!event.isTrusted) return;
      const candidates = selectCheapestGalleryCards(filtered, Number(cheapCount.value), planningPrices(value) ?? {});
      for (const row of candidates) selectedCards.set(String(row.eaId), { eaId: row.eaId, name: row.name });
      updateSelected();
    });
    search.addEventListener('change', event => { if (!event.isTrusted) return; cardQuery = search.value; cardPage = 1; renderSetDetail(value, set); });
    order.addEventListener('change', event => { if (!event.isTrusted) return; cardOrder = order.value; cardPage = 1; renderSetDetail(value, set); });
    previous.addEventListener('click', event => { if (!event.isTrusted) return; cardPage--; renderSetDetail(value, set); });
    next.addEventListener('click', event => { if (!event.isTrusted) return; cardPage++; renderSetDetail(value, set); });
    const scoredIds = new Set(summary?.lineup?.map(row => row.eaId) ?? []);
    for (const row of page.rows) {
      const card = add(list, 'article', '', 'gallery-card gallery-player-card');
      card.dataset.definitionId = String(row.eaId);
      card.dataset.rarityId = String(row.rarityEaId ?? '');
      const art = add(card, 'div', '', 'gallery-player-art');
      art.dataset.galleryCardArt = String(row.eaId);
      if (selectedBuy && !isGalleryOwned(row) && row.collected === false && value.status === 'observed' && !value.stale && !value.poolStale) {
        const select = add(art, 'button', selectedCards.has(String(row.eaId)) ? 'Added' : 'Buy', 'gallery-card-select');
        select.type = 'button'; select.setAttribute('aria-label', `${selectedCards.has(String(row.eaId)) ? '移除' : '添加'} ${row.name} ${row.version ?? ''}`);
        select.dataset.cardName = `${row.name} ${row.version ?? ''}`;
        select.setAttribute('aria-pressed', String(selectedCards.has(String(row.eaId))));
        if (selectedCards.has(String(row.eaId))) { select.style.color = '#152c22'; select.style.opacity = '1'; select.style.fontWeight = '700'; }
        select.addEventListener('click', event => {
          if (!event.isTrusted) return;
          if (selectedCards.has(String(row.eaId))) selectedCards.delete(String(row.eaId));
          else selectedCards.set(String(row.eaId), { eaId: row.eaId, name: row.name });
          updateSelected();
        });
      }
      const price = cachedPrice(row, value);
      const priceBar = add(art, 'div', '', 'gallery-card-pricebar');
      const priceLabel = add(priceBar, 'span', price == null ? '价格未知' : `${price.toLocaleString()} 🪙`, 'gallery-card-price');
      const stalePrice = price != null && (priceExpired(value) || value.priceSnapshot?.staleIds?.includes(row.eaId)
        || value.priceSnapshot && !Object.hasOwn(value.priceSnapshot.prices, row.eaId));
      if (stalePrice) { priceLabel.dataset.priceState = 'snapshot'; priceLabel.title = '旧报价快照，不用于方案成本'; priceLabel.classList.add('gallery-unknown'); }
      add(priceBar, 'span', `Gallery ${row.galleryScore == null ? '—' : row.galleryScore.toLocaleString()}`, 'gallery-card-gallery-score');
      cardImage(art, row, value.runtimeCards, set.id);
      const selectControl = art.querySelector('.gallery-card-select');
      if (selectControl) art.append(selectControl);
      const meta = add(card, 'div', '', 'gallery-player-meta');
      add(meta, 'strong', row.name);
      add(meta, 'span', `${row.overall ?? '—'} OVR · ${row.version ?? '版本未知'}`, 'gallery-player-version');
      const logos = add(meta, 'div', '', 'gallery-player-logos');
      image(logos, asset('club', row.clubEaId), '俱乐部', 'gallery-mini-emblem');
      image(logos, asset('league', row.leagueEaId), '联赛', 'gallery-mini-emblem');
      image(logos, asset('nation', row.nationEaId), '国籍', 'gallery-mini-emblem');
      const flags = add(meta, 'div', '', 'gallery-player-flags');
      statusIcon(flags, row.collected, row.collected === true ? '已收集' : row.collected === false ? '未收集' : '收集状态未知');
      statusIcon(flags, row.inClub, row.inClub === true ? 'Club 可见' : row.inClub === false && row.held ? '其他库存区持有，Club 未看到' : row.inClub === false ? 'Club 未看到' : 'Club 状态未知');
      statusIcon(flags, row.firstOwned, row.firstOwned === true ? 'First Owner' : row.firstOwned === false ? '非 First Owner' : 'First Owner 未知');
      add(meta, 'span', `EA ${row.gradingScore == null ? '未知' : row.gradingScore}`, 'gallery-player-score');
      const firstOwnerAction = galleryFirstOwnerHistoryAction(row);
      if (typeof setFirstOwner === 'function' && firstOwnerAction) {
        const localFirstOwner = firstOwnerAction === 'clear';
        const firstOwner = add(meta, 'button', localFirstOwner ? '清除历史 FO' : '标记历史 FO', 'gallery-first-owner-toggle');
        firstOwner.type = 'button';
        firstOwner.title = localFirstOwner
          ? '清除本地首任历史声明，恢复自动识别结果；不改变 EA 记录'
          : '仅在确定曾首任获得这个版本时标记；仅从市场买过的不要标记。只影响 FCAT 本地估分，不改变 EA 记录';
        firstOwner.addEventListener('click', async event => {
          if (!event.isTrusted || checkScope() === false || !thisDetailCurrent(value, set.id)) return;
          const identity = scope();
          firstOwner.disabled = true;
          try {
            await setFirstOwner(row.eaId, localFirstOwner ? null : true);
            const current = details.get(set.id);
            if (!current || current !== value || identity !== scope() || !thisDetailCurrent(value, set.id)) return;
            // Local history is shared by exact version across collections.
            // Undo reveals observed EA evidence without another service read.
            for (const [id, detail] of details) {
              if (!detail.progress?.rows.some(item => item.eaId === row.eaId)) continue;
              const rows = detail.progress.rows.map(item => {
                if (item.eaId !== row.eaId) return item;
                const observed = item.observedFirstOwned ?? (item.firstOwnedSource === 'ea-observed' ? item.firstOwned : null);
                const automatic = observed ?? item.enhancerFirstOwned ?? null;
                return { ...item, observedFirstOwned: observed, firstOwned: localFirstOwner ? automatic : true,
                  firstOwnedSource: localFirstOwner ? observed !== null ? 'ea-observed'
                    : automatic !== null ? 'enhancer-history' : null : 'local-history' };
              });
              details.set(id, { ...detail, progress: { ...detail.progress, rows, totals: { ...detail.progress.totals,
                firstOwned: rows.filter(item => item.firstOwned === true).length,
                firstOwnedUnknown: rows.filter(item => item.firstOwned === null).length } } });
            }
            invalidateJoint('First Owner 历史已更新，请重新生成');
            renderSetDetail(details.get(set.id), set);
          } catch {
            firstOwner.title = '本地 FO 历史保存失败';
            if (identity === scope() && thisDetailCurrent(value, set.id)) {
              const failure = meta.querySelector('.gallery-first-owner-error') ?? add(meta, 'small', '', 'gallery-first-owner-error');
              failure.textContent = '本地 FO 历史保存失败，请重试';
            }
          }
          finally { if (firstOwner.isConnected) firstOwner.disabled = false; }
        });
      }
      if (scoredIds.has(row.eaId)) add(meta, 'span', '计分阵容成员', 'badge gallery-score-member');
      if (typeof marketCompare === 'function' && !isGalleryOwned(row) && row.collected === false) {
        const compare = add(meta, 'button', '比价', 'gallery-card-compare'); compare.type = 'button';
        const comparison = add(meta, 'small', '', 'gallery-market-comparison');
        const compareScope = scope(), compareSource = result?.source;
        const key = JSON.stringify([compareScope, compareSource, set.id, row.eaId]);
        const current = () => !disposed && active && !jointMode && selectedSetId === set.id
          && compareScope === scope() && compareSource === result?.source && comparison.isConnected;
        const paint = state => {
          if (!current()) return;
          compare.disabled = state?.pending === true;
          comparison.title = '';
          meta.querySelector('.gallery-market-listings')?.remove();
          if (!state) { comparison.textContent = ''; return; }
          if (state.pending) { comparison.textContent = '读取 EA 可见最低价…'; return; }
          const quote = state.quote;
          if (quote?.status !== 'observed') {
            comparison.textContent = `比价暂不可用 · ${quote?.reason ?? '未知'}`;
            comparison.title = quote?.reason ?? ''; return;
          }
          const reference = cachedPrice(row, details.get(set.id) ?? value);
          comparison.textContent = `EA ${quote.price == null ? '无有效挂牌' : `${count(quote.price)} 金币`} · 参考 ${reference == null ? '未知' : `${count(reference)} 金币`}`;
          if (quote.listings?.length) {
            const detail = add(meta, 'details', '', 'gallery-market-listings');
            add(detail, 'summary', `EA 可见报价 ${quote.listings.length} 条`);
            for (const listing of quote.listings.slice(0, 3)) add(detail, 'small', `${count(listing.buyNow)} 金币 · 剩余 ${listing.expires ?? '?'} 秒`);
          }
        };
        const stored = comparisonViews.get(key);
        if (stored && (stored.pending || stored.expiresAt > Date.now())) {
          stored.paint = paint; paint(stored);
        } else comparisonViews.delete(key);
        compare.addEventListener('click', async event => {
          if (!event.isTrusted || !current() || comparisonViews.get(key)?.pending) return;
          const currentRow = details.get(set.id)?.progress?.rows.find(item => item.eaId === row.eaId);
          if (!currentRow || isGalleryOwned(currentRow) || currentRow.collected !== false) return;
          const state = { pending: true, quote: null, expiresAt: 0, paint };
          comparisonViews.set(key, state);
          while (comparisonViews.size > 100) comparisonViews.delete(comparisonViews.keys().next().value);
          paint(state);
          try {
            state.quote = await marketCompare(row.eaId);
          } catch {
            state.quote = { status: 'blocked', reason: 'FC27_GALLERY_COMPARE_VIEW_FAILED' };
            void diag({ event: 'market-compare', phase: 'view', status: 'failed', reason: state.quote.reason });
          } finally {
            state.pending = false;
            state.expiresAt = (state.quote?.observedAt ?? Date.now()) + 30000;
            // A render can rebind paint to the replacement card; an account
            // change clears the entry and can never receive this old reply.
            if (comparisonViews.get(key) === state) state.paint(state);
          }
        });
      }
    }
    updateSelected();
    updateFooterGeometry();
    releaseDetachedCards();
  };

  const loadSetDetails = (set, { force = false } = {}) => {
    if (typeof loadSet !== 'function') return;
    if (checkScope() === false) return;
    if (!force && !invalidated.has(set.id) && selectedSetId === set.id && foregroundSync?.token === selection && detailRequest?.id === set.id) return detailRequest.task;
    // A user-selected collection always wins over background all-set mapping.
    // The loader then performs the exact pool/progress read for this set.
    const priority = sync?.prioritize?.(set.id);
    categoryId = result?.catalog?.categories.find(row => row.sets.some(candidate => candidate.id === set.id))?.id ?? null;
    const changingSet = selectedSetId !== set.id;
    selectedSetId = set.id;
    if (changingSet) { cardPage = 1; cardQuery = ''; cardOrder = 'catalog'; }
    filter = 'all'; const token = ++selection, startedScope = currentScope, source = result?.source;
    force = force || invalidated.has(set.id);
    foregroundSync = { token, setId: set.id, name: set.name, progress: { phase: 'catalog', index: 0, total: 1, completed: 0 } };
    // A forced refresh must follow, not coalesce into, the pre-change read.
    const prior = force && detailRequest?.id === set.id && detailRequest.source === source ? detailRequest.task : null;
    const startedAt = performance.now();
    const elapsed = () => Math.round(performance.now() - startedAt);
    const cached = !force && startedScope && details.get(set.id);
    let preview = cached?.scope === startedScope && cached?.progress ? cached : null;
    renderSetDetail({ status: 'loading', preview }, set);
    let firstListMs = preview?.progress.rows.length ? elapsed() : null;
    let previewFrame = null;
    const stopPreview = () => {
      if (previewFrame !== null) document.defaultView.cancelAnimationFrame(previewFrame);
      previewFrame = null;
    };
    const onPreview = value => {
      if (token !== selection || startedScope !== scope() || source !== result?.source || disposed || jointMode) return;
      if (value.scope && value.scope !== startedScope) return;
      if (preview && !value.progress) return;
      preview = value;
      if (previewFrame !== null) return;
      previewFrame = document.defaultView.requestAnimationFrame(() => {
        previewFrame = null;
        if (token !== selection || startedScope !== scope() || source !== result?.source || disposed || jointMode) return;
        renderSetDetail({ status: 'loading', preview }, set);
        if ((preview.progress?.rows ?? preview.pool?.items)?.length) firstListMs ??= elapsed();
      });
    };
    updateSyncButton();
    const task = Promise.resolve(priority).then(() => prior).then(() => {
      checkScope();
      if (token !== selection || startedScope !== currentScope) return null;
      return loadSet({ source, setId: set.id, set, force, onPreview, onProgress: progress => {
        if (foregroundSync?.token !== token || startedScope !== scope() || disposed) return;
        foregroundSync.progress = progress; updateSyncButton();
      } });
    })
      .then(async value => {
        checkScope();
        if (!value || token !== selection || source !== result?.source || startedScope !== currentScope || value.scope && value.scope !== currentScope) return;
        if (value.status === 'observed' && !value.poolStale) invalidated.delete(set.id);
        const changed = jointTargets.has(set.id) && galleryPlanningStateKey(details.get(set.id)) !== galleryPlanningStateKey(value);
        details.set(set.id, value);
        await restorePlanCache(set, value);
        if (token !== selection || source !== result?.source || startedScope !== currentScope) return;
        if (changed) invalidateJoint('目标材料或报价已更新，请重新生成方案。');
        renderJoint(); renderSets(); refreshCategoryEmblems(); updateCategoryScores({ enqueue: true });
        const currentSet = result.catalog.categories.flatMap(category => category.sets).find(row => row.id === set.id);
        if (currentSet && !jointMode) {
          stopPreview();
          renderSetDetail(details.get(set.id) ?? value, currentSet);
          const durationMs = elapsed();
          void diag({ event: 'set-open', source, phase: 'detail', status: value.status,
            setId: set.sourceId ?? Number(String(set.id).split(':').pop()), count: value.progress?.rows.length ?? 0,
            durationMs, ...(firstListMs !== null || value.progress?.rows.length ? { firstListMs: firstListMs ?? durationMs } : {}) });
        }
      })
      .catch(error => {
        checkScope();
        const value = { status: 'blocked', reason: /^FC27_[A-Z_]+$/.test(error?.message) ? error.message : 'FC27_GALLERY_PROGRESS_UNAVAILABLE' };
        if (token === selection) renderSetDetail(value, set);
      }).finally(() => {
        stopPreview();
        if (foregroundSync?.token === token) { foregroundSync = null; updateSyncButton(); }
        Promise.resolve(priority).then(interrupted => {
          if (interrupted && !disposed && active && startedScope === scope()) resumeBackground = true;
          if (resumeBackground && !foregroundSync && !disposed && active && !syncing) {
            resumeBackground = false; void synchronize(null, { background: true });
          }
        });
      });
    detailRequest = { id: set.id, source, task };
    return task;
  };

  const renderSets = () => {
    const categories = result?.catalog?.categories ?? [];
    const category = categories.find(row => row.id === categoryId);
    const list = node('gallery-set-list'); list.replaceChildren();
    if (!category) { showBrowseLevel(); return; }
    node('gallery-category-title').textContent = category.name;
    const summaries = new Map([...details].map(([id, value]) => [id, value?.progress?.totals]));
    const filtered = browseGallerySets(result?.catalog, { categoryId, query: node('gallery-search').value,
      order: node('gallery-sort').value, followedOnly: node('gallery-followed').checked,
      targets: targetValue().targets, summaries });
    if (!filtered.length) add(list, 'p', '没有匹配的集合', 'gallery-unknown');
    for (const { set } of filtered) {
      const card = add(list, 'article', '', 'gallery-set'); card.dataset.setId = set.id;
      const title = add(card, 'div', '', 'gallery-set-title');
      const items = emblemPool(set);
      const configuredIcons = assets?.set?.(set.name, category, set, items);
      const titleIcons = Array.isArray(configuredIcons) && configuredIcons.length
        ? configuredIcons
        : ['leagues', 'rarities'].includes(category.slug) ? []
          : items.slice(0, 3).map(item => asset('club', item.clubEaId));
      const iconBox = add(title, 'span', '', 'gallery-set-icons');
      const iconKind = category.slug === 'leagues' ? 'league' : category.slug === 'rarities' ? 'rarity' : 'club';
      const candidates = (Array.isArray(titleIcons) ? titleIcons : [titleIcons]).map(value =>
        typeof value === 'string' && value.startsWith('https://') ? value : asset(iconKind, value)).filter(Boolean);
      let chosen = setIconSelections.get(set.id);
      if (!chosen || chosen.key !== JSON.stringify(candidates)) {
        chosen = { key: JSON.stringify(candidates), src: selectGallerySetIcon(candidates) };
        setIconSelections.set(set.id, chosen);
      }
      showEmblems(iconBox, chosen.src ? [chosen.src] : [], candidates, set.name, 'gallery-set-icon', iconKind);
      add(title, 'h4', set.name).title = set.name;
      const watch = add(title, 'button', jointTargets.has(set.id) ? '★' : '☆', 'gallery-watch');
      watch.type = 'button'; watch.title = jointTargets.has(set.id) ? '取消关注' : '关注集合';
      watch.setAttribute('aria-label', `${watch.title} ${set.name}`);
      watch.setAttribute('aria-pressed', String(jointTargets.has(set.id))); watch.disabled = restoringTargets;
      watch.addEventListener('click', event => {
        event.stopPropagation();
        if (!event.isTrusted || restoringTargets) return;
        if (checkScope() === false) return;
        if (restoringTargets) return;
        if (jointTargets.has(set.id)) jointTargets.delete(set.id);
        else jointTargets.set(set.id, scoreSummary(details.get(set.id), set)?.nextGrade ?? set.grades[0].name);
        invalidateJoint(); renderJoint(); renderSets(); persistTargets();
      });
      if (result.changes?.added.includes(set.id)) add(card, 'span', '新集合', 'badge');
      const detail = details.get(set.id), totals = detail?.progress?.totals, summary = scoreSummary(detail, set, 2);
      const grades = add(card, 'div', '', 'gallery-grades');
      gradeTrack(grades, set.grades, summary);
      const metrics = add(card, 'div', '', 'gallery-set-metrics');
      const collected = add(metrics, 'span', `已收集 ${totals ? Math.min(totals.collected, set.requiredCards) : '?'} / ${set.requiredCards}`, 'gallery-collected');
      collected.title = totals ? `完整收藏 ${totals.collected} 张 / 计分需要 ${set.requiredCards} 张 · ${totals.unknown} 待核实` : '收集进度：未同步';
      if (!totals || totals.total > 0 && totals.unknown === totals.total) collected.textContent = `已收集 ? / ${set.requiredCards}`;
      const score = add(metrics, 'span', '', 'gallery-summary');
      renderSetScore(score, summary);
      renderRewardSummary(metrics, [set]);
      if (detail?.progress?.candidateOnly) {
        const candidate = add(metrics, 'span', '▣', 'gallery-collection-flag');
        candidate.title = `高分候选 ${detail.progress.totals?.total ?? '?'} / 全部 ${detail.progress.poolSize ?? '?'}`;
        candidate.setAttribute('aria-label', candidate.title);
      }
      if (detail?.stale || detail?.poolStale) {
        const snapshot = add(metrics, 'span', '◷', 'gallery-collection-flag');
        snapshot.title = '当前显示最近一次快照'; snapshot.setAttribute('aria-label', snapshot.title);
      }
      if (typeof loadSet === 'function' && ['futgg', 'fodder'].includes(result.source)) {
        const button = add(card, 'button', '查看卡片', 'gallery-open-set');
        button.title = `查看 ${set.name} 卡片`;
        button.type = 'button'; button.addEventListener('click', event => { if (event.isTrusted) void loadSetDetails(set); });
        card.addEventListener('click', event => { if (event.isTrusted && !event.target.closest?.('button')) void loadSetDetails(set); });
      }
    }
    showBrowseLevel();
  };

  const applySyncDetails = values => {
    const sets = result?.catalog?.categories.flatMap(category => category.sets) ?? [];
    let changed = false, selectedChanged = false, jointChanged = false;
    for (const value of values ?? []) {
      const setId = value?.pool?.setId ?? value?.progress?.setId;
      const source = value?.pool?.source ?? value?.progress?.source;
      const id = `${source}:${setId}`;
      if (source !== result?.source || !sets.some(set => set.id === id)
          || value.scope && value.scope !== currentScope || !value.progress) continue;
      const previous = details.get(id);
      if (previous && JSON.stringify(previous.progress) === JSON.stringify(value.progress)
          && previous.pool?.revision === value.pool?.revision && previous.stale === value.stale
          && sameGalleryRuntimeCards(previous.runtimeCards, value.runtimeCards)) continue;
      const merged = { ...previous, ...value };
      if (jointTargets.has(id) && galleryPlanningStateKey(previous) !== galleryPlanningStateKey(merged)) jointChanged = true;
      details.set(id, merged);
      const set = sets.find(row => row.id === id);
      scoreSummary(merged, set, id === selectedSetId ? 3 : 0);
      changed = true; if (id === selectedSetId) selectedChanged = true;
    }
    if (!changed) return;
    if (jointChanged) invalidateJoint('目标材料或报价已更新，请重新生成方案。');
    renderJoint(); renderSets(); updateCategoryScores(); refreshCategoryEmblems();
    if (selectedChanged && !activePlans && !foregroundSync && !jointMode && selectedSetId != null && details.has(selectedSetId)) {
      const set = result?.catalog?.categories.flatMap(category => category.sets).find(row => row.id === selectedSetId);
      if (set) renderSetDetail(details.get(selectedSetId), set);
    }
  };
  const updateSyncButton = () => {
    if (!sync) return;
    const currentSetButton = node('gallery-set-detail').querySelector('.gallery-sync-current');
    if (currentSetButton) currentSetButton.disabled = foregroundSync?.setId === selectedSetId;
    const state = sync.state();
    const button = node('gallery-sync');
    button.hidden = false;
    button.disabled = syncing || state.busy || !result?.catalog || !['futgg', 'fodder'].includes(result.source);
    button.title = '完整复核全部收集；平时自动增量合并';
    // Read-only inspection needs to distinguish an active background task from
    // a stale disabled button without exposing account scope or card data.
    button.dataset.syncState = JSON.stringify({ busy: !!state.busy, synced: !!state.synced,
      task: state.task ?? { active: false }, readerBusy: !!state.reader?.busy,
      progress: state.progress ? { phase: state.progress.phase ?? null, index: state.progress.index ?? null,
        total: state.progress.total ?? null, completed: state.progress.completed ?? null,
        pages: state.progress.pages ?? null, count: state.progress.count ?? null } : null });
    node('gallery-sync-time').textContent = state.syncedAt ? `上次同步 ${date(state.syncedAt)}` : '尚未同步';
    node('gallery-sync-time').title = '进入 Gallery 后恢复账号缓存并增量同步；页面可见时每 5 分钟检查。已收集记录保留，复查最多 1000 个未收集版本。积分按数据变化重新计算，当前集合优先。';
    const progress = foregroundSync?.progress ?? state.progress;
    const bar = node('gallery-background-progress');
    if (progress && (foregroundSync || state.busy && !state.synced) && ['futgg', 'fodder'].includes(result?.source)) {
      const phase = ({ pools: '同步集合卡池', 'pool-check': '检查卡池变化', cache: '恢复集合缓存', catalog: '读取集合目录' })[progress.phase] ?? '同步 EA 收集';
      const index = Number.isSafeInteger(progress.index) ? progress.index : 0;
      const total = Number.isSafeInteger(progress.total) ? progress.total : 0;
      bar.hidden = false; bar.max = total || 1;
      bar.value = Math.min(progress.completed ?? Math.max(0, index - 1), total || 1);
      const page = Number.isSafeInteger(progress.pages) ? ` · 已读 ${progress.pages} 页` : '';
      const count = Number.isSafeInteger(progress.count) ? ` · 已读 ${progress.count}` : '';
      const collection = foregroundSync ? `${foregroundSync.name} · ` : '';
      const changes = Number.isSafeInteger(progress.changed) ? ` · 复用 ${progress.reused ?? 0} · 更新 ${progress.changed}` : '';
      node('gallery-progress-note').textContent = `${collection}${phase} ${index}/${total}${page}${count}${changes}`;
    } else if (bar) {
      bar.hidden = true; bar.value = 0;
    }
  };
  const refreshShared = () => {
    if (!sync || disposed || !active || syncing || !result || syncRefresh || roadmapBusy) return syncRefresh;
    const identity = scope(), source = result.source;
    syncRefresh = Promise.resolve(sync.peekDetails(source)).then(values => {
      if (!disposed && active && !syncing && !roadmapBusy && scope() === identity && result?.source === source) applySyncDetails(values);
    }).catch(() => {}).finally(() => { syncRefresh = null; updateSyncButton(); });
    return syncRefresh;
  };
  const synchronize = async (setId = null, { background = false } = {}) => {
    if (!sync || syncing || !active || checkScope() === false) return;
    const identity = scope(), source = result?.source;
    syncing = true; updateSyncButton();
    const dialog = node('gallery-sync-dialog');
    node('gallery-sync-message').textContent = '正在同步收集…';
    node('gallery-sync-progress').value = 0;
    if (!background && !dialog.open) dialog.showModal();
    let outcome;
    try {
      outcome = await sync.sync({ source, setId, force: !background, onProgress: progress => {
        if (disposed || identity !== scope()) { sync.stop(); return; }
        node('gallery-sync-progress').max = progress.total || 1;
        node('gallery-sync-progress').value = progress.completed ?? Math.max(0, progress.index - 1);
        const page = Number.isSafeInteger(progress.pages) ? ` · 已读 ${progress.pages} 页` : '';
        const count = Number.isSafeInteger(progress.count) ? ` · 已读 ${progress.count}` : '';
        const phase = ({ pools: '映射集合', 'pool-check': '检查卡池变化', cache: '恢复集合缓存', catalog: '读取集合目录' })[progress.phase] ?? '同步收集';
        const changes = Number.isSafeInteger(progress.changed) ? ` · 复用 ${progress.reused ?? 0} · 更新 ${progress.changed}` : '';
        node('gallery-sync-message').textContent = `${phase} ${progress.index}/${progress.total}${page}${count}${changes}`;
        if (progress.details?.length) applySyncDetails(progress.details);
        updateSyncButton();
      } });
      if (!disposed && identity === scope() && result?.source === source) {
        applySyncDetails(outcome.details ?? await sync.peekDetails(source));
        node('gallery-progress-note').textContent = outcome.status === 'observed' ? '收集已同步'
          : outcome.status === 'stopped' ? '同步已停止，已确认记录保留'
            : outcome.status === 'partial' ? `收集已同步，${outcome.failures.length} 个集合卡池待更新`
              : `同步未完成 · ${outcome.reason ?? '读取失败'}`;
      }
    } catch { if (identity === scope()) node('gallery-progress-note').textContent = '同步未完成，已确认记录保留'; }
    finally {
      syncing = false; if (dialog.open) dialog.close(); updateSyncButton();
      if (resumeBackground && !foregroundSync && !disposed && active && identity === scope()) {
        resumeBackground = false; void synchronize(null, { background: true });
      }
      if (!activePlans && !foregroundSync && selectedSetId && details.has(selectedSetId)) {
        const set = result?.catalog?.categories.flatMap(category => category.sets).find(row => row.id === selectedSetId);
        if (set) renderSetDetail(details.get(selectedSetId), set);
      }
    }
  };
  const unsubscribeSync = sync?.subscribe(refreshShared);
  node('gallery-sync').addEventListener('click', event => { if (event.isTrusted) void synchronize(); });
  node('gallery-sync-stop').addEventListener('click', () => sync?.stop());
  node('gallery-sync-dialog').addEventListener('cancel', event => { event.preventDefault(); sync?.stop(); });

  const renderCategoryEmblems = (box, row, leagueSets) => {
    const icons = assets?.category?.(row.slug, row.name, row.sets, leagueSets, emblemPool) ?? [];
    const candidates = (Array.isArray(icons) ? icons : [icons]).filter(src => typeof src === 'string' && src.startsWith('https://'));
    const key = JSON.stringify([row.id, candidates]);
    if (box.dataset.iconKey === key) return;
    box.dataset.iconKey = key;
    if (!categoryIconSelections.has(key)) {
      if (categoryIconSelections.size >= 256) categoryIconSelections.clear();
      categoryIconSelections.set(key, selectGalleryCategoryIcons(candidates));
    }
    box.replaceChildren();
    showEmblems(box, categoryIconSelections.get(key), candidates, row.name, 'gallery-category-icon', row.slug === 'rarities' ? 'rarity' : 'league');
  };
  let emblemRequest;
  const refreshCategoryEmblems = () => {
    const categories = result?.catalog?.categories ?? [];
    const leagueSets = categories.find(row => row.slug === 'leagues')?.sets ?? [];
    for (const button of node('gallery-categories').children) {
      const row = categories.find(candidate => candidate.id === button.dataset.categoryId);
      if (row) renderCategoryEmblems(button.querySelector('.gallery-category-icons'), row, leagueSets);
    }
    const pending = assets?.loadMissingRarities?.();
    if (pending && pending !== emblemRequest) {
      emblemRequest = pending;
      pending.then(loaded => {
        if (!loaded || disposed || !active) return;
        refreshCategoryEmblems();
        if (result?.catalog?.categories.find(row => row.id === categoryId)?.slug === 'rarities') renderSets();
      });
    }
  };
  const render = value => {
    if (disposed) return;
    const previous = result;
    result = value;
    const catalog = value?.catalog;
    if (!catalog) {
      node('gallery-source').textContent = '目录暂不可用';
      node('gallery-status').textContent = '公开目录读取失败，已有快照会保留。';
      return;
    }
    // Compare displayed snapshots; provider change metadata can be replayed
    // by peek/load and must not repeatedly invalidate the same revision.
    const changed = diffGalleryCatalog(previous?.catalog, catalog);
    const sourceChanged = previous?.source && previous.source !== value.source;
    const removed = new Set(changed?.removed ?? []);
    for (const id of removed) { setIconSelections.delete(id); planNotices.delete(id); }
    const requirementChanges = new Set(changed?.requirements ?? []);
    const selectedStillExists = selectedSetId != null && catalog.categories.some(category =>
      category.sets.some(set => set.id === selectedSetId));
    const selectedRemoved = selectedSetId != null && !selectedStillExists;
    for (const id of [...removed, ...requirementChanges]) {
      details.delete(id);
      if (requirementChanges.has(id)) invalidated.add(id);
      else invalidated.delete(id);
    }
    if (sourceChanged || selectedRemoved) {
      disposeNativeCards();
      selectedCards.clear(); selectionSource = null; selectionBudget = ''; cardPage = 1;
      if (sourceChanged) { details.clear(); invalidated.clear(); setIconSelections.clear(); planCache.clear(); planNotices.clear(); comparisonViews.clear(); }
      if (sourceChanged) {
        jointTargets.clear(); node('gallery-joint-budget').value = ''; targetsIdentity = null; ++targetsEpoch; restoringTargets = false;
        node('gallery-joint-budget').disabled = false; targetStatus('');
      }
      selection++; selectedSetId = null;
      node('gallery-set-detail').replaceChildren(); categoryId = null; showBrowseLevel();
    }
    if (!catalog.categories.some(row => row.id === categoryId)) categoryId = null;
    const targetCatalogChanged = [...changed.requirements, ...changed.rewards, ...changed.removed, ...changed.renamed]
      .some(id => jointTargets.has(id));
    if (changed.tagsChanged || targetCatalogChanged || sourceChanged) invalidateJoint('目标规则已更新，请重新生成方案。');
    if (changed.tagsChanged || changed.requirements.length || changed.rewards.length || changed.removed.length
        || changed.renamed.length || sourceChanged) overviewCache.clear();
    restoreTargets(); reconcileTargets(); renderJoint();
    node('gallery-source').textContent = value.source === 'futgg' ? 'FUT.GG' : 'Fodder · EA 卡池';
    const sets = catalog.categories.reduce((sum, row) => sum + row.sets.length, 0);
    const notice = value.reason === 'FC27_GALLERY_CATALOG_REFRESH_FAILED' ? '更新未成功，保留旧目录；' : value.stale ? '缓存待更新；' : '';
    node('gallery-status').textContent = `${catalog.categories.length} 类 · ${sets} 个集合 · ${notice}核验 ${date(value.fetchedAt)}`;
    const sourceErrors = value.sourceErrors ?? {};
    const futggError = sourceErrors.futgg;
    const sourceErrorNote = node('gallery-source-error');
    if (sourceErrorNote) sourceErrorNote.textContent = value.source === 'fodder' && futggError
      ? `FUT.GG 未连接（${futggError}），当前使用 Fodder 回退目录；点击“更新集合目录”可在退避结束后重试。` : '';
    const note = node('gallery-progress-note');
    if (!sync || !sync.state().syncedAt) note.textContent = typeof loadSet === 'function'
      ? sync ? '收集状态尚未同步' : '选择集合后读取该集合卡池和账号收集状态；未读取的集合不会触发 EA 查询。'
      : '账号收集进度尚未接入。';
    const buttons = node('gallery-categories'); buttons.replaceChildren();
    for (const row of orderGalleryCategories(catalog.categories)) {
      const button = add(buttons, 'button');
      const top = add(button, 'span', '', 'gallery-category-top');
      add(top, 'span', '', 'gallery-category-icons');
      add(top, 'span', `${row.sets.length} 个集合`, 'gallery-category-count');
      renderRewardSummary(top, row.sets, 'gallery-category-rewards');
      add(button, 'strong', row.name, 'gallery-category-name');
      const score = add(button, 'span', '', 'gallery-category-score');
      add(score, 'span'); add(score, 'progress');
      button.type = 'button'; button.dataset.categoryId = row.id;
      button.addEventListener('click', () => { categoryId = row.id; renderSets(); });
    }
    refreshCategoryEmblems(); renderSets(); updateCategoryScores({ enqueue: true });
    updateSyncButton(); void refreshShared();
    // Account collection and public pool mapping run without blocking navigation.
    if (active && !roadmapBusy && sync && value.source === 'futgg') {
      const state = sync.state();
      const key = `${scope() ?? 'unknown'}:${catalog.revision ?? value.fetchedAt ?? 'catalog'}:${state.needsRefresh ? Math.floor(Date.now()/GALLERY_TTL_MS) : 'baseline'}`;
      if ((!state.synced || state.needsRefresh) && autoSyncKey !== key) {
        autoSyncKey = key;
        queueMicrotask(() => { if (active && result === value && !syncing) void synchronize(null, { background: true }); });
      }
    }
    // A catalog refresh can finish while a user is reading a set. Invalidate
    // only the selected set when its actual requirements changed. The force
    // flag reaches the pool provider so an old card pool cannot be paired with
    // the new rules; unrelated changes keep their existing detail/read intact.
    if (!sourceChanged && !selectedRemoved && selectedSetId != null && requirementChanges.has(selectedSetId)) {
      const selected = catalog.categories.flatMap(category => category.sets).find(set => set.id === selectedSetId);
      if (selected) {
        details.delete(selected.id);
        void loadSetDetails(selected, { force: true });
      }
    } else if (!foregroundSync && !activePlans && !jointMode && selectedSetId != null && details.has(selectedSetId)) {
      const selected = catalog.categories.flatMap(category => category.sets).find(set => set.id === selectedSetId);
      if (selected) renderSetDetail(details.get(selectedSetId), selected);
    }
  };

  const load = force => {
    checkScope();
    if (!provider || pending) return pending;
    node('gallery-refresh').disabled = true;
    pending = (async () => {
      const cached = await provider.peek(); if (cached) render(cached);
      node('gallery-status').textContent = cached ? `${node('gallery-status').textContent} · 检查更新中…` : '正在读取公开集合目录…';
      render(force ? await provider.refresh() : await provider.load());
    })().catch(() => { node('gallery-status').textContent = '公开目录读取失败；已有目录会保留，请稍后更新。'; })
      .finally(() => { pending = null; node('gallery-refresh').disabled = !provider; });
    return pending;
  };
  const check = () => {
    checkScope();
    if (active && visible()) {
      if (roadmapBusy || activePlans) { catalogRefreshDeferred = true; return; }
      catalogRefreshDeferred = false; void load(false);
    }
  };
  const setActive = value => {
    const wasActive = active;
    active = value && !disposed;
    levelPanel?.setActive(active);
    if (!active) { roadmap?.close(); planningEpoch++; scoreQueue.cancel(); selection++; selectedSetId = null; categoryId = null; overviewCache.clear();
      disposeNativeCards(); node('gallery-set-detail').replaceChildren(); node('gallery-set-list').replaceChildren(); showBrowseLevel(); }
    if (timer !== null) timers?.clearInterval(timer);
    if (scopeTimer !== null) timers?.clearInterval(scopeTimer);
    timer = null;
    scopeTimer = null;
    if (active && provider) {
      void refreshPurchases();
      void refreshAccounting();
      void refreshRelist();
      if (!wasActive) { jointMode = false; node('gallery-browse').hidden = false; node('gallery-joint').hidden = true;
        node('gallery-mode-browse').setAttribute('aria-pressed', 'true'); node('gallery-mode-joint').setAttribute('aria-pressed', 'false');
        selectedSetId = null; categoryId = null; overviewCache.clear(); showBrowseLevel(); }
      check(); timer = timers?.setInterval(check, GALLERY_TTL_MS) ?? null;
      if (loadSet || relist) scopeTimer = timers?.setInterval(() => { checkScope(); void refreshRelist(); }, 1000) ?? null;
    }
  };
  node('gallery-refresh').disabled = !provider;
  node('gallery-back').addEventListener('click', event => {
    if (!event.isTrusted) return;
    if (selectedSetId !== null) { selection++; selectedSetId = null; cardPage = 1; disposeNativeCards(); node('gallery-set-detail').replaceChildren(); renderSets(); updateCategoryScores({ enqueue: true }); }
    else if (categoryId !== null) { categoryId = null; node('gallery-set-list').replaceChildren(); showBrowseLevel(); updateCategoryScores({ enqueue: true }); }
  });
  node('gallery-search').addEventListener('input', renderSets);
  node('gallery-sort').addEventListener('change', renderSets);
  node('gallery-followed').addEventListener('change', renderSets);
  node('gallery-refresh').addEventListener('click', () => { if (provider && active) void load(true); });
  document.addEventListener('visibilitychange', check);
  document.defaultView?.addEventListener('resize', updateFooterGeometry);
  if (!provider) {
    const message = '此检查入口未接入公开目录，请使用 FC Automation Tool 正式脚本。';
    node('gallery-status').textContent = message;
    node('gallery-progress-note').textContent = message;
  }
  roadmap = mountGalleryRoadmap({ document, parent: shadow, button: node('gallery-roadmap-open'),
    onDiagnostic: diag,
    onBusyChange: busy => {
      roadmapBusy = busy;
      if (!busy && !disposed && active) queueMicrotask(() => {
        if (roadmapBusy || disposed || !active) return;
        if (catalogRefreshDeferred) check();
        void refreshShared();
      });
    },
    read: (mode = 'full') => { checkScope();
      const context = { active: active && !disposed, scope: scope(), catalog: result?.catalog, catalogFetchedAt: result?.fetchedAt };
      if (mode === 'context') return context;
      return { ...context,
      version: host.dataset.version ?? null, galleryLevel: levelPanel?.snapshot(),
      targets: (result?.catalog?.categories ?? []).flatMap(category => category.sets).map(set => {
        const detail = details.get(set.id);
        return { set, catalog: result.catalog, status: detail?.status ?? 'unloaded', progress: detail?.progress,
          progressKey: roadmapProgressKey(detail?.progress),
          stale: detail?.stale || result?.stale, poolStale: detail?.poolStale, fetchedAt: detail?.fetchedAt,
          pool: detail?.pool ? { revision: detail.pool.revision } : null,
          prices: mode === 'full' && detail ? planningPrices(detail) : {}, priceSnapshot: detail?.priceSnapshot, platform: detail?.platform };
      }) }; },
    prepare: async onProgress => {
      if (!result?.catalog) await load(false);
      const identity = scope(), source = result?.source;
      if (!sync || !source) return;
      const outcome = await sync.sync({ source, setId: null, force: false, onProgress: value => {
        if (identity === scope() && active) { if (value.details?.length) applySyncDetails(value.details); onProgress(value); }
      } });
      if (identity !== scope() || !active) return;
      applySyncDetails(outcome.details ?? await sync.peekDetails(source));
    }, stopPrepare: () => sync?.stop(), loadPrices: loadPlanningPrices, referenceService: galleryReference,
    readTimeout: async () => (await planningSettings?.read())?.timeoutMs ?? DEFAULT_GALLERY_PLANNING_TIMEOUT_MS,
    openSet: (setId, grade,scoreTarget) => {
      if (checkScope() === false) return;
      const set = currentGallerySet(setId); if (!set) return;
      roadmapTarget = { setId, grade,scoreTarget }; setJointMode(false); void loadSetDetails(set);
    } });
  levelPanel = mountGalleryLevel({ document, parent: node('gallery-level-panel'), service: galleryLevel, visible, timers });
  return Object.freeze({ setActive, dispose: () => { disposed = true; selection++; setIconSelections.clear(); scoreQueue.dispose(); clearTimeout(scoreRenderTimer); sync?.stop(); unsubscribeSync?.(); bulkList?.dispose?.();
    roadmap?.dispose();
    levelPanel?.dispose();
    fodderBuy?.dispose(); purchase?.stop?.(); node('gallery-purchase-dialog').close();
    node('gallery-sync-dialog').close(); setActive(false); document.removeEventListener('visibilitychange', check);
    document.defaultView?.removeEventListener('resize', updateFooterGeometry); } });
}
