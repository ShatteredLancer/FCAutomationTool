import { createEaInventoryAdapter } from './inventory.js';
import { isFc27PlayerItem } from './fc27-local-read.js';
import { createFc27TransactionTransport, verifyFc27Methods } from './fc27-transaction-transport.js';
import { projectFc27OwnedPackCount } from './fc27-traditional-provider.js';
import { createFc27StreamlinedStorageReader } from './fc27-streamlined-storage-read.js';
import { observeFc27TrafficResult } from './fc27-market-traffic-runtime.js';
import { runFc27MarketRequest } from './fc27-market-traffic.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';

const positive = n => Number.isSafeInteger(n) && n>0;
const fail = reason => { throw Error(reason); };
const sameIds = (a,b) => Array.isArray(a) && a.length===b.length && new Set(a).size===a.length && b.every(id=>a.includes(id));

// FC27 StoreDAO.openPack calls getPack with null currency. Only use the
// owned-pack POST in our single-dispatch transport. No store purchase, pick,
// discard, swap, transfer or move of a pre-existing Unassigned item.
export const DAILY_REWARD_METHODS = [
  ['methods.open','aff7a2e8c23b14408a3b0a19899e5023970e39b10870f0361597eea904eddd82'],
  ['methods.get','0454261f609938673f5d3ae7ae9689ac6bed77f7e44968ec771946c70bc0002b'],
  ['methods.unassigned','546a13ef7c2564136529b75ec6601e7e9df6820421a9ddd45b062bc29e22a769'],
  ['methods.read','648f36f489ea401998be8f78eb44a43fe5701d16e1d546e3078a74ca6b4bbe24'],
  ['methods.move','d756ff4194c9bfb7df9e0ddf181d532732604a0696895bd09a8da323fb5369ad'],
];
async function rewardRuntime(root,check) {
  const service = root.services.Item, store = root.services.Store?.storeDao;
  const getMethods = () => ({open:store?.openPack,get:store?.getPack,unassigned:service?.requestUnassignedItems,
    read:service?.itemDao?.getUnassignedPile,move:Object.getPrototypeOf(service)?.move});
  const methods = getMethods();
  const verify = await verifyFc27Methods({methods,crypto:root.crypto},DAILY_REWARD_METHODS);
  const repo = root.repositories.Item;
  const assert = () => {
    check(); verify();
    const current = getMethods();
    if (root.services.Item!==service || root.services.Store?.storeDao!==store || root.repositories.Item!==repo
        || Object.keys(methods).some(k=>current[k]!==methods[k]) || root.ItemPile.PURCHASED!==6
        || root.ItemPile.CLUB!==7 || root.ItemPile.STORAGE!==10 || typeof root.events?.markClubCacheDirty!=='function'
        || typeof root.repositories.Store?.setDirty!=='function') fail('FC27_TRANSACTION_RUNTIME_CHANGED');
  };
  assert();
  return {assert,service,move:methods.move,inventory:createEaInventoryAdapter(root)};
}

