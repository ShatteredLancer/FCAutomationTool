import { expect, it, vi } from 'vitest';
import { streamlinedRuntime } from '../helpers/fc27-streamlined-runtime.js';
import { readFc27StreamlinedInputs } from '../../src/adapters/ea/fc27-streamlined-read.js';
import { createFc27StreamlinedMaterializer } from '../../src/adapters/ea/fc27-streamlined-materialize.js';
import { createFc27StreamlinedProvider } from '../../src/adapters/ea/fc27-streamlined-provider.js';
import { FC27_BUY_SERVICE_METHODS } from '../../src/adapters/ea/fc27-puzzle-buy.js';
import { readStreamlinedExternalRows, planStreamlinedExternalSelection } from '../../src/streamlined/external-selection.js';
import { createStreamlinedPlan } from '../../src/streamlined/plan.js';
import { createStreamlinedJournal } from '../../src/streamlined/journal.js';
import { createStreamlinedTransaction } from '../../src/streamlined/transaction.js';
import expiredTransfer from '../fixtures/fc27-streamlined-expired-transfer-2026-10-24.json';
import { safeItem } from '../helpers/streamlined.js';
import { streamlinedProgress } from '../../src/streamlined/contract.js';
import { normalizeStreamlinedContributionReply } from '../../src/streamlined/contribution.js';
import { nativeMoveHarness } from '../helpers/fc27-native-move.js';

// Real selection -> splitter -> transaction -> provider -> materializer -> fresh
// validator/reconciler. Only native network responses and the shared lock are synthetic.
function fixture({ expired = false, reviewedNative = false, targetScore = 100, keys = ['item:901', 'item:902'] } = {}) {
  const f = streamlinedRuntime({ targetScore }), memory = new Map(), events = [];
  Object.assign(f.root.AuctionTradeStateEnum, expiredTransfer.enums);
  let clock = 1000;
  const club = f.root.repositories.Item.club.items._collection;
  const transfer = [{ ...club[1], id: 901, pile: 5, utasPile: 5, duplicateId: 1,
    isDuplicate() { return this.duplicateId > 0; },
    ...(expired ? structuredClone(expiredTransfer.item) : {}) }];
  const unassigned = [{ ...club[1], id: 902, pile: 1, utasPile: 1, duplicateId: 1,
    isDuplicate() { return this.duplicateId > 0; } }];
  f.root.repositories.Item.getTransferItems = () => transfer;
  f.root.repositories.Item.getUnassignedItems = () => unassigned;
  const storage = { get: (key, fallback) => structuredClone(memory.get(key) ?? fallback),
    set: (key, value) => memory.set(key, structuredClone(value)) };
  const journal = createStreamlinedJournal({ ...storage, now: () => clock });
  const move = vi.fn((source, pile) => ({ observe(_owner, callback) {
    const record = [...memory.values()].find(row => row?.batches);
    expect(record.batches.filter(row => row.state === 'confirmed')).toHaveLength(source.id === 901 ? 1 : 2);
    expect(f.state.players.some(item => item.resourceId === source.definitionId)).toBe(false);
    expect(pile).toBe(7); events.push(`move:${source.id}`);
    const list = source.id === 901 ? transfer : unassigned;
    list.splice(list.indexOf(source), 1); club[source.id] = { ...source, pile: 7, utasPile: 7 };
    f.state.players.push({ id: source.id, resourceId: source.definitionId });
    callback(this, { success: true, data: { itemIds: [source.id] } });
  }, unobserve() {} }));
  let native;
  if (reviewedNative) {
    native = nativeMoveHarness({ onMove: (items, pile) => {
      expect(pile).toBe(7);
      for (const source of items) {
        expect(f.state.players.some(item => item.resourceId === source.definitionId)).toBe(false);
        events.push(`move:${source.id}`);
      }
    }, onAdd: source => {
      const list = source.id === 901 ? transfer : unassigned;
      list.splice(list.indexOf(source), 1); club[source.id] = source;
      f.state.players.push({ id: source.id, resourceId: source.definitionId });
    } });
    [...transfer, ...unassigned].forEach(native.decorate);
    move.mockImplementation((...args) => native.service.move(...args));
  }
  class Service { move(...args) { return move(...args); } }
  f.root.services.Item = new Service();
  const digest = f.root.crypto.subtle.digest;
  f.root.crypto.subtle.digest = async (algorithm, bytes) => new TextDecoder().decode(bytes).replace(/\r\n/g, '\n')
    === String(Service.prototype.move).replace(/\r\n/g, '\n')
    ? Uint8Array.from(Buffer.from(FC27_BUY_SERVICE_METHODS.find(([name]) => name === 'move')[1], 'hex')).buffer
    : digest(algorithm, bytes);
  const input = readFc27StreamlinedInputs(f.root, { sources: ['club', 'transfer', 'unassigned'] });
  const snapshot = readStreamlinedExternalRows(input);
  const result = planStreamlinedExternalSelection(snapshot, keys);
  const plan = createStreamlinedPlan({ context: input.context, challenge: input.challenge, policy: input.policy,
    result, objective: 'inventory-first' });
  f.replies.rows[0].submittedScore = 0;
  const state = { retainConsumed: false };
  const consume = ids => { f.state.players = f.state.players.filter(item => !ids.includes(item.id));
    for (const id of ids) delete club[id]; };
  const request = vi.fn(async (_action, target, beforeDispatch) => {
    await beforeDispatch(); events.push(`contribute:${target.itemIds.join(',')}`);
    if (!state.retainConsumed) consume(target.itemIds);
    f.replies.rows[0].submittedScore += target.itemIds.length * 20;
    return { success: true, status: 200, response: { setId: 31, challengeId: 61,
      submittedScore: f.replies.rows[0].submittedScore } };
  });
  const provider = createFc27StreamlinedProvider(f.root, { journal, canWrite: () => true, now: () => clock,
    materializationStorage: storage, createTransport: async () => ({ request }),
    createMaterializer: (root, options) => createFc27StreamlinedMaterializer(root, { ...options,
      createTransport: async () => ({ readPage: async ({ definitionIds }) => {
        const rows = f.state.players.filter(item => definitionIds.includes(item.resourceId))
          .map(item => ({ ...root.factories.Item.createItem(item), pile: 7, utasPile: 7 }));
        return rows.map(item => ({ id: item.id, definitionId: item.definitionId, pile: 'club' }));
      } }) }) });
  const createTransaction = () => createStreamlinedTransaction({ adapter: provider, journal,
    lock: { acquire: async () => () => {} }, now: () => clock });
  const approval = { approved: true, fingerprint: plan.fingerprint, batchIndices: plan.batches.map((_, index) => index), allowPartial: true };
  const onProgress = event => { if (event.phase === 'confirmed') { events.push(`confirmed:${event.index}`); clock += 4000; } };
  return { ...f, state, events, move, request, plan, journal, createTransaction, approval, consume, onProgress, native };
}

