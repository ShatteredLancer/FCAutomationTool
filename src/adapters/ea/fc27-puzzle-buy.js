import { runFc27MarketRequest } from './fc27-market-traffic.js';
import { readFc27Context, snapshotFc27ClubPlayer } from './fc27-local-read.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';
import { createFc27PurchaseSquad } from './fc27-purchase-squad.js';
import { verifyFc27Methods } from './fc27-transaction-transport.js';
import { readFc27PurchasePage, readFc27PurchasePageSlots } from './fc27-puzzle-page.js';
import { puzzleBuyMatchesSlots } from '../../fc27/puzzle-buy-slots.js';
import { readFsuStyleAuctionPrices } from '../../fc27/fsu-auction-search.js';
import { purchaseApprovedPrice, validatePurchasePriceApproval, purchasePriceApprovalFor } from '../../fc27/purchase-price-approval.js';
import { purchasePriceCap } from '../../gallery/public-price-policy.js';
import { marketTaskBuyResponse } from '../../trading/market-task-buy-response.js';
import { createFc27TraditionalProvider } from './fc27-traditional-provider.js';
import { isFc27TotwConceptDraft, validateFc27PuzzleConceptDraft } from '../../fc27/puzzle-concept-draft.js';
import { materializePurchasedPuzzleDraft } from '../../fc27/puzzle-buy-draft.js';

