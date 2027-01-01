// ==UserScript==
// @name         FC Automation Tool
// @namespace    https://github.com/ShatteredLancer/FCAutomationTool
// @version      __DLR_VERSION__
// @description  FC27 traditional SBC preparation, confirmed single submission and recovery.
// @homepageURL  https://github.com/ShatteredLancer/FCAutomationTool
// @supportURL   https://github.com/ShatteredLancer/FCAutomationTool/issues
// @updateURL    https://github.com/ShatteredLancer/FCAutomationTool/releases/latest/download/FCAutomationTool.meta.js
// @downloadURL  https://github.com/ShatteredLancer/FCAutomationTool/releases/latest/download/FCAutomationTool.user.js
// @license      MIT
// @match        https://www.ea.com/ea-sports-fc/ultimate-team/web-app/*
// @match        https://www.ea.com/*/ea-sports-fc/ultimate-team/web-app/*
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_listValues
// @grant        GM_xmlhttpRequest
// @connect      www.futbin.org
// @connect      www.fut.gg
// @connect      rest.futnext.com
// @connect      fodder.gg
// @connect      127.0.0.1
// @run-at       document-end
// ==/UserScript==

import { createFc27MarketTraffic } from '../adapters/browser/fc27-market-traffic.js';
import { registerFc27MarketTraffic } from '../adapters/ea/fc27-market-traffic.js';
import { createFc27AcceptanceSession } from '../adapters/browser/fc27-acceptance-session.js';
import { mountFc27AcceptancePanel } from '../adapters/browser/fc27-acceptance-panel.js';
import { readFc27ChallengeTargets } from '../adapters/ea/fc27-fsu-read.js';
import { openRoutineCatalog } from '../adapters/ea/fc27-routine-read.js';
import { previewDailyMaterials, readRoutinePacks, nextDailyMaterials } from '../adapters/ea/fc27-routine-preview.js';
import { createRoutineStore } from './routine.js';
import { contextKey } from './prelaunch-contract.js';
import { mountFc27PuzzleNativeButton } from '../adapters/browser/fc27-puzzle-native-button.js';
import { readFc27PuzzlePage } from '../adapters/ea/fc27-puzzle-page.js';
import { readFc27PurchasePageSlots } from '../adapters/ea/fc27-puzzle-page.js';
import { mountFc27PuzzleBuyButton } from '../adapters/browser/fc27-puzzle-buy-button.js';
import { readFc27MarketPlayerName } from '../adapters/ea/fc27-market-read.js';
import { mountFc27WorkbenchNavigation } from '../adapters/browser/fc27-workbench-navigation.js';
import { createFc27GalleryCatalogProvider, createFc27GalleryTransport } from '../adapters/browser/fc27-gallery-catalog.js';
import { createFc27GalleryProgressReader } from '../adapters/ea/fc27-gallery-progress.js';
import { createFc27GalleryLevelReader } from '../adapters/ea/fc27-gallery-level.js';
import { createFc27FodderReference } from '../adapters/browser/fc27-fodder-reference.js';
import { compactGalleryCollectionCaches } from '../adapters/browser/fc27-gallery-cache-migration.js';
import { compactGalleryPublicCaches } from '../adapters/browser/fc27-gallery-public-cache-migration.js';
import { compactFc27Storage } from '../adapters/browser/fc27-storage-maintenance.js';
import { createFc27GallerySync } from '../adapters/browser/fc27-gallery-sync.js';
import { createFc27GalleryPurchase } from '../adapters/browser/fc27-gallery-purchase.js';
import { createFc27GalleryAccounting } from '../adapters/browser/fc27-gallery-accounting.js';
import { createFc27GalleryListing } from '../adapters/browser/fc27-gallery-listing.js';
import { withFodderGalleryPools } from '../adapters/browser/fc27-fodder-gallery.js';
import { createFc27GalleryRelist } from '../adapters/browser/fc27-gallery-relist.js';
import { startGalleryTradingPoll } from '../adapters/browser/fc27-gallery-trading-poll.js';
import { createFc27TradingDesk } from '../adapters/browser/fc27-trading-desk.js';
import { createTradingTaskStore } from '../adapters/browser/fc27-trading-task-store.js';
import { createMarketCoordinator } from '../adapters/browser/fc27-market-coordinator.js';
import { createFc27MarketTaskExecution } from '../adapters/browser/fc27-market-task-execution.js';
import { marketTaskEvidence } from '../trading/market-coordination.js';
import { readTradingTaskInventory, readTradingTaskCatalog } from '../adapters/ea/fc27-trading-task-catalog.js';
import { createFc27MarketPlayerPicker } from '../adapters/ea/fc27-market-player-picker.js';
import { createMarketTaskCatalog } from '../trading/market-task-catalog.js';
import { createFc27TradingExecution } from '../adapters/browser/fc27-trading-execution.js';
import { createFc27TradingIntel } from '../adapters/browser/fc27-trading-intel.js';
import { readFc27TradingCandidates } from '../adapters/ea/fc27-trading-candidates.js';
import { createFc27GalleryNativeRenderer } from '../adapters/ea/fc27-gallery-card.js';
import { readFc27Context } from '../adapters/ea/fc27-local-read.js';
import { mergeGalleryAccountProgress } from '../gallery/progress.js';
import { readCachedGalleryPrice } from '../gallery/prices.js';
import { planGalleryGrade } from '../gallery/planner.js';
import { loadGalleryPriceSnapshot } from '../gallery/planning-prices.js';
import { createGalleryTargetStore } from '../gallery/targets.js';
import { createGalleryPlanStore } from '../gallery/plans.js';
import { createGalleryScoreCache } from '../gallery/score-cache.js';
import { createGalleryTradePreferences } from '../gallery/trade-preferences.js';
import { createGalleryPlanningSettings } from '../gallery/planning-settings.js';
import { createGalleryMarketComparison } from '../gallery/market-comparison.js';
import { createFc27MarketReadTransport } from '../adapters/ea/fc27-market-read.js';
import { createFcatDiagnosticLog } from '../diagnostics/fcat-diagnostic-log.js';
import { downloadFc27Diagnostics } from '../adapters/browser/fc27-diagnostic-download.js';
import { createFc27PublicPrices } from '../adapters/browser/fc27-public-prices.js';
import { mountFc27StreamlinedPanel } from '../adapters/browser/fc27-streamlined-panel.js';
import { createFc27StreamlinedSession } from '../adapters/browser/fc27-streamlined-session.js';
import { createFc27GalleryListingInventory } from '../adapters/ea/fc27-gallery-listing-inventory.js';
import { refreshFc27StreamlinedSquad } from '../adapters/ea/fc27-streamlined-squad-refresh.js';
import { createFc27StreamlinedCatalog } from '../adapters/browser/fc27-streamlined-catalog.js';
import { createFc27StreamlinedMarket } from '../adapters/ea/fc27-streamlined-market.js';
import { createFc27StreamlinedExecution } from '../adapters/browser/fc27-streamlined-execution.js';
import { recoverFc27Streamlined } from '../adapters/browser/fc27-streamlined-recovery.js';
import { maintainFc27PuzzlePurchases } from '../adapters/browser/fc27-puzzle-buy-lifecycle.js';
import { locateFc27StreamlinedPage, projectFc27StreamlinedChallenge, readFc27StreamlinedInputs, reloadFc27StreamlinedInventory } from '../adapters/ea/fc27-streamlined-read.js';
import { createFc27StreamlinedProgressReader } from '../adapters/ea/fc27-streamlined-progress.js';
import { readFc27StreamlinedTransferClubConflicts, refreshFc27StreamlinedTransfer } from '../adapters/ea/fc27-streamlined-transfer-read.js';