async function settlePlayers(root, data, {assert,service,move,inventory}) {
  const ids = data.map(d=>d?.id);
  if (ids.length>100 || !ids.every(positive) || !sameIds(ids,ids)
      || data.some(d=>!positive(d.resourceId) || d.itemType && d.itemType!=='player')) fail('ROUTINE_REWARD_ITEMS');
  assert();
  const reset = await inventory.invalidateUnassigned();
  assert();
  if (!reset.invalidated || reset.actions.some(a=>a.available && !a.succeeded)
      || !reset.actions.find(a=>a.id==='repository-set-dirty')?.succeeded) fail('ROUTINE_REWARD_ITEMS');
  const response = await observeFc27TrafficResult(inventory.requestUnassigned());
  assert();
  const live = inventory.readPile('unassigned'), rows = response?.response?.items;
  if (response?.success!==true || response.status!==200 || !Array.isArray(rows)
      || !sameIds(rows.map(i=>i.id),ids) || !sameIds(live.map(i=>i.id),ids)) fail('ROUTINE_REWARD_ITEMS');
  const club = inventory.readPile('club');
  const incoming = [], duplicates = [];
  for (const item of live) {
    const ref = data.find(d=>d.id===item.id);
    if (!isFc27PlayerItem(item) || item.definitionId!==ref.resourceId || item.pile!==6
        || !rows.some(i=>i.id===item.id && i.definitionId===item.definitionId)
        || club.some(c=>c.id===item.id) || typeof item.isDuplicate!=='function') fail('ROUTINE_REWARD_ITEMS');
    const owned = club.find(c=>c.definitionId===item.definitionId);
    if (owned || item.isDuplicate() || item.duplicateId>0) {
      if (!owned || owned.id!==item.duplicateId || item.tradable!==false || item.isStorable?.()!==true)
        fail('ROUTINE_REWARD_DUPLICATE');
      duplicates.push(item);
    } else {
      if (incoming.some(c=>c.definitionId===item.definitionId)) fail('ROUTINE_REWARD_DUPLICATE');
      incoming.push(item);
    }
  }
  let storage;
  if (duplicates.length) {
    storage = await createFc27StreamlinedStorageReader(root);
    assert();
    const before = await storage.read();
    const max = inventory.capacity('storage').max;
    if (!positive(max) || before.length+duplicates.length>max || before.some(c=>ids.includes(c.id)))
      fail('ROUTINE_REWARD_DUPLICATE');
  }
  for (const [items,pile] of [[incoming,7],[duplicates,10]]) {
    if (!items.length) continue;
    const intended = items.map(i=>i.id);
    const guard = () => {
      assert();
      if (items.some((item,i)=>item.id!==intended[i] || item.pile!==6
          || item.definitionId!==data.find(d=>d.id===item.id)?.resourceId
          || !inventory.readPile('unassigned').includes(item)
          || pile===7 && (item.isDuplicate()!==false || item.duplicateId>0)
          || pile===10 && (item.tradable!==false || item.isStorable?.()!==true))) fail('ROUTINE_REWARD_ITEMS');
    };
    guard();
    const reply = await runFc27MarketRequest(root,'move',guard,mark=>{
      guard(); mark();
      return observeFc27TrafficResult(move.call(service,items,pile,true));
    },{exactDispatch:true});
    assert();
    if (reply?.success!==true || !sameIds(reply.data?.itemIds,intended) || items.some(i=>i.pile!==pile))
      fail('ROUTINE_REWARD_ITEMS');
  }
  const stored = storage ? await storage.read() : [];
  assert();
  const after = inventory.readPile('club');
  const found = (rows,c)=>rows.some(i=>i.id===c.id && i.definitionId===c.definitionId);
  if (incoming.some(c=>!found(after,c)) || duplicates.some(c=>!found(stored,c))
      || inventory.readPile('unassigned').length) fail('ROUTINE_REWARD_ITEMS');
  if (incoming.length) {
    const clubReader = await createFc27ClubReadTransport(root);
    assert();
    for (let i=0;i<incoming.length;i+=50) {
      const part = incoming.slice(i,i+50);
      const fresh = await clubReader.readPage({start:0,count:250,definitionIds:part.map(c=>c.definitionId)});
      assert();
      if (part.some(c=>!found(fresh,c))) fail('ROUTINE_REWARD_ITEMS');
    }
  }
}

export async function openDailyReward(root, pack, check) {
  let transport, dispatched = false, opened = false;
  try {
    if (!positive(pack.id) || !positive(pack.quantity) || pack.mixed!==false || typeof pack.tradable!=='boolean')
      fail('ROUTINE_REWARD_MIXED');
    const runtime = await rewardRuntime(root,check);
    const {assert} = runtime;
    transport = await createFc27TransactionTransport(root,{dailyReward:Object.freeze({id:pack.id,tradable:pack.tradable}),
      canWrite:()=>{assert();return true;}});
    const read = async action => {
      assert();
      const result = await transport.request(action);
      assert();
      if (result?.success!==true || result.status!==200) fail('ROUTINE_PACK_READ');
      return result.response;
    };
    const clear = async () => {
      const items = (await read('unassigned'))?.itemData;
      if (!Array.isArray(items) || items.length) fail('FC27_UNASSIGNED_NOT_CLEAR');
    };
    const count = async () => projectFc27OwnedPackCount(root,await read('packs'),{value:pack.id,tradable:pack.tradable});
    await clear();
    if (await count()!==pack.quantity) fail('ROUTINE_REWARD_MIXED');
    assert();
    dispatched = true;
    const reply = await transport.request('daily-reward');
    // Even a failing outer DTO can carry an irrevocable item receipt.
    const items = reply?.response?.itemList ?? reply?.response?.itemData;
    opened = Array.isArray(items) && items.length>0;
    root.repositories.Store.setDirty();
    root.events.markClubCacheDirty('FC27 daily reward');
    if (!opened) fail('ROUTINE_PACK_UNKNOWN');
    if (await count()!==pack.quantity-1) fail('ROUTINE_PACK_UNKNOWN');
    await settlePlayers(root,items,runtime);
    await clear();
    if (reply.success!==true || reply.status!==200) fail('ROUTINE_PACK_WARNING');
    return {status:'settled',opened:true,uncertain:false};
  } catch (error) {
    return {status:'blocked',opened,uncertain:dispatched && !opened,
      reason: /^ROUTINE_|^FC27_/.test(error.message) ? error.message :
        opened ? 'ROUTINE_REWARD_ITEMS' : dispatched ? 'ROUTINE_PACK_UNKNOWN' : 'ROUTINE_PACK_READ'};
  } finally { transport?.cancel(); }
}