it('moves the last selected duplicate through the captured EA move body and leaves it in Club', async () => {
  const f = fixture({ expired: true, reviewedNative: true });
  const tx = f.createTransaction();
  expect(await tx.execute(f.plan, f.approval, { onProgress: f.onProgress })).toMatchObject({ status: 'partial', record: { submittedScore: 40 } });
  expect(f.events).toEqual(['contribute:1', 'confirmed:0', 'move:901', 'contribute:901', 'confirmed:1',
    'move:902']);
  expect(f.native.service.requestItemsById).not.toHaveBeenCalled();
  await tx.execute(f.plan, f.approval);
  expect(f.native.service.itemDao.move).toHaveBeenCalledTimes(2);
  expect(f.request).toHaveBeenCalledTimes(2);
});

it.each([100, 20])('selecting one Transfer bronze awards exactly 20 and retains that physical card (target %i)', async targetScore => {
  const f = fixture({ keys: ['item:901'], targetScore });
  const tx = f.createTransaction();
  const result = await tx.execute(f.plan, f.approval, { onProgress: f.onProgress });
  expect(result).toMatchObject({ status: targetScore === 20 ? 'completed' : 'partial', record: { submittedScore: 20 } });
  expect(f.events).toEqual(['contribute:1', 'confirmed:0', 'move:901']);
  expect(f.root.repositories.Item.club.items._collection[901]).toBeDefined();
  await f.createTransaction().execute(f.plan, f.approval);
  expect(f.request).toHaveBeenCalledTimes(1); expect(f.move).toHaveBeenCalledTimes(1);
});

it('does not consume the Club copy if the selected replacement disappears before dispatch', async () => {
  const f = fixture({ keys: ['item:901'] });
  f.root.repositories.Item.getTransferItems = () => [];
  const result = await f.createTransaction().execute(f.plan, f.approval);
  expect(result.reason).toBe('FC27_STREAMLINED_MATERIALIZE_SOURCE_MISSING');
  expect(f.request).not.toHaveBeenCalled(); expect(f.move).not.toHaveBeenCalled();
});

it.each([false, true])('independently confirms Club before each external duplicate (expired Transfer: %s)', async expired => {
  const f = fixture({ expired });
  expect(f.plan.batches.map(batch => batch.map(item => item.id))).toEqual([[1], [901]]);
  expect(f.events).toEqual([]);
  const tx = f.createTransaction();
  const result = await tx.execute(f.plan, f.approval, { onProgress: f.onProgress });
  expect(result, JSON.stringify({result, events:f.events})).toMatchObject({ status: 'partial', record: { submittedScore: 40 } });
  expect(result.record.batches.map(row => row.state)).toEqual(['confirmed', 'confirmed']);
  expect(f.events).toEqual(['contribute:1', 'confirmed:0', 'move:901', 'contribute:901', 'confirmed:1',
    'move:902']);
  await tx.execute(f.plan, f.approval);
  expect(f.move).toHaveBeenCalledTimes(2); expect(f.request).toHaveBeenCalledTimes(2);
});