// A new Tampermonkey identity: no legacy or Acceptance storage migration.
const dependencies = { root: unsafeWindow, gmGetValue: GM_getValue, gmSetValue: GM_setValue,
  gmListValues: typeof GM_listValues === 'function' ? GM_listValues : null,
  gmRequest: GM_xmlhttpRequest,
  lockManager: unsafeWindow.navigator.locks, liveEnabled: __FCAT_LIVE_ENABLED__ };
const diagnosticLog = createFcatDiagnosticLog({ gmGetValue: GM_getValue, gmSetValue: GM_setValue, version: __FCAT_VERSION__ });
const bootFailures = [];
const safeBoot = (label, action, fallback = null) => {
  try { return action(); } catch (error) {
    const reason = /^[A-Z0-9_]+$/.test(error?.message ?? '') ? error.message : 'FC27_BOOT_OPTIONAL_FAILED';
    bootFailures.push({ label, reason });
    bootFailures.splice(0, Math.max(0, bootFailures.length - 20));
    try { unsafeWindow.__FCAT_BOOT_FAILURES__ = bootFailures.map(row => ({ ...row })); } catch { /* Diagnostics only. */ }
    try { Promise.resolve(diagnosticLog.record({ area: 'runtime', event: 'boot-failure', phase: label, reason })).catch(() => {}); } catch { /* Optional. */ }
    return fallback;
  }
};
// Gallery presentation may reuse EA's already loaded static image routes. It
// uses the browser cache for league/club/nation emblems. Player cards are
// rendered by the separate EA native view adapter below.
const galleryAssets = Object.freeze({
  reward: type => {
    try {
      // Reuse loaded EA token definitions and the same rendered icon route
      // as Enhancer; rendering the catalogue does not request definitions.
      const token = unsafeWindow.services?.EventToken?.repository?._definitions?.find(row =>
        String(row.currencyName).toLowerCase() === String(type).toLowerCase());
      return token ? unsafeWindow.AssetLocationUtils?.getEventTokenIconUri(
        token.assetId, unsafeWindow.EventTokenIconVariant?.RENDERED) || '' : '';
    } catch { return ''; }
  },
  filter: (kind, id) => {
    try { const value = Number(id), util = unsafeWindow.AssetLocationUtils;
      const type = util?.FILTER?.[String(kind).toUpperCase()];
      return Number.isSafeInteger(value) && value > 0 && type ? galleryAssetUrl(util.getFilterImage(type, value)) : '';
    } catch { return ''; }
  },
  club: id => galleryAssets.filter('CLUB', id),
  league: id => galleryAssets.filter('LEAGUE', id),
  rarity: id => {
    try {
      const rarity = galleryRarityDefinition(Number(id));
      if (!rarity) return '';
      const u = unsafeWindow.AssetLocationUtils;
      if (typeof u?.getShellUri !== 'function') return '';
      // Enhancer Qce/getItemShell: player shell, large size, rarity tier/guid.
      const size = unsafeWindow.ItemViewSize?.LARGE;
      const tier = rarity.levels ? unsafeWindow.ItemRatingTier?.GOLD : unsafeWindow.ItemRatingTier?.NONE;
      if (size == null || tier == null) return '';
      const guid = typeof rarity.getGuid === 'function' ? rarity.getGuid() : rarity.guid;
      return galleryAssetUrl(u.getShellUri(size, 1, Number(id), tier, guid));
    } catch { return ''; }
  },
  tier: name => {
    try {
      // Enhancer a3t: a standard rare shell with the requested rating tier.
      const rarity = galleryRarityDefinition(1);
      const tier = unsafeWindow.ItemRatingTier?.[name];
      return rarity && tier != null
        ? galleryAssetUrl(unsafeWindow.AssetLocationUtils?.getShellUri(unsafeWindow.ItemViewSize?.LARGE, 1, 1, tier, rarity.getGuid?.() ?? rarity.guid)) : '';
    } catch { return ''; }
  },
  nation: id => galleryAssets.filter('NATION', id),
  loadMissingRarities: () => {
    if (galleryRarityRequest) return galleryRarityRequest;
    if (!galleryNeedsRarityDefinitions || Date.now() < galleryRarityRetryAt) return null;
    const uri = galleryAssetUrl(unsafeWindow.AssetLocationUtils?.getRarityFileUri?.());
    if (typeof unsafeWindow.fetch !== 'function' || !uri.startsWith('https://www.ea.com/') || !uri.endsWith('/futcompitemraritytunables.json')) return null;
    // Only fetch the public presentation metadata when EA's in-memory definitions
    // are missing. Never construct a promotional shell with a guessed GUID.
    galleryRarityRequest = (async () => {
      const response = await unsafeWindow.fetch(uri, { credentials: 'omit', redirect: 'error' });
      if (!response.ok) return false;
      const { rarities } = await response.json();
      const oldSize = galleryPublicRarities.size;
      for (const row of rarities) if (Number.isSafeInteger(row?.id) && typeof row.guid === 'string' && row.guid) {
        galleryPublicRarities.set(row.id, { guid: row.guid, levels: row.levels });
      }
      galleryNeedsRarityDefinitions = false;
      return galleryPublicRarities.size > oldSize;
    })().catch(() => false).finally(() => { galleryRarityRequest = null; galleryRarityRetryAt = Date.now() + 300000; });
    return galleryRarityRequest;
  },
  category: (slug, name = '', sets = [], leagueSets = [], itemsFor = () => []) => {
    if ((slug === 'rarities' || slug === 'leagues') && sets.length) {
      return [...new Set(sets.flatMap(set => galleryAssets.set(set.name, { slug }, set, itemsFor(set))))];
    }
    // Some league home tiles explicitly represent both men's and women's competitions.
    const groups = { england: [13, 2216], 'premier-league': [13, 2216], spain: [53, 2222], laliga: [53, 2222],
      germany: [19, 2215], bundesliga: [19, 2215], france: [16, 2218], 'ligue-1': [16, 2218],
      italy: [31], 'serie-a': [31], leagues: [13, 53, 19, 2215, 16, 31] };
    if (Object.hasOwn(groups, slug)) return groups[slug].map(galleryAssets.league).filter(Boolean);
    if (slug === 'rarities') return [];
    const icons = (name || slug).split('/').flatMap(part => {
      const key = galleryAssetName(part);
      const linked = leagueSets.find(set => galleryAssetName(set.name) === key || galleryAssetName(set.slug) === key);
      return galleryAssets.set(part, { slug: 'leagues' }, linked ?? { slug }, linked ? itemsFor(linked) : []);
    });
    if (icons.length) return [...new Set(icons)];
    const observed = new Set();
    for (const set of sets) for (const item of itemsFor(set)) if (item.leagueEaId > 0) observed.add(item.leagueEaId);
    return [...observed].map(galleryAssets.league).filter(Boolean);
  },
  set: (name, category = {}, set = {}, pool = []) => {
    try {
      // Enhancer exe/gPt uses the set's filter kind, not an arbitrary club
      // from its players. Public catalogue aliases bridge FUT.GG's missing IDs.
      const kind = category.slug === 'leagues' ? 'LEAGUE' : category.slug === 'rarities' ? 'RARITY' : 'CLUB';
      const idsFor = values => [...new Set((values ?? []).filter(id => id != null && id !== '').map(Number))]
        .filter(id => Number.isSafeInteger(id) && (kind === 'RARITY' ? id >= 0 : id > 0));
      const explicit = idsFor(set.conditions?.[kind === 'LEAGUE' ? 'leagues' : kind === 'RARITY' ? 'rareflags' : 'clubs']);
      if (kind === 'RARITY' && (set.slug === 'holographics' || set.conditions?.holo === true)) {
        return [galleryAssets.rarity(12)].filter(Boolean); // Enhancer foil: Qce(12).
      }
      if (kind === 'RARITY' && set.slug === 'starter-set') return ['BRONZE', 'SILVER', 'GOLD'].map(galleryAssets.tier).filter(Boolean);
      if (explicit.length) return explicit.map(id => kind === 'RARITY' ? galleryAssets.rarity(id) : galleryAssets.filter(kind, id)).filter(Boolean);
      if (kind !== 'CLUB') {
        const leagueIds = { 'premier-league': [13], 'barclays-wsl': [2216], 'ligue-1-mcdonalds': [16], 'ligue-1-mcdonald-s': [16],
          'arkema-pl': [2218], 'laliga-ea-sports': [53], 'liga-f-moeve': [2222],
          'serie-a-enilive': [31], bundesliga: [19], 'frauen-bundesliga': [2215],
          'roshn-saudi-pro-league': [350], 'roshn-saudi-league': [350], mls: [39], nwsl: [2221], 'national-women-s-soccer-league': [2221],
          'liga-portugal': [308], 'trendyol-super-lig': [68], 'liga-bbva-mx': [341] };
        const rarityIds = { totw: [3, 19], heroes: [72], icons: [12, 160],
          potm: [86, 42, 177, 114, 79, 43], 'ultimate-scream': [151, 168], 'hall-of-fut': [10, 9],
          'squad-foundations': [87], 'season-1': [150, 22, 71], barclaysmen: [17, 18, 21] };
        const aliases = kind === 'LEAGUE' ? leagueIds : rarityIds;
        const keys = [galleryAssetName(set.slug), galleryAssetName(name)].filter(Boolean);
        const known = keys.find(key => Object.hasOwn(aliases, key));
        if (known) return aliases[known].map(kind === 'LEAGUE' ? galleryAssets.league : galleryAssets.rarity).filter(Boolean);
        if (kind === 'RARITY') {
          const observed = idsFor(pool.map(item => item.rarityEaId));
          if (observed.length) return observed.map(galleryAssets.rarity).filter(Boolean);
          const rows = unsafeWindow.repositories?.Rarity?.values?.() ?? [];
          const names = Array.from(rows).filter(row => keys.includes(galleryAssetName(
            unsafeWindow.services?.Localization?.localize?.(`item.raretype${row.id}`))));
          return names.map(row => galleryAssets.rarity(row.id)).filter(Boolean);
        }
        for (const read of [() => unsafeWindow.repositories?.TeamConfig?.getLeagues?.(),
          () => unsafeWindow.factories?.DataProvider?.getLeagueDP?.(), () => unsafeWindow.repositories?.League?.getAll?.()]) {
          const rows = read();
          if (!rows) continue;
          const loaded = Array.from(rows.values?.() ?? Object.values(rows)).filter(row =>
            [row?.name, row?.label, row?.sortName].some(value => value && keys.includes(galleryAssetName(value))));
          const ids = idsFor(loaded.map(row => row.id ?? row.leagueId ?? row.eaId));
          if (ids.length) return ids.map(galleryAssets.league).filter(Boolean);
        }
        const first = pool[0]?.leagueEaId;
        return first > 0 && pool.every(item => item.leagueEaId === first) ? [galleryAssets.league(first)].filter(Boolean) : [];
      }
      const raw = unsafeWindow.repositories?.TeamConfig?.getTeams?.() ?? [];
      const teams = Array.isArray(raw) ? raw
        : raw && typeof raw[Symbol.iterator] === 'function' ? [...raw]
          : Object.values(raw);
      const normalize = value => String(value ?? '').toLocaleLowerCase()
        .replace(/[.'’_-]+/g, ' ').replace(/\s+(women|wfc|fc)$/i, '').replace(/\s+/g, ' ').trim();
      const needle = normalize(name);
      const rows = teams.map(team => ({ team, value: normalize(team?.name ?? team?.sortName ?? team?.label) }))
        .filter(row => row.value && row.value === needle);
      const ids = rows.map(({ team }) => Number(team?.id ?? team?.teamId ?? team?.eaId))
        .filter(value => Number.isSafeInteger(value) && value > 0).slice(0, 3);
      const badgeIds = idsFor((set.grades ?? []).flatMap(grade => grade.rewards ?? [])
        .filter(reward => reward.type === 'item' && reward.itemCategory === 1).map(reward => reward.teamEaId));
      return (ids.length ? [...new Set(ids)] : badgeIds.length ? badgeIds : idsFor(pool.slice(0, 3).map(item => item.clubEaId)))
        .map(id => galleryAssets.club(id)).filter(Boolean);
    } catch { return []; }
  },
});
const galleryPublicRarities = new Map();
let galleryNeedsRarityDefinitions = false, galleryRarityRetryAt = 0, galleryRarityRequest = null;
function galleryRarityDefinition(id) {
  const definition = unsafeWindow.repositories?.Rarity?.get?.(id) ?? galleryPublicRarities.get(id);
  if (!definition) galleryNeedsRarityDefinitions = true;
  return definition;
}
function galleryAssetUrl(path) {
  if (typeof path !== 'string') return '';
  if (path.startsWith('https://')) return path;
  // Before login EA can return its season content key without the CDN base.
  return /^[a-f\d-]+\/20\d\d\/fut\//i.test(path) ? `https://www.ea.com/ea-sports-fc/ultimate-team/web-app/content/${path}` : '';
}
function galleryAssetName(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/\s*\([a-z]{2,4} \d+\)\s*$/, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '');
}
// Presentation only: use a price already loaded by FSU. Gallery never
// triggers one price request per card and missing cache entries stay unknown.
const galleryPrices = id => readCachedGalleryPrice(unsafeWindow, id);
const galleryTransport = createFc27GalleryTransport(GM_xmlhttpRequest, { diagnosticLog });
const publicPrices = createFc27PublicPrices({ root: unsafeWindow, get: GM_getValue, set: GM_setValue, gmRequest: GM_xmlhttpRequest,
  transport: galleryTransport, diagnosticLog });
const tradingDesk=createFc27TradingDesk({prices:publicPrices,get:GM_getValue,set:GM_setValue,locks:unsafeWindow.navigator.locks,diagnosticLog,
  execution:createFc27TradingExecution({root:unsafeWindow,prices:publicPrices,get:GM_getValue,set:GM_setValue,liveEnabled:dependencies.liveEnabled,diagnosticLog}),
  intel:createFc27TradingIntel({gmRequest:GM_xmlhttpRequest,get:GM_getValue,set:GM_setValue}),
  readCandidates:()=>readFc27TradingCandidates(unsafeWindow)});
const marketCoordinator=createMarketCoordinator({context:()=>publicPrices.context(),get:GM_getValue,set:GM_setValue,locks:unsafeWindow.navigator.locks});
const marketPlayerPicker=createFc27MarketPlayerPicker({root:unsafeWindow,context:()=>publicPrices.context()});
const marketTaskCatalog=createMarketTaskCatalog({context:()=>publicPrices.context(),
  readRows:async options=>[...await readTradingTaskCatalog(unsafeWindow,options),...publicPrices.knownTaskPlayers(),...marketPlayerPicker.known()]});
const tradingTasks={service:createTradingTaskStore({context:()=>publicPrices.context(),get:GM_getValue,set:GM_setValue,locks:unsafeWindow.navigator.locks,
    readEvidence:async taskId=>marketTaskEvidence((await marketCoordinator.inspect()).ledger,taskId)}),
  readCoordination:()=>marketCoordinator.inspect(),
  readCatalog:async ids=>ids?marketTaskCatalog.lookup(ids):(await marketTaskCatalog.read()).rows,
  readInventory:()=>readTradingTaskInventory(unsafeWindow),playerPicker:marketPlayerPicker};
const marketTraffic=createFc27MarketTraffic({context:()=>publicPrices.context(),get:GM_getValue,set:GM_setValue,locks:unsafeWindow.navigator.locks,
  readSettings:async()=>(await tradingTasks.service.read()).store.settings});
registerFc27MarketTraffic(unsafeWindow,marketTraffic);
tradingTasks.readCoordination=async()=>({...await marketCoordinator.inspect(),traffic:await marketTraffic.inspect()});
tradingTasks.runtime=createFc27MarketTaskExecution({root:unsafeWindow,get:GM_getValue,set:GM_setValue,gmRequest:GM_xmlhttpRequest,
  transport:galleryTransport,taskStore:tradingTasks.service,coordinator:marketCoordinator,readCatalog:tradingTasks.readCatalog,catalog:marketTaskCatalog,
  liveEnabled:dependencies.liveEnabled,diagnosticLog});
unsafeWindow.addEventListener?.('beforeunload',()=>tradingTasks.runtime.dispose(),{once:true});
unsafeWindow.addEventListener?.('pagehide',()=>tradingTasks.runtime.dispose(),{once:true});
let storageMaintenancePending = true;
void compactFc27Storage({ list: typeof GM_listValues === 'function' ? GM_listValues : null,
  get: GM_getValue, set: GM_setValue, locks: unsafeWindow.navigator.locks,
  onProgress: report => { unsafeWindow.__FCAT_STORAGE_MAINTENANCE__ = report; },
}).then(report => {
  storageMaintenancePending = false;
  try { console.info('[FCAT_STORAGE_MAINTENANCE]', JSON.stringify(report)); } catch { /* Counts only. */ }
}).catch(() => { storageMaintenancePending = false; });
const galleryCacheMigration = compactGalleryCollectionCaches({
  list: typeof GM_listValues === 'function' ? GM_listValues : null, get: GM_getValue, set: GM_setValue,
  locks: unsafeWindow.navigator.locks,
  onProgress: report => { unsafeWindow.__FCAT_CACHE_MIGRATION__ = report; },
}).then(report => {
  try { console.info('[FCAT_CACHE_MIGRATION]', JSON.stringify(report)); } catch { /* Diagnostics only. */ }
  return report;
});
const galleryPublicCacheMigration = compactGalleryPublicCaches({
  list: typeof GM_listValues === 'function' ? GM_listValues : null, get: GM_getValue, set: GM_setValue,
  locks: unsafeWindow.navigator.locks,
}).then(report => {
  unsafeWindow.__FCAT_PUBLIC_CACHE_MIGRATION__ = report;
  try { console.info('[FCAT_PUBLIC_CACHE_MIGRATION]', JSON.stringify(report)); } catch { /* Diagnostics only. */ }
  return report;
});
const publicGalleryCatalog = createFc27GalleryCatalogProvider({ http: galleryTransport,
  gmGetValue: GM_getValue, gmSetValue: GM_setValue, diagnosticLog, cacheMigration: galleryPublicCacheMigration });
const galleryProgress = createFc27GalleryProgressReader(unsafeWindow, { gmGetValue: GM_getValue, gmSetValue: GM_setValue,
  diagnosticLog, cacheMigration: galleryCacheMigration });
const galleryCatalog = withFodderGalleryPools(publicGalleryCatalog, galleryProgress);
const gallerySync = createFc27GallerySync({ provider: galleryCatalog, reader: galleryProgress, diagnosticLog,
  gmGetValue: GM_getValue, gmSetValue: GM_setValue, gmListValues: typeof GM_listValues === 'function' ? GM_listValues : null });
const galleryComparison = createGalleryMarketComparison({ scope: galleryProgress.scope,
  createTransport: options => createFc27MarketReadTransport(unsafeWindow, options), diagnosticLog });
const galleryLevel = createFc27GalleryLevelReader(unsafeWindow, { get: GM_getValue, set: GM_setValue });
const galleryReference = createFc27FodderReference({ gmRequest: GM_xmlhttpRequest, readContext: () => {
  const context = readFc27Context(unsafeWindow);
  return { scope: galleryProgress.scope(), platform: /^pc:/i.test(context.platform) ? 'pc'
    : /^(psn|xbox):/i.test(context.platform) ? 'console' : null };
} });
const galleryAccounting = createFc27GalleryAccounting({ root: unsafeWindow, get: GM_getValue, set: GM_setValue });
const galleryTradePreferences = createGalleryTradePreferences({ scope: () => publicPrices.scope(), get: GM_getValue, set: GM_setValue });
const galleryPlanningSettings = createGalleryPlanningSettings({ scope: galleryProgress.scope, get: GM_getValue, set: GM_setValue });
const galleryPurchase = createFc27GalleryPurchase({ root: unsafeWindow, gmGetValue: GM_getValue, gmSetValue: GM_setValue,
  gmRequest: GM_xmlhttpRequest, reader: galleryProgress, liveEnabled: dependencies.liveEnabled,
  readSettings: () => current().inspectPuzzlePolicy(), publicPrices, tradePreferences: galleryTradePreferences, diagnosticLog, accounting: galleryAccounting });
const galleryListing = createFc27GalleryListing({ root: unsafeWindow, gmGetValue: GM_getValue, gmSetValue: GM_setValue,
  purchase: galleryPurchase, liveEnabled: dependencies.liveEnabled,
  schedulingEnabled: dependencies.liveEnabled === true,
  loadPrices: (ids, options) => publicPrices.load(ids, { ...options, purpose: 'listing' }), diagnosticLog, accounting: galleryAccounting });
const galleryRelist = createFc27GalleryRelist({ root: unsafeWindow, get: GM_getValue, set: GM_setValue,
  purchase: galleryPurchase, liveEnabled: dependencies.liveEnabled, diagnosticLog,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)) });
