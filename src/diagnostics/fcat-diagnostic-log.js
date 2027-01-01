import { createGalleryPlanReplay } from '../gallery/plan-replay.js';

const DEFAULT_MAX_ENTRIES = 300;
const DEFAULT_MAX_CRITICAL_ENTRIES = 120;
const MAX_TRANSACTION_RESULTS = 40;
const MAX_PERFORMANCE_ENTRIES = 40;
const MAX_ROADMAP_ENTRIES = 20;
const roadmapEntry = entry => entry?.area === 'gallery' && ['roadmap-plan','roadmap-phase','roadmap-checkpoint','roadmap-reconcile','grade-plan','grade-overview'].includes(entry.event);
const performanceEntry = entry => entry?.area === 'pricing' && ['quote-batch', 'futbin-batch-result'].includes(entry.event)
  || roadmapEntry(entry)
  || entry?.area === 'streamlined' && (['planning-read', 'plan'].includes(entry.event) || entry.event?.startsWith('market-quote-'));
const MAX_STRING_LENGTH = 160;
// The Streamlined planner's primary rejection buckets, not arbitrary user or
// native field names. Keep exact counts together with the retained plan row.
const inventoryExclusionReasons = ['points-unknown', 'rating', 'fsu-gold-range', 'special', 'evolution', 'cosmetic', 'academy',
  'protected', 'league', 'pile', 'concept', 'trade', 'loan', 'untradeable', 'locked', 'active-squad',
  'eligibility-ineligible', 'eligibility-unknown'];
const marketTaskReasons = new Set(['MARKET_PROVIDER_FAILED','MARKET_AUTHENTICATION','MARKET_CAPTCHA','MARKET_THROTTLED',
  'MARKET_RUNTIME_UNVERIFIED',
  'MARKET_BIDDING_UNAVAILABLE','MARKET_BID_RUNTIME_UNAVAILABLE',
  'MARKET_LISTING_STATE_UNCONFIRMED','MARKET_READ_UNCONFIRMED','MARKET_RECOVERY_ITEM_MISSING',
  'MARKET_RECOVERY_ISOLATED','MARKET_RECOVERY_CHANGED','MARKET_RECOVERY_INVALID',
  'MARKET_SELL_SCAN_UNAVAILABLE','MARKET_SELL_SELECTION_INVALID','TASKS_SELL_SELECTION_INVALID',
  'MARKET_LIST_REJECTED','MARKET_MOVE_REJECTED',
  'MARKET_SESSION_UNVERIFIED','MARKET_TRAFFIC_STOPPED',
  'MARKET_RESTART_TIME_LIMIT','MARKET_TASK_SELECTION_INVALID','MARKET_PURCHASE_DENIED','MARKET_INSUFFICIENT_FUNDS','MARKET_DESTINATION_FULL',
  'TASKS_STALE','TASKS_UNRESOLVED','TASKS_SAVE_UNVERIFIED',
  'MARKET_ERROR_LIMIT','MARKET_RECOVERY_REQUIRED','MARKET_STOPPED','MARKET_PREFLIGHT_BLOCKED','MARKET_ACTION_EXPIRED_OR_INVALID',
  'MARKET_BUY_RULE_CHANGED','MARKET_SELL_RULE_CHANGED','MARKET_RESPONSE_UNCONFIRMED','MARKET_NATIVE_BUSY','MARKET_SEARCH_WAIT','MARKET_TASK_WAIT',
  'MARKET_TIME_LIMIT','MARKET_USER_STOP','MARKET_BUSY','MARKET_SAVE_UNVERIFIED','MARKET_STALE','MARKET_RECEIPT_CONFLICT',
  'MARKET_FUNDS_OR_CAPACITY','MARKET_HOLDING_CAP','MARKET_SPEND_CAP','MARKET_VERSION_CAP','MARKET_ITEM_OCCUPIED',
  'TASKS_AUTHORIZATION_CHANGED','TASKS_CONTEXT_CHANGED','TASKS_NOT_FOUND']);