it.each(['club', 'storage', 'transfer', 'unassigned'])('after explicit old %s retirement still confirms Club before Transfer and Unassigned, without replaying old work', async pile => {
  const f = fixture({ expired: true });
  const challenge = { ...f.plan.challenge, id: 62, setId: 32, targetScore: 5500, remainingScore: 5500 };
  const items = [safeItem({ id: 501, definitionId: 600, points: 3860 }), safeItem({ id: 502, definitionId: 601, points: 1640, pile })];
  const plan = createStreamlinedPlan({ context: f.plan.context, challenge, policy: f.plan.policy,
    result: { status: 'ready', items, batches: items.map(item => [item]), score: 5500,
      progress: streamlinedProgress(challenge, 5500), purchaseCost: 0, materialValue: 400, searchComplete: true } });
  const record = await f.journal.begin(plan);
  Object.assign(record.batches[0], { state: 'confirmed', startingScore: 0,
    receipt: normalizeStreamlinedContributionReply({ success: true, status: 200, response: {
      challengeId: 62, setId: 32, submittedScore: 3860,
    } }, { challengeId: 62, setId: 32, previousScore: 0, itemIds: [501] }) });
  record.submittedScore = 3860;
  const saved = await f.journal.write(plan.context, record, record.revision);
  const tx = f.createTransaction();
  expect(await tx.execute(f.plan, f.approval)).toMatchObject({ status: 'blocked',
    reason: 'FC27_STREAMLINED_OTHER_TARGET_RECOVERY_REQUIRED', recovery: { currentScore: 3860, targetScore: 5500 } });
  expect(f.events).toEqual([]);
  await f.journal.retire(saved);
  expect((await tx.execute(f.plan, f.approval, { onProgress: f.onProgress })).status).toBe('partial');
  expect(f.events).toEqual(['contribute:1', 'confirmed:0', 'move:901', 'contribute:901', 'confirmed:1',
    'move:902']);
});

it('stops after the confirmed prerequisite and resumes without replaying it or moving ahead of readback', async () => {
  const f = fixture(), tx = f.createTransaction();
  const result = await tx.execute(f.plan, f.approval, { onProgress: event => {
    f.onProgress(event); if (event.phase === 'confirmed' && event.index === 0) tx.stop();
  } });
  expect(result.status).toBe('stopped'); expect(f.move).not.toHaveBeenCalled();
  const resumed = f.createTransaction();
  expect((await resumed.recover(f.plan.context)).status).toBe('observed');
  expect(f.request).toHaveBeenCalledTimes(1); expect(f.move).not.toHaveBeenCalled();
  expect(await resumed.execute(f.plan, f.approval, { onProgress: f.onProgress })).toMatchObject({ status: 'partial', record: { submittedScore: 40 } });
  expect(f.events.filter(event => event === 'contribute:1')).toHaveLength(1);
});

it('retains an unverified prerequisite receipt and never moves its duplicate until read-only recovery confirms consumption', async () => {
  const f = fixture(); f.state.retainConsumed = true;
  const tx = f.createTransaction(), failed = await tx.execute(f.plan, f.approval);
  expect(failed.status).toBe('recovery-required'); expect(failed.record.batches[0].state).toBe('unknown');
  expect(failed.record.batches[0].receipt.status).toBe('accepted');
  expect((await tx.execute(f.plan, f.approval)).reason).toBe('FC27_STREAMLINED_RECOVERY_REQUIRED');
  expect((await tx.recover(f.plan.context)).status).toBe('recovery-required');
  expect(f.move).not.toHaveBeenCalled(); expect(f.request).toHaveBeenCalledTimes(1);
  f.consume([1]); f.state.retainConsumed = false;
  expect((await tx.recover(f.plan.context)).status).toBe('recovered');
  expect(f.move).not.toHaveBeenCalled(); expect(f.request).toHaveBeenCalledTimes(1);
  expect(await tx.execute(f.plan, f.approval, { onProgress: f.onProgress })).toMatchObject({ status: 'partial', record: { submittedScore: 40 } });
  expect(f.request).toHaveBeenCalledTimes(2);
});

it('returns confirmed progress after a later move rejection and resumes without replaying the prerequisite', async () => {
  const f = fixture();
  f.move.mockImplementationOnce(() => ({ observe(_owner, callback) {
    callback(this, { success: false, status: 409, error: { code: 461 } });
  }, unobserve() {} }));
  const tx = f.createTransaction();
  const result = await tx.execute(f.plan, f.approval, { onProgress: f.onProgress });
  expect(result).toMatchObject({ status: 'blocked', reason: 'FC27_STREAMLINED_MATERIALIZE_MOVE_REJECTED',
    httpStatus: 409, localReason: 'FC27_NATIVE_ERROR_461', record: { submittedScore: 20 } });
  expect(result.record.batches.map(row => row.state)).toEqual(['confirmed', 'waiting']);
  expect(f.request).toHaveBeenCalledTimes(1);
  expect(await tx.recover(f.plan.context)).toMatchObject({ status: 'observed', record: { submittedScore: 20 } });
  expect(f.move).toHaveBeenCalledTimes(1);
  expect(await tx.execute(f.plan, f.approval, { onProgress: f.onProgress })).toMatchObject({ status: 'partial', record: { submittedScore: 40 } });
  expect(f.events.filter(row => row === 'contribute:1')).toHaveLength(1);
});