// Poll only the durable relist record. An absent/disarmed record returns
// without EA requests; an armed record is executed only after its explicit
// user approval and due time. The page must remain open and authenticated.
const galleryTradingPoll = startGalleryTradingPoll({ timers: unsafeWindow, listing: galleryListing, relist: galleryRelist });
unsafeWindow.addEventListener?.('beforeunload', () => galleryTradingPoll.dispose(), { once: true });
// Schedule creation and execution still require a separate explicit save and
// enable click in the Bulk List dialog; loading the page never arms a job.
safeBoot('gallery-progress-install', () => {
  if (!galleryProgress.install()) {
    const factoryReady = unsafeWindow.setInterval(() => {
      try {
        if (galleryProgress.install()) unsafeWindow.clearInterval(factoryReady);
      } catch { unsafeWindow.clearInterval(factoryReady); }
    }, 1000);
  }
});
const galleryNativeRenderer = createFc27GalleryNativeRenderer(unsafeWindow, { document: unsafeWindow.document, diagnosticLog });
let session;
const current = () => session ??= createFc27AcceptanceSession({ ...dependencies, publicPrices, diagnosticLog });
// Reconcile an old Puzzle purchase marker in a bounded, read-only-first
// maintenance pass. It never buys, moves or saves a squad. A retired target is
// archived only after its history is durably written; unknown receipts remain
// historical and no longer block unrelated Gallery/Streamlined work.
let puzzleLifecycleBusy = false;
const puzzleLifecyclePoll = unsafeWindow.setInterval(async () => {
  if (puzzleLifecycleBusy) return;
  puzzleLifecycleBusy = true;
  try { await maintainFc27PuzzlePurchases(unsafeWindow, { get: GM_getValue, set: GM_setValue, diagnosticLog }); }
  catch { /* lifecycle diagnostics are fail-closed and never affect page UI */ }
  finally { puzzleLifecycleBusy = false; }
}, 15000);
unsafeWindow.addEventListener?.('beforeunload', () => unsafeWindow.clearInterval(puzzleLifecyclePoll), { once: true });
// FSU's buyConceptPlayer presents one foreground loader while the batch runs.
// FCAT keeps its own transaction and journal, but mirrors the same page-level
// progress callbacks when the reviewed FSU event bridge is available.
let fallbackPurchaseProgress = null;
const foregroundPurchaseProgress = {
  start: () => {
    try {
      const events = unsafeWindow.events;
      if (typeof events?.showLoader === 'function') { events.showLoader(); return; }
    } catch { /* Use the independent fallback below. */ }
    const document = unsafeWindow.document;
    if (!document?.body || document.getElementById('fcat-fc27-foreground-progress')) return;
    fallbackPurchaseProgress = document.createElement('div');
    fallbackPurchaseProgress.id = 'fcat-fc27-foreground-progress';
    fallbackPurchaseProgress.setAttribute('role', 'status');
    fallbackPurchaseProgress.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:100003;min-width:280px;max-width:calc(100vw - 32px);padding:16px 20px;border:1px solid #67736c;border-radius:8px;background:#202724;color:#edf1ef;box-shadow:0 14px 60px #000b;text-align:center;font:600 14px/1.45 Arial,sans-serif';
    fallbackPurchaseProgress.textContent = '正在准备购买…';
    document.body.append(fallbackPurchaseProgress);
  },
  update: progress => {
    try {
      const events = unsafeWindow.events;
      if (fallbackPurchaseProgress) {
        const label = progress.phase === 'search' ? '正在查价' : progress.phase === 'price-ready' ? '价格已确认' : progress.phase === 'buying' ? '正在买入' : progress.phase === 'moving' ? '正在移入 Club' : progress.phase === 'completed' ? '已完成' : '正在处理';
        fallbackPurchaseProgress.textContent = `${label} ${progress.index}/${progress.total}`;
      }
      if (typeof events?.changeLoadingText !== 'function' || !Number.isSafeInteger(progress?.index)) return;
      const info = ['readauction.progress', progress.index, progress.total];
      if (progress.phase === 'search') events.changeLoadingText('readauction.progress', info);
      else if (['price-ready', 'buying', 'bought', 'moving', 'completed'].includes(progress.phase)) {
        events.changeLoadingText('buyplayer.loadingclose', info);
      }
    } catch { /* UI only. */ }
  },
  end: () => {
    try { unsafeWindow.events?.hideLoader?.(); } catch { /* UI only. */ }
    fallbackPurchaseProgress?.remove?.(); fallbackPurchaseProgress = null;
  },
};
const dailyStore = createRoutineStore({ get: GM_getValue, set: GM_setValue, locks: unsafeWindow.navigator.locks,
  scope: () => contextKey(readFc27Context(unsafeWindow), 'daily') });