const STRING_FIELDS = Object.freeze(['area', 'event', 'source', 'phase', 'transportPhase', 'status', 'reason', 'localReason', 'route', 'mismatch', 'priceSource', 'objective', 'requestedObjective', 'endpoint', 'incumbentRejectReason']);
const NUMBER_FIELDS = Object.freeze(['executionLockMs','preflightMs','intentPersistMs','sendPrepareMs','dispatchGateMs','startPrice','buyNow','durationSeconds','minimumPrice','maximumPrice','httpStatus', 'errorCode', 'batchSize', 'count', 'spent', 'reservedCoins', 'approvedBudget', 'remainingBudget', 'retryAt', 'durationMs', 'deadlineMs', 'capturedAt', 'processingMs', 'schedulingMs',
  'referenceInspectedCount','referenceCompletedCount','referencePendingCount','referenceVerifiedCount','optimizationPendingCount',
  'validationMs','microSteps','checkpointCount','reconciledCount','portfolioCount','comparisonCount',
  'pendingWriteCount', 'unconsumedPurchaseCount', 'contributedCount', 'confirmedBatches', 'waitingBatches', 'initialScore', 'plannedScore', 'setId', 'challengeId', 'requests', 'firstListMs',
  'definitionId', 'referencePrice', 'searchCeiling', 'futggPrice', 'futbinPrice', 'maxBuy', 'actualPrice', 'attempt', 'attemptLimit', 'fetchedAt', 'sourceUpdatedAt', 'expiresAt', 'teamRating',
  'catalogAttempts', 'quoteAttempts', 'queryTeamId', 'queryNationId', 'queryLeagueId', 'safeCandidates', 'usableCandidates', 'excludedUnavailable', 'estimatedCost', 'purchaseCount', 'ownedCount',
  'initialEstimatedCost', 'refinementPasses', 'materialValue', 'totalValue', 'initialMaterialValue', 'coveragePages', 'hintNodes', 'hintPairs',
  'positionSkippedCount', 'seedMs', 'catalogMs', 'pricingMs', 'searchMs', 'hintMs',
  'inventoryValue',
  'planningDurationMs', 'ownedValueDurationMs', 'catalogReadDurationMs', 'quoteReadDurationMs',
  'localSearchDurationMs', 'repairSeedDurationMs', 'localSearchNodes', 'ownedValueCandidateCount', 'ownedValueQuotedCount',
  'ownedSilverValueQuotedCount', 'ownedGoldValueQuotedCount', 'ownedBronzeValueQuotedCount',
  'unpricedOwnedCount', 'scaffoldNodes', 'scaffoldPlans', 'scaffoldQuotedCount',
  'inventoryCount', 'inventoryClubCount', 'inventoryStorageCount', 'inventoryRawClubCount', 'inventoryRawStorageCount', 'inventorySkippedNonPlayerCount', 'inventoryTradeableCount',
  'inventoryUntradeableCount', 'inventoryTradeabilityUnknown', 'acceptedInventoryCount', 'eligibleInventoryCount', 'filteredInventoryCount', 'inventoryReservedCount',
  'reservationExcludedCount', 'reservationTargetCount', 'reservationReferenceCount',
  'routeInventoryCount', 'routeMarketCount', 'routeMaterialValue', 'rating', 'unitScore', 'minBatches', 'repeatPurchaseCount',
  'excludedTradeCount', 'excludedPileCount', 'excludedEligibilityCount', 'excludedGoldRangeCount', 'fsuGoldMax', 'fsuGoldMin', 'inventoryMaxRating',
  'requestedCount', 'responseCount', 'acceptedCount', 'rejectedCount', 'skippedCount', 'unknownCount', 'retainedCount', 'expandedCount', 'foreignCount', 'offset', 'evaluations',
  'bronzeCandidates', 'silverCandidates', 'goldCandidates', 'unknownQualityCandidates',
  'bronzeDefinitions', 'silverDefinitions', 'goldDefinitions',
  'selectedBronzeCount', 'selectedSilverCount', 'selectedGoldCount', 'selectedUnknownQualityCount',
  'marketBronzeCandidates', 'marketSilverCandidates', 'marketGoldCandidates',
  'purchasedBronzeCount', 'purchasedSilverCount', 'purchasedGoldCount',
  'combinationNodes', 'placementNodes', 'evaluationNodes', 'boundNodes', 'strategyAttempts',
  'budgetNodes', 'maxNodes', 'budgetStage', 'budgetStages', 'nodeCap',
  'incumbentCandidateCount', 'incumbentSelectedCount',
  'targetScore', 'currentScore', 'cycleCountBefore', 'cycleCountAfter', 'requiredSlots', 'quotedCount', 'eaScoreCount', 'catalogScoreCount', 'responseBytes',
  'wrongPileCount', 'identityMismatchCount', 'factoryMismatchCount', 'missingCount', 'stockMissingCount', 'purchasedMissingCount', 'selectedCount',
  'cheapestPrice', 'cheapestScore', 'bestPrice', 'bestScore', 'searchDepth', 'candidateLimit', 'beamWidth', 'maxEvaluations']);