// FSU 26.09 buyConceptPlayer: exact-version search -> Item.bid at Buy Now
// -> Item.move(CLUB). Use EA services directly, never invoke FSU's buyer.
// Native service bodies inspected in the logged-in FC27 page on 2026-09-28.
export const FC27_BUY_SERVICE_METHODS = Object.freeze([
  ['bid', '998a2fe52b55da1fd5a4e96263dcefb153769ced27d093117af1e9bfac1e820a'],
  ['move', '021d1826feb561a8e66721559bc223b69346f51287f2993b4eadbb0c3bf353f4'],
]);
// Public EA runtime captured 2026-10-03 and 2026-10-09 (build 11414).
// Decoded bodies are identical to the baseline after renaming obfuscated
// identifiers. Keep both reviewed revisions; never approve a hash at runtime.
// Public build 11502 reuses those decoded bid/move bodies unchanged.
export const FC27_BUY_COMPATIBLE_HASHES = Object.freeze({
  'service.bid': Object.freeze([
    '3d2e79b2534121b761fec1924de8b129270b8cd41243f4a368db49a9857ff98a',
    '36696d61ae035bee3b31c5dbe1b38ad53726bfd56824af110e1f0dc17c0e4dd2',
    '17a2518ecc156995053ffc6b089529a093a8cef030496942ab5f2faaddfc34ea',
  ]),
  'service.move': Object.freeze([
    '5ab5e0676e5323587ff68b71815fbe031a1e26742defe782c4f2b00a7f1889ef',
    '92a1c1ef0090044843b20b186abf2f8bc9fb1ad7e2b3dd17cdd33948aa038c93',
    'd756ff4194c9bfb7df9e0ddf181d532732604a0696895bd09a8da323fb5369ad',
  ]),
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const id = n => Number.isSafeInteger(n) && n > 0;
const fail = reason => { throw new Error(reason); };
export function readFc27PuzzleBuyPlan(root, target) {
  const page = readFc27PurchasePage(root, target);
  if (!page) fail('FC27_BUY_TARGET_CHANGED');
  const { items, slots: refs } = page;
  if (refs.filter(Boolean).some(ref => !id(ref.id) || !id(ref.definitionId) || typeof ref.concept !== 'boolean')) fail('FC27_BUY_PLAN_CHANGED');
  const purchases = refs.filter(ref => ref?.concept).map(ref => {
    const item = items[ref.slot];
    return { definitionId: ref.definitionId, rating: item._rating, nationId: item.nationId,
      teamId: item.teamId, leagueId: item.leagueId, preferredPosition: item.preferredPosition };
  });
  return { context: readFc27Context(root), kind: 'native-concept-purchase',
    challenge: { id: target.challengeId, setId: target.setId },
    slots: refs.map(ref => !ref ? null : ref.concept ? { slot: ref.slot, kind: 'concept', definitionId: ref.definitionId }
      : { slot: ref.slot, kind: 'owned', id: ref.id, definitionId: ref.definitionId, pile: 'club' }),
    purchases, purchaseCount: purchases.length };
}

export async function createFc27PuzzleBuyAdapter(root, { canWrite, assertTarget, referencePrice,
  refreshReference = null, now = () => Date.now(), onSearch = () => {},
  verifyCurrent: verifyCurrentOverride = null, verifySquad: verifySquadOverride = null,
  collectionState = null, confirmCollection = null, playerDetails = null, readTotwInputs = null,
  preflightReceiptRead = false, excludeOffer = null, skipRejectedListings = false,
  attempts = 5, onEvent = () => {}, wait = (min, max) => new Promise(resolve => setTimeout(resolve,
    Math.floor(Math.random() * (max * 1000 - min * 1000 + 1)) + min * 1000)) } = {}) {
  const context = readFc27Context(root); const service = root.services.Item;
  const proto = Object.getPrototypeOf(service);
  const runtime = await verifyFc27Methods({ service: proto, crypto: root.crypto },
    FC27_BUY_SERVICE_METHODS.map(([name, hash]) => [`service.${name}`, hash]), FC27_BUY_COMPATIBLE_HASHES);
  const functions = Object.fromEntries(['bid', 'move', 'searchTransferMarket', 'clearTransferMarketCache', 'requestUnassignedItems']
    .map(name => [name, service[name]]));
  if (Object.values(functions).some(fn => typeof fn !== 'function') || root.ItemPile.CLUB !== 7
      || root.ItemPile.PURCHASED !== 6 || root.GameCurrency.COINS !== 'COINS') fail('FC27_BUY_RUNTIME_UNVERIFIED');
  let provider;
  const legacyProvider = async () => provider ??= await createFc27PurchaseSquad(root, { canWrite, assertTarget });
  // Preflight reads only when receipt recovery or Club delivery needs them.
  // This constructs the guarded transport only; it performs no request.
  let club = preflightReceiptRead === true ? await createFc27ClubReadTransport(root) : null;
  const auctions = new Map(); const auctionCaps = new Map(); const confirmedMoves = new Set();
  const rejectedListings = new Set();
  const offerKey = (definitionId, itemId, tradeId) => `${definitionId}:${itemId}:${tradeId}`;
  const rememberRejected = entry => {
    if (skipRejectedListings && rejectedListings.size < 256)
      rejectedListings.add(offerKey(entry.definitionId, entry.itemId, entry.tradeId));
  };
  let closed = false; let currentRecord = null;
  let totwRecord = null;
  const diagnostic = (stage, values = {}) => { onEvent({ stage, ...values }); };
  const pin = pgid => root.services.PIN.sendData(root.PINEventType.PAGE_VIEW, { type: root.PIN_PAGEVIEW_EVT_TYPE, pgid });
  const assertAccount = () => {
    runtime();
    if (closed || !same(context, readFc27Context(root)) || root.services.Item !== service || Object.getPrototypeOf(service) !== proto
        || Object.keys(functions).some(name => service[name] !== functions[name])) fail('FC27_BUY_CONTEXT_CHANGED');
  };
  const writable = () => { assertAccount(); if (canWrite() !== true) fail('FC27_BUY_DISABLED'); };
  const observe = async (operation, mutation = false) => {
    assertAccount(); if (mutation) writable();
    return new Promise((resolve, reject) => {
      const owner = {}; let observable; let done = false;
      const finish = (error, result) => {
        if (done) return; done = true; clearTimeout(timer);
        try { observable?.unobserve(owner); } catch { /* Our observer only. */ }
        if (error) reject(error); else resolve(result);
      };
      const timer = setTimeout(() => finish(new Error('FC27_BUY_RESPONSE_UNCONFIRMED')), 16000);
      try {
        observable = operation();
        observable.observe(owner, (_sender, reply) => {
          try { assertAccount(); finish(null, reply); } catch (error) { finish(error); }
        });
      } catch { finish(new Error('FC27_BUY_RESPONSE_UNCONFIRMED')); }
    });
  };
  const coins = () => {
    const amount = root.services.User.getUser()?.getCurrency(root.GameCurrency.COINS)?.amount;
    if (!Number.isSafeInteger(amount) || amount < 0) fail('FC27_BUY_BALANCE_UNVERIFIED');
    return amount;
  };
  const approvedCap = (definitionId, ceiling, item, fresh = null) => {
    const approval = currentRecord && purchasePriceApprovalFor(currentRecord, definitionId);
    if (totwRecord) {
      const expected = totwRecord.base.purchases.find(card => card.definitionId === definitionId);
      if (!approval || !id(expected?.estimatedUnitPrice)) {
        return { maxBuy: null, reason: 'FC27_BUY_PRICE_APPROVAL_REQUIRED' };
      }
      const spent = currentRecord.entries.filter(entry => entry.definitionId !== definitionId
        && ['club', 'bought', 'move-pending', 'move-rejected'].includes(entry.state))
        .reduce((total, entry) => total + entry.price, 0);
      ceiling = Math.min(ceiling, expected.estimatedUnitPrice, Math.max(0, currentRecord.budget - spent));
    }
    if (!approval) return { maxBuy: ceiling };
    validatePurchasePriceApproval(approval, currentRecord.scope, currentRecord.entries.map(entry => entry.definitionId));
    const price = purchaseApprovedPrice(approval, definitionId, { now: now(), fresh });
    if (price.maxBuy === null) return price;
    const limits = item?._itemPriceLimits ?? item?.itemPriceLimits ?? null;
    const maxBuy = purchasePriceCap({ maxBuy: price.maxBuy, approvedCap: Number.isFinite(ceiling) ? ceiling : null,
      balance: coins(), eaLimits: limits, priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS });
    return { ...price, maxBuy, reason: maxBuy === null ? 'FC27_BUY_PRICE_LIMIT_UNAVAILABLE' : null };
  };
  const checkTotwInputs = async record => {
    if (typeof readTotwInputs !== 'function') fail('FC27_BUY_PLAN_CHANGED');
    const current = await readTotwInputs(record);
    if (['context', 'challenge', 'policy', 'clubLinks', 'chemistry'].some(key => !same(current[key], record.base[key]))) {
      fail('FC27_BUY_PLAN_CHANGED');
    }
    return current;
  };
  const verifyCurrent = async record => {
    assertAccount(); assertTarget?.();
    if (typeof verifyCurrentOverride === 'function') return verifyCurrentOverride(record);
    if (isFc27TotwConceptDraft(record.base)) await checkTotwInputs(record);
    assertAccount(); assertTarget?.();
    const page = readFc27PurchasePageSlots(root, record.target, record);
    if (!puzzleBuyMatchesSlots(record, page)) fail('FC27_BUY_SQUAD_CHANGED');
  };
  const checkTotwMaterials = async (record, acquired = []) => {
    const current = await checkTotwInputs(record);
    const reader = await createFc27TraditionalProvider(root, { canWrite: () => false });
    try {
      const selected = [...record.base.owned, ...acquired.map(entry => ({ id: entry.itemId, definitionId: entry.definitionId, pile: 'club' }))];
      const fresh = await reader.validateItems({ kind: 'puzzle-fill', challenge: current.challenge, selected });
      if (!same(fresh.context, context) || fresh.fresh !== true || !id(fresh.observedAt)
          || now() - fresh.observedAt > 15000 || fresh.observedAt > now()) fail('FC27_BUY_MATERIAL_UNVERIFIED');
      await checkTotwInputs(record);
      if (acquired.length) materializePurchasedPuzzleDraft(record.base, current, acquired, fresh.items);
      else if (validateFc27PuzzleConceptDraft(record.base, current, fresh.items).status !== 'verified') fail('FC27_BUY_MATERIAL_UNVERIFIED');
      return fresh.observedAt;
    } finally { reader.cancel(); }
  };
  const matchesApprovedMaterial = item => {
    if (!totwRecord) return true;
    try {
      const card = snapshotFc27ClubPlayer(item, root);
      const expected = totwRecord.base.purchases.find(row => row.definitionId === card.definitionId);
      return Boolean(expected) && card.special === expected.special && card.rarity === expected.rarity
        && card.evolution === false && card.cosmetic === false && card.concept === false
        && card.academyEnrolled === false && card.limitedUse === false && card.loans === -1
        && ['rating', 'nationId', 'leagueId', 'teamId', 'positions', 'groups'].every(key => same(card[key], expected[key]));
    } catch { return false; }
  };
  return Object.freeze({
    async verifySquad(record) {
      currentRecord = record;
      if (typeof verifySquadOverride === 'function') return verifySquadOverride(record);
      await verifyCurrent(record);
      if (isFc27TotwConceptDraft(record.base)) {
        totwRecord = record;
        if (record.entries.some(entry => entry.state === 'waiting')) {
          await (await legacyProvider()).verifySquad(record);
          await checkTotwMaterials(record, record.entries.filter(entry => entry.state === 'club'));
          await verifyCurrent(record);
        }
      }
      const used = root.repositories.Item.numItemsInCache(root.ItemPile.PURCHASED);
      if (used >= root.MAX_NEW_ITEMS) fail('FC27_BUY_UNASSIGNED_FULL');
    },
    verifyCurrent,
    priceContext: () => ({ balance: coins(), priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS?.map(row => ({ min: row.min, inc: row.inc })),
      absoluteCap: currentRecord?.quoteCeiling ?? null }),
    async find(definitionId, maxBuy) {
      await verifyCurrent(currentRecord);
      const criteria = new root.UTSearchCriteriaDTO();
      Object.assign(criteria, { defId: [definitionId], type: root.SearchType.PLAYER, category: root.SearchCategory.ANY });
      const model = new root.UTBucketedItemSearchViewModel();
      model.searchFeature = root.ItemSearchFeature.MARKET;
      model.defaultSearchCriteria.type = criteria.type; model.defaultSearchCriteria.category = criteria.category;
      model.updateSearchCriteria(criteria);
      // FSU uses the same native cache invalidation and search API. Only our
      // returned entities of the exact requested version may enter this batch.
      const item = playerDetails?.get?.(definitionId)
        ?? (playerDetails === null ? readFc27PurchasePage(root, currentRecord.target)?.items.find(card => card?.definitionId === definitionId) : null);
      if (!item) fail('FC27_BUY_REFERENCE_PRICE_UNAVAILABLE');
      const approval = currentRecord && purchasePriceApprovalFor(currentRecord, definitionId);
      const fresh = approval && typeof refreshReference === 'function'
        ? await refreshReference(definitionId, approval.policy) : null;
      const authority = approvedCap(definitionId, maxBuy, item, fresh);
      if (authority.maxBuy === null) return { unavailable: true, reason: authority.reason };
      maxBuy = authority.maxBuy;
      if (!approval && typeof referencePrice !== 'function') fail('FC27_BUY_REFERENCE_PRICE_UNAVAILABLE');
      let initial = approval ? authority.estimate : Number(await referencePrice({ definitionId, rating: item._rating, nationId: item.nationId,
        teamId: item.teamId, leagueId: item.leagueId, preferredPosition: item.preferredPosition }));
      if (!Number.isFinite(initial) || initial < 0) fail('FC27_BUY_REFERENCE_PRICE_INVALID');
      if (approval) initial = purchasePriceCap({ maxBuy: Math.max(initial, (item._itemPriceLimits ?? item.itemPriceLimits)?.minimum ?? 150),
        approvedCap: maxBuy, priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS });
      if (initial === null) return { unavailable: true, reason: 'FC27_BUY_PRICE_LIMIT_UNAVAILABLE' };
      diagnostic('reference', { definitionId, price: initial });
      let searchFailure = null;
      let searchAttempt = 0;
      const found = await readFsuStyleAuctionPrices({ ceiling: maxBuy, initial, attempts, wait,
        spreadCeiling: Boolean(approval) && Number.isFinite(maxBuy) && maxBuy > initial,
        priceTiers: root.UTCurrencyInputControl?.PRICE_TIERS,
        onResults: () => pin('Transfer Market Results - List View'),
        onSearchFailure: reply => { searchFailure = { reason: 'FC27_BUY_SEARCH_FAILED', ...responseCodes(reply) }; },
        above: price => root.UTCurrencyInputControl.getIncrementAboveVal(price),
        below: price => root.UTCurrencyInputControl.getIncrementBelowVal(price),
        search: async price => {
          await verifyCurrent(currentRecord); criteria.maxBuy = price; model.updateSearchCriteria(criteria); service.clearTransferMarketCache();
          const reply = await runFc27MarketRequest(root,'search',async()=>{await verifyCurrent(currentRecord);const freshCap=approvedCap(definitionId,maxBuy,item,fresh);if(freshCap.maxBuy===null||price>freshCap.maxBuy)fail(freshCap.reason??'FC27_BUY_PRICE_CAP_EXCEEDED');},
            mark=>observe(() => { onSearch(definitionId);mark();return service.searchTransferMarket(model.searchCriteria, 1); }),{exactDispatch:true});
          diagnostic('search', { definitionId, maxBuy: model.searchCriteria.maxBuy, referencePrice: initial,
            searchCeiling: maxBuy, attempt: ++searchAttempt, attemptLimit: attempts,
            ...responseCodes(reply), count: reply.data?.items?.length ?? 0 });
          if (reply.success && (!Array.isArray(reply.data?.items) || reply.data.items.some(card => card.definitionId !== definitionId))) fail('FC27_BUY_QUOTE_UNVERIFIED');
          return reply;
        },
        filter: card => {
          const auction = card?.getAuctionData?.();
          if (!auction) return true;
          if (skipRejectedListings && rejectedListings.has(offerKey(definitionId, card.id, String(auction.tradeId)))) return false;
          if (typeof excludeOffer === 'function' && excludeOffer(Object.freeze({ definitionId, itemId: card.id,
            tradeId: String(auction.tradeId), price: auction.buyNowPrice }), currentRecord) === true) return false;
          return true;
        },
        onFiltered: ({ count, skippedCount }) => diagnostic('offer-filter', { definitionId, count, skippedCount }) });
      // EA may return a stale/out-of-filter entity. Never interpret it as
      // permission to pay above the approved cap, even if it is the cheapest.
      const priced = found.filter(card => Number.isSafeInteger(card.getAuctionData()?.buyNowPrice)
        && card.getAuctionData().buyNowPrice >= 150 && card.getAuctionData().buyNowPrice <= maxBuy && matchesApprovedMaterial(card));
      // Opt-in only: a multi-wave owner may reject its already settled trades.
      // Legacy Gallery/Puzzle selection and the FSU price walk stay unchanged.
      const items = typeof excludeOffer === 'function' ? priced.filter(card => {
        const auction = card.getAuctionData();
        return excludeOffer(Object.freeze({ definitionId, itemId: card.id, tradeId: String(auction.tradeId),
          price: auction.buyNowPrice }), currentRecord) !== true;
      }) : priced;
      if (items.length < priced.length) diagnostic('offer-filter', { definitionId, count: items.length, skippedCount: priced.length - items.length });
      items.sort((a, b) => b.getAuctionData().buyNowPrice - a.getAuctionData().buyNowPrice);
      if (!items.length) return searchFailure ? { unavailable: true, ...searchFailure } : null;
      const selected = items[items.length - 1]; const auction = selected.getAuctionData(); const tradeId = String(auction.tradeId);
      if (!/^[1-9]\d{0,19}$/.test(tradeId)) fail('FC27_BUY_QUOTE_UNVERIFIED');
      auctions.set(tradeId, selected);
      auctionCaps.set(tradeId, { definitionId, itemId: selected.id, maxBuy, fresh });
      return { definitionId, itemId: selected.id, tradeId, price: auction.buyNowPrice };
    },
    async buy(entry) {
      await verifyCurrent(currentRecord); writable();
      const item = auctions.get(entry.tradeId); const auction = item?.getAuctionData();
      if (!item || item.id !== entry.itemId || item.definitionId !== entry.definitionId || String(auction.tradeId) !== entry.tradeId
          || auction.buyNowPrice !== entry.price || !matchesApprovedMaterial(item)) {
        rememberRejected(entry);
        return { status: 'rejected', reason: 'FC27_BUY_LISTING_CHANGED' };
      }
      const cap = auctionCaps.get(entry.tradeId);
      if (!cap || cap.definitionId !== entry.definitionId || cap.itemId !== entry.itemId) return { status: 'rejected', reason: 'FC27_BUY_PRICE_APPROVAL_REQUIRED' };
      const authority = approvedCap(entry.definitionId, cap.maxBuy, item, cap.fresh);
      if (authority.maxBuy === null || entry.price > authority.maxBuy) return { status: 'rejected', reason: authority.reason ?? 'FC27_BUY_PRICE_CAP_EXCEEDED' };
      if (!auction.canBuy(coins())) return { status: 'rejected', reason: 'FC27_BUY_INSUFFICIENT_COINS' };
      if (!(auction.getSecondsRemaining() > 0)) { rememberRejected(entry); return { status: 'rejected', reason: 'FC27_BUY_LISTING_CHANGED' }; }
      pin('Item - Detail View');
      let reply;
      try { reply = await runFc27MarketRequest(root,'buy',async()=>{await verifyCurrent(currentRecord);writable();const liveCap=approvedCap(entry.definitionId,cap.maxBuy,item,cap.fresh);
        if(liveCap.maxBuy===null||entry.price>liveCap.maxBuy||auction.buyNowPrice!==entry.price||!matchesApprovedMaterial(item)||!auction.canBuy(coins())||!(auction.getSecondsRemaining()>0))fail('FC27_BUY_LISTING_CHANGED');},
        mark=>observe(() => {mark();return service.bid(item, entry.price); }, true),{exactDispatch:true,taskBuyResponse:true});
      } catch(error) {
        if(error.notSent===true&&/^FC27_MARKET_TRAFFIC_/.test(error.message))return {status:'rejected',reason:error.message};
        throw error;
      }
      const confirmed = reply?.success === true && Array.isArray(reply.data?.itemIds)
        && reply.data.itemIds.length === 1 && reply.data.itemIds[0] === entry.itemId;
      // A failed callback is not proof that EA did not debit the coins.
      // Only reviewed negative statuses without contradictory item evidence
      // release the durable intent for another auction attempt.
      const itemEvidence = reply?.data?.itemIds;
      const contradictory = itemEvidence != null && (!Array.isArray(itemEvidence) || itemEvidence.length > 0);
      const rejected = reply?.success === false && !contradictory
        && [400, 401, 403, 404, 409, 429, 461].includes(reply.status);
      diagnostic('bid', { definitionId: entry.definitionId, price: entry.price, ...responseCodes(reply),
        status: confirmed ? 'bought' : rejected ? 'rejected' : 'unknown' });
      if (confirmed) {
        return { status: 'bought', itemId: entry.itemId, definitionId: entry.definitionId, tradeId: entry.tradeId, price: entry.price };
      }
      if (rejected) {
        const bidResponse = marketTaskBuyResponse(reply);
        const reason = bidResponse.category === 'offer-rejected'
          && reply.error?.code !== undefined && reply.error.code === root.UtasErrorCode.PERMISSION_DENIED
          ? 'FC27_BUY_LISTING_UNAVAILABLE' : 'FC27_BUY_REJECTED';
        if (reason === 'FC27_BUY_LISTING_UNAVAILABLE' && !bidResponse.stop) rememberRejected(entry);
        return { status: 'rejected', ...responseCodes(reply), reason };
      }
      return { status: 'unknown' };
    },
    async locate(entry, { allowAbsent = false } = {}) {
      assertAccount();
      if (confirmedMoves.has(entry.itemId)) return 'club';
      club ??= await createFc27ClubReadTransport(root);
      const matches = await club.readPage({ start: 0, count: 250, definitionIds: [entry.definitionId] });
      const found = matches.find(item => item.id === entry.itemId && item.definitionId === entry.definitionId);
      if (found) return 'club';
      root.repositories.Item.setDirty(root.ItemPile.PURCHASED);
      const reply = await observe(() => service.requestUnassignedItems());
      if (reply?.success !== true || reply.status !== 200 || !Array.isArray(reply.response?.items)) fail('FC27_BUY_RECEIPT_UNCONFIRMED');
      const items = reply.response.items.filter(item => item.id === entry.itemId && item.definitionId === entry.definitionId);
      // Absence is useful for historical, already-confirmed Gallery purchases.
      // It is never proof of a lost bid or move, and a full/ambiguous read stays
      // unknown. Legacy Puzzle callers retain the original unknown contract.
      if (!items.length && matches.length < 250 && allowAbsent) return 'absent';
      if (items.length !== 1) return 'unknown';
      auctions.set(entry.tradeId, items[0]); return 'purchased';
    },
    async collectionState(definitionId) {
      return typeof collectionState === 'function' ? collectionState(definitionId) : false;
    },
    async confirmCollection(definitionIds) {
      return typeof confirmCollection === 'function' ? confirmCollection(definitionIds) : { status: 'pending', definitionIds };
    },
    async move(entry) {
      writable();
      const item = auctions.get(entry.tradeId);
      if (!item || item.id !== entry.itemId || item.definitionId !== entry.definitionId) fail('FC27_BUY_MOVE_UNCONFIRMED');
      let reply;
      try { reply = await runFc27MarketRequest(root,'move',async()=>{await verifyCurrent(currentRecord);writable();},mark=>observe(() => {mark();return service.move(item, root.ItemPile.CLUB);}, true),{exactDispatch:true}); }
      catch(error){if(error.notSent===true&&/^FC27_MARKET_TRAFFIC_/.test(error.message))return {status:'rejected',reason:error.message};throw error;}
      diagnostic('move', { definitionId: entry.definitionId, ...responseCodes(reply) });
      if (reply?.success === false) return { status: 'rejected', reason: 'FC27_BUY_MOVE_REJECTED', ...responseCodes(reply) };
      if (reply?.success !== true || !Array.isArray(reply.data?.itemIds) || !reply.data.itemIds.includes(entry.itemId)
          || item.pile !== root.ItemPile.CLUB) fail('FC27_BUY_MOVE_UNCONFIRMED');
      confirmedMoves.add(entry.itemId);
    },
    async save(record, beforeDispatch) {
      await verifyCurrent(record);
      if (isFc27TotwConceptDraft(record.base)) {
        const acquired = record.entries.filter(entry => entry.state === 'club');
        if (acquired.length < 1 || acquired.length > record.base.purchaseCount) fail('FC27_BUY_MATERIAL_UNVERIFIED');
        const observedAt = await checkTotwMaterials(record, acquired);
        return (await legacyProvider()).save(record, async () => {
          await verifyCurrent(record);
          if (now() - observedAt > 15000) fail('FC27_BUY_MATERIAL_UNVERIFIED');
          await beforeDispatch();
        });
      }
      // FSU relies on Item.move's native concept replacement, never another
      // squad GET/PUT. Old save-pending journals alone use the legacy reader.
      if (record.base.kind !== 'native-concept-purchase') await (await legacyProvider()).save(record, beforeDispatch);
      else {
        const slots = readFc27PurchasePageSlots(root, record.target, record);
        return { applied: record.entries.filter(entry => entry.state === 'club' && slots[entry.slot]?.id === entry.itemId
          && slots[entry.slot]?.concept === false) };
      }
    },
    async recoverSave(record) {
      if (isFc27TotwConceptDraft(record.base)) {
        await verifyCurrent(record);
        const acquired = record.entries.filter(entry => entry.state === 'club');
        if (acquired.length < 1 || acquired.length > record.base.purchaseCount) fail('FC27_BUY_MATERIAL_UNVERIFIED');
        await checkTotwMaterials(record, acquired);
      }
      await (await legacyProvider()).recoverSave(record);
    },
    afterPlayer: () => wait(0.5, 1),
    cancel() { closed = true; provider?.cancel(); },
  });
}

function responseCodes(reply) {
  return { httpStatus: Number.isSafeInteger(reply?.status) ? reply.status : null,
    errorCode: Number.isSafeInteger(reply?.error?.code) ? reply.error.code : null };
}