const acceptancePanel = safeBoot('acceptance-panel', () => mountFc27AcceptancePanel({ document: unsafeWindow.document,
  hostId: 'fcat-fc27-production', title: `FC Automation Tool ${__FCAT_VERSION__}`, version: __FCAT_VERSION__,
  liveEnabled: dependencies.liveEnabled,
  galleryCatalog,
  routine: {
    store: dailyStore,
    submit: dependencies.liveEnabled ? options => current().submitRoutine(options) : null,
    openReward: dependencies.liveEnabled ? options => current().openRoutineReward(options) : null,
    replan: options => nextDailyMaterials(unsafeWindow,options,{get:GM_getValue,prices:publicPrices}),
    inspectRecovery: () => current().inspectRecovery(),
    resolveRecovery: () => current().resolveRecovery(true),
    catalog: check => openRoutineCatalog(unsafeWindow, check),
    packs: check => readRoutinePacks(unsafeWindow, check),
    preview: options => previewDailyMaterials(unsafeWindow, options, { get: GM_getValue, prices: publicPrices,
      puzzleMarket: (input, limits) => current().estimateRoutineMarket(input, limits),
      market: createFc27StreamlinedMarket(unsafeWindow, { catalog: streamlinedCatalog, prices: publicPrices, diagnosticLog }) }),
  },
  galleryAccountScope: galleryProgress.scope,
  gallerySync,
  galleryAssets,
  galleryNativeRenderer,
  galleryDiagnosticLog: diagnosticLog,
  galleryFirstOwnerHistory: (definitionId, firstOwned) => galleryProgress.updateFirstOwner(definitionId, firstOwned),
  purchaseGallery: galleryPurchase,
  galleryListing,
  galleryRelist,
  gradePlanner: planGalleryGrade,
  galleryPrices,
  galleryMarketCompare: galleryComparison.compare,
  galleryPriceLoader: ids => publicPrices.load(ids, { purpose: 'display' }),
  publicPrices,
  tradingDesk,
  tradingTasks: { ...tradingTasks, statusStorage: safeBoot('market-status-storage', () => unsafeWindow.localStorage) },
  galleryPlanningPrices: (ids, options = {}) => publicPrices.load(ids, options),
  galleryTargetStore: createGalleryTargetStore({ get: GM_getValue, set: GM_setValue }),
  galleryPlanStore: createGalleryPlanStore({ get: GM_getValue, set: GM_setValue }),
  galleryScoreCache: createGalleryScoreCache({ get: GM_getValue, set: GM_setValue,
    list: typeof GM_listValues === 'function' ? GM_listValues : null }),
  galleryAccounting, galleryTradePreferences, galleryPlanningSettings, galleryLevel, galleryReference,
  exportDiagnostics: async () => {
    const payload = await diagnosticLog.exportPayload();
    const stamp = new Date(payload.exportedAt).toISOString().replace(/[:.]/g, '-');
    const filename = `FCAutomationTool-FC27-diagnostics-${stamp}.json`;
    downloadFc27Diagnostics(unsafeWindow, unsafeWindow.document, JSON.stringify(payload, null, 2), filename);
    return { count: payload.entries.length, filename };
  },
  gallerySetLoader: async ({ source, setId, force = false, onProgress = null, onPreview = null }) => {
    const pool = await galleryCatalog.loadPool({ source, setId, force, onProgress });
    if (pool.status !== 'observed' || !pool.pool) return pool;
    gallerySync.remember(pool.pool);
    if (!pool.stale) onPreview?.({ pool: pool.pool });
    const progress = await galleryProgress.load(pool.pool, { force: source === 'fodder' ? false : force, onProgress });
    if (progress.progress) onPreview?.(progress);
    // Share the account source policy and exact-version quote cache with plans.
    publicPrices.remember(pool.pool.items);
    let prices = Object.freeze({});
    let priceError = null;
    let priceSnapshot = null;
    let platform = null;
    try {
      const context = readFc27Context(unsafeWindow);
      platform = /^pc:/i.test(context.platform) ? 'pc' : 'console';
      const priceScope = publicPrices.scope();
      priceSnapshot = await loadGalleryPriceSnapshot(pool.pool.items, {
        autoDisplay: true,
        load: (ids, options) => publicPrices.load(ids, { ...options, purpose: 'display' }),
        current: () => publicPrices.scope() === priceScope,
      });
      prices = priceSnapshot.prices;
    } catch (error) {
      priceError = /^FC27_[A-Z_]+$/.test(error?.message) || /^HTTP \d{3}$/.test(error?.message)
        ? error.message : 'FC27_GALLERY_PRICE_UNAVAILABLE';
    }
    if (platform) priceError ??= Object.values(priceSnapshot?.references ?? {}).find(ref => ref.quotes?.[priceSnapshot.policy.source]?.error)?.quotes[priceSnapshot.policy.source].error ?? null;
    return {
      ...progress,
      progress: progress.progress ?? mergeGalleryAccountProgress(pool.pool),
      prices,
      priceSnapshot,
      priceError,
      poolStale: pool.stale === true,
    };
  },
  targets: () => readFc27ChallengeTargets(unsafeWindow),
  inspectCatalog: options => current().inspectCatalog(options),
  inspectPuzzle: options => current().inspectPuzzle(options),
  inspectPuzzlePolicy: () => current().inspectPuzzlePolicy(),
  setPuzzleMaxRating: value => current().setPuzzleMaxRating(value),
  setPuzzlePolicy: value => current().setPuzzlePolicy(value),
  prepare: options => current().prepare(options), execute: approval => current().execute(approval),
  fillPuzzle: approval => current().fillPuzzle(approval),
  inspectRecovery: () => current().inspectRecovery(), resolveRecovery: approved => current().resolveRecovery(approved),
}));
safeBoot('workbench-navigation', () => mountFc27WorkbenchNavigation({ document: unsafeWindow.document, runtime: unsafeWindow, onOpen: container => acceptancePanel?.open?.(container) }));
safeBoot('puzzle-fill-button', () => mountFc27PuzzleNativeButton({ document: unsafeWindow.document,
  onFill: (target, callbacks) => current().solveAndFillPuzzle(target, callbacks),
  readTarget: () => readFc27PuzzlePage(unsafeWindow),
}));
safeBoot('puzzle-buy-button', () => mountFc27PuzzleBuyButton({ document: unsafeWindow.document,
  readPlayerName: definitionId => readFc27MarketPlayerName(unsafeWindow, definitionId),
  readTarget: () => {
    const target = readFc27PuzzlePage(unsafeWindow);
    const slots = target ? readFc27PurchasePageSlots(unsafeWindow, target) : null;
    return target ? { ...target, slots, squadSignature: JSON.stringify(slots) } : null;
  },
  inspect: target => current().inspectPuzzlePurchases(target),
  buy: (target, approval, callbacks) => current().buyPuzzlePlayers(target, approval, callbacks),
  stop: () => current().stopPuzzlePurchases(),
  refreshPrices: (ids, options) => publicPrices.load(ids, options),
  foregroundProgress: foregroundPurchaseProgress,
}));
const streamlinedCatalog = createFc27StreamlinedCatalog({ gmRequest: GM_xmlhttpRequest });
const streamlinedSession = createFc27StreamlinedSession({
  inspect: () => { const page = locateFc27StreamlinedPage(unsafeWindow); if (!page) return null;
    const context = readFc27Context(unsafeWindow); return {
      context,
      challenge: projectFc27StreamlinedChallenge(page, context),
      setOverview: page.setOverview ?? null,
    }; },
  readInputs: (settings, club) => readFc27StreamlinedInputs(unsafeWindow, settings, club),
  refreshTransfer: check => refreshFc27StreamlinedTransfer(unsafeWindow, check),
  readTransferClubConflicts: (ids, check, onProgress) => readFc27StreamlinedTransferClubConflicts(unsafeWindow, ids, check, { onProgress }),
  reloadInventory: check => reloadFc27StreamlinedInventory(unsafeWindow, check),
  readProgressForReplan: (challenge, stopped) => createFc27StreamlinedProgressReader(unsafeWindow).read(challenge, { stopped }),
  readClubForReplan: async (assertCurrent, onProgress) => {
    const inventory = createFc27GalleryListingInventory(unsafeWindow, { assertCurrent });
    await inventory.scanPlayers({ onProgress });
    return inventory.clubItems();
  },
  refreshSquad: check => refreshFc27StreamlinedSquad(unsafeWindow, check),
  readMarketCandidates: createFc27StreamlinedMarket(unsafeWindow, {
    catalog: streamlinedCatalog, prices: publicPrices, diagnosticLog }),
  get: GM_getValue, set: GM_setValue, prices: publicPrices, diagnosticLog,
  createCancellation: context => createFc27StreamlinedExecution(unsafeWindow, { context, localOnly: true,
    get: GM_getValue, set: GM_setValue, lockManager: unsafeWindow.navigator.locks }),
  createExecution: (context, plan) => createFc27StreamlinedExecution(unsafeWindow, { context, plan,
    get: GM_getValue, set: GM_setValue, prices: publicPrices, diagnosticLog, lockManager: unsafeWindow.navigator.locks,
    canWrite: () => __FCAT_LIVE_ENABLED__, candidateCatalog: streamlinedCatalog }),
});
const streamlinedPanel = safeBoot('streamlined-panel', () => mountFc27StreamlinedPanel({ document: unsafeWindow.document,
  readTarget: () => locateFc27StreamlinedPage(unsafeWindow), session: streamlinedSession, nativeRenderer: galleryNativeRenderer }));