const BOOLEAN_FIELDS = Object.freeze(['cached', 'stale', 'recheck', 'searchComplete', 'optimalWithinPool', 'optimizationBudgetExhausted', 'scopeTruncated', 'beamTruncated', 'budgetExhausted', 'timeExhausted', 'onlyUntradeable', 'exactVersion', 'purchasesSettled', 'forecastSnapshot', 'forecastExpired','comparisonPending', 'incumbentProvided', 'incumbentVerified', 'exactFallback']);

const boundedString = (value, max = MAX_STRING_LENGTH) => {
  if (typeof value !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,159}$/.test(value)) return null;
  return value.slice(0, max);
};

function sanitizeEntry(input, now) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const at = now();
  if (!Number.isSafeInteger(at) || at < 0) return null;
  const entry = { at };
  if (['service.bid', 'service.move', 'service.list', 'UTHttpRequest', 'EAHttpRequest', 'UTHttpRequest.prototype.setPath',
    'UTHttpRequest.prototype.send', 'EAHttpRequest.prototype.send', 'EAHttpRequest.prototype.setRequestBody',
    'EAHttpRequest.prototype.abort', 'UTItemDAO.prototype.searchConceptItems', 'UTItemDAO.prototype.searchTransferMarket',
    'FCAuthenticationService.prototype.getIdentifier', 'Identification.prototype.handleRequest', 'Identification.prototype.handleResponse',
    'factories.Item.generateItemsFromItemData', 'UTItemEntityFactory.prototype.createItem',
    'dao.submitPlayers', 'dao.initiateOneClickChallenge'].includes(input.method)) entry.method = input.method;
  if (typeof input.methodPath === 'string' && (/^(?:dao|service|methods|UTHttpRequest|EAHttpRequest)(?:\.[A-Za-z][A-Za-z0-9_]{0,63}){1,4}$/.test(input.methodPath)
      || /^(?:UT(?:SquadBuildingChallengeDAO|ItemRepository|ClubRepository|SquadEntity)|EAObservable)\.prototype\.[A-Za-z][A-Za-z0-9_]{0,63}$/.test(input.methodPath)
      || ['UTHttpRequest', 'EAHttpRequest', 'events.markClubCacheDirty', 'call.squad.setPlayers'].includes(input.methodPath))) entry.methodPath = input.methodPath;
  if (typeof input.observedHash === 'string' && (/^[a-f0-9]{64}$/.test(input.observedHash) || input.observedHash === 'oversized')) entry.observedHash = input.observedHash;
  if (typeof input.expectedHash === 'string' && /^[a-f0-9]{64}$/.test(input.expectedHash)) entry.expectedHash = input.expectedHash;
  for (const key of STRING_FIELDS) {
    const value = key === 'reason' || key === 'localReason'
      ? typeof input[key] === 'string' && (/^(?:HTTP [1-5]\d{2}|FC(?:AT|27)_[A-Z0-9_]{1,140}|SAFE_MATERIAL_SHORTAGE|request-failed)$/.test(input[key])
        ||input.area==='trading'&&(/^DESK_[A-Z0-9_]{1,140}$/.test(input[key])
          ||input.event==='task-scheduler'&&marketTaskReasons.has(input[key]))) ? input[key] : null
      : boundedString(input[key]);
    if (value !== null) entry[key] = value;
  }
  if (['lostBidError','sessionExpiredError','captchaTriggeredError','tooManyRequestError','marketLockedError',
    'popup.error.auctionInsufficientCoins','popup.error.item.DestinationFull'].includes(input.errorName)) entry.errorName = input.errorName;
  for (const key of NUMBER_FIELDS) {
    const value = input[key];
    if (Number.isSafeInteger(value) && value >= 0) entry[key] = value;
  }
  for (const key of BOOLEAN_FIELDS) {
    if (typeof input[key] === 'boolean') entry[key] = input[key];
  }
  if (entry.area === 'streamlined' && entry.event === 'plan' && input.inventoryExclusions && typeof input.inventoryExclusions === 'object') {
    const counts = {};
    for (const reason of inventoryExclusionReasons) {
      const count = Object.getOwnPropertyDescriptor(input.inventoryExclusions, reason)?.value;
      if (Number.isSafeInteger(count) && count > 0 && count <= 20000) counts[reason] = count;
    }
    entry.inventoryExclusions = Object.freeze(counts);
  }
  if (input.area === 'gallery' && Array.isArray(input.pendingTasks)) entry.pendingTasks = input.pendingTasks.slice(0,13).flatMap(task => {
    const id=Number.isSafeInteger(task?.setId) && task.setId>0 && task.setId<1000000000 ? task.setId
      : typeof task?.setId==='string' && /^futgg:[1-9]\d{0,8}$/.test(task.setId) ? Number(task.setId.slice(6)) : null;
    if(id===null || !['verify','refine'].includes(task.phase))return [];
    const value={setId:id,phase:task.phase};
    for(const key of ['turns','durationMs','processingMs','schedulingMs','validationMs','microSteps','checkpointCount'])
      if(Number.isSafeInteger(task[key]) && task[key]>=0)value[key]=task[key];
    return [Object.freeze(value)];
  });
  if (typeof input.version === 'string' && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(input.version)) entry.version = input.version;
  if (!entry.area || !entry.event) return null;
  return Object.freeze(entry);
}