// One attempt per account/session, only once the existing FSU cache is ready.
// No pending journal means no EA request. Failed checks remain recoverable.
const streamlinedRecoveryAccounts = new Set();
const streamlinedRecoveryTimer = unsafeWindow.setInterval(() => {
  try {
    // Maintenance must not consume this account's one startup recovery attempt
    // merely because its own storage migration still holds the mutation lock.
    if (storageMaintenancePending) return;
    if (unsafeWindow.info?.base?.initialized !== true
        || !['ready', 'trusted-provisional'].includes(unsafeWindow.info?.base?.clubCache?.status)) return;
    const context = readFc27Context(unsafeWindow), key = JSON.stringify(context);
    if (streamlinedRecoveryAccounts.has(key)) return;
    streamlinedRecoveryAccounts.add(key);
    void recoverFc27Streamlined(unsafeWindow, { get: GM_getValue, set: GM_setValue, lockManager: unsafeWindow.navigator.locks })
      .then(result => diagnosticLog.record({ area: 'streamlined', event: 'recovery', ...result })).catch(() => {});
  } catch { /* Wait for login; do not query or mutate an unknown account. */ }
}, 1500);
unsafeWindow.addEventListener?.('beforeunload', () => unsafeWindow.clearInterval(streamlinedRecoveryTimer), { once: true });
unsafeWindow.addEventListener?.('beforeunload', () => streamlinedPanel?.dispose?.(), { once: true });