const copyEntry = entry => ({ ...entry, ...(entry.pendingTasks ? { pendingTasks: entry.pendingTasks.map(task => ({ ...task })) } : {}),
  ...(entry.inventoryExclusions ? { inventoryExclusions: { ...entry.inventoryExclusions } } : {}) });

function validSavedEntry(value) {
  return sanitizeEntry(value, () => value?.at);
}

export function createFcatDiagnosticLog({ gmGetValue, gmSetValue, key = 'fcat-fc27-diagnostic-log-v1',
  version = null, now = () => Date.now(), maxEntries = DEFAULT_MAX_ENTRIES,
  maxCriticalEntries = DEFAULT_MAX_CRITICAL_ENTRIES } = {}) {
  if (typeof gmGetValue !== 'function' || typeof gmSetValue !== 'function'
      || typeof key !== 'string' || !key || !Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 2000) {
    throw new TypeError('FCAT_DIAGNOSTIC_LOG_INVALID');
  }
  if (!Number.isSafeInteger(maxCriticalEntries) || maxCriticalEntries < 1 || maxCriticalEntries > 500) {
    throw new TypeError('FCAT_DIAGNOSTIC_LOG_INVALID');
  }
  let entries = [];
  let criticalEntries = [];
  let transactionResults = [];
  let performanceEntries = [];
  let roadmapEntries = [];
  let planning = [];
  let loaded = false;
  let loading = null;
  let writing = Promise.resolve();
  const load = () => loading ??= (async () => {
    if (loaded) return;
    try {
      const saved = await gmGetValue(key, null);
      if (saved?.schema === 1 && Array.isArray(saved.entries)) {
        entries = saved.entries.slice(-maxEntries).map(validSavedEntry).filter(Boolean);
        criticalEntries = (Array.isArray(saved.criticalEntries) ? saved.criticalEntries : [])
          .slice(-maxCriticalEntries).map(validSavedEntry).filter(Boolean);
        transactionResults = (Array.isArray(saved.transactionResults) ? saved.transactionResults : [])
          .slice(-MAX_TRANSACTION_RESULTS).map(validSavedEntry).filter(Boolean);
        performanceEntries = (Array.isArray(saved.performanceEntries) ? saved.performanceEntries : [])
          .slice(-MAX_PERFORMANCE_ENTRIES).map(validSavedEntry).filter(performanceEntry);
        roadmapEntries = (Array.isArray(saved.roadmapEntries) ? saved.roadmapEntries : performanceEntries)
          .filter(roadmapEntry).slice(-MAX_ROADMAP_ENTRIES).map(validSavedEntry).filter(Boolean);
        planning = (Array.isArray(saved.planning) ? saved.planning : []).slice(-4).map(row => {
          const event = validSavedEntry(row.event), replay = createGalleryPlanReplay(row.replay?.input);
          return event && replay ? { event, replay } : null;
        }).filter(Boolean);
      }
    } catch { /* Diagnostics are optional and must never block business actions. */ }
    loaded = true;
  })().finally(() => { loading = null; });
  const persist = () => {
    const payload = { schema: 1, product: 'FC Automation Tool', season: '27', version: version ?? null,
      entries: entries.map(copyEntry), criticalEntries: criticalEntries.map(copyEntry),
      transactionResults: transactionResults.map(copyEntry),
      performanceEntries: performanceEntries.map(copyEntry),
      roadmapEntries: roadmapEntries.map(copyEntry),
      planning: structuredClone(planning) };
    return Promise.resolve().then(() => gmSetValue(key, payload)).catch(() => undefined);
  };
  const record = input => {
    let entry, replay;
    try {
      entry = sanitizeEntry({ ...input, version }, now);
      if (input.area === 'gallery' && ['grade-plan', 'joint-plan'].includes(input.event)) replay = createGalleryPlanReplay(input.replayInput);
    } catch { return Promise.resolve(false); }
    if (!entry) return Promise.resolve(false);
    writing = writing.then(async () => {
      await load();
      entries = [...entries, entry].slice(-maxEntries);
      // Directory polling can be very chatty and used to evict the only
      // useful listing/market failure from the export. Keep a separate small
      // bounded stream for trade and purchase lifecycle events. It carries the
      // same allowlisted, redacted fields and never affects business control.
      if (entry.area === 'pricing' || entry.area === 'puzzle' || entry.area === 'streamlined' || entry.area === 'trading' || entry.area === 'gallery' && (/listing|purchase|market|bulk-list/.test(entry.event) ||
          ['prepare', 'execute', 'mutation', 'readback'].includes(entry.phase))) {
        criticalEntries = [...criticalEntries, entry].slice(-maxCriticalEntries);
      }
      if (entry.area === 'gallery' && ['purchase-result', 'listing-result'].includes(entry.event)
          || entry.area === 'puzzle' && entry.event === 'solve-result'
          || entry.area === 'streamlined' && (entry.event === 'contribution-transaction' && entry.reason
            || entry.event === 'recovery' && entry.mismatch === 'purchase-location'
            || entry.event === 'purchase-recovery-state' && entry.reason === 'FC27_STREAMLINED_PURCHASE_ISOLATED')
          || entry.area === 'trading' && (['execution-result','execution-offer','plan-result'].includes(entry.event)
            ||entry.event==='execution-state'&&['paused','recovery-required'].includes(entry.status))) {
        transactionResults = [...transactionResults, entry].slice(-MAX_TRANSACTION_RESULTS);
      }
      if (performanceEntry(entry)) performanceEntries = [...performanceEntries, entry].slice(-MAX_PERFORMANCE_ENTRIES);
      if (roadmapEntry(entry)) roadmapEntries = [...roadmapEntries, entry].slice(-MAX_ROADMAP_ENTRIES);
      if (replay) planning = [...planning, { event: entry, replay }].slice(-4);
      await persist();
    }).catch(() => undefined);
    return writing.then(() => true);
  };
  const snapshot = async () => {
    await writing; await load();
    return entries.map(copyEntry);
  };
  const exportPayload = async () => {
    const exportedEntries = await snapshot();
    return {
    schema: 1,
    product: 'FC Automation Tool',
    season: '27',
    version: version ?? null,
    exportedAt: now(),
    redaction: 'Bounded events, critical trade events, planning performance summaries and four Gallery planning replays. URLs, credentials, account identifiers and raw card objects are excluded.',
    entries: exportedEntries, criticalEntries: criticalEntries.map(copyEntry),
    transactionResults: transactionResults.map(copyEntry), planning: structuredClone(planning),
    performanceEntries: performanceEntries.map(copyEntry),
    roadmapEntries: roadmapEntries.map(copyEntry),
  }; };
  return Object.freeze({ record, snapshot, exportPayload, count: () => entries.length, key });
}
