import { expect, it, vi } from 'vitest';
import { streamlinedRuntime } from '../helpers/fc27-streamlined-runtime.js';
import { createStreamlinedJournal } from '../../src/streamlined/journal.js';
import { createStreamlinedPurchaseJournal } from '../../src/streamlined/purchase-journal.js';
import { createStreamlinedPlan } from '../../src/streamlined/plan.js';
import { planStreamlinedExternalSelection } from '../../src/streamlined/external-selection.js';
import { createFc27StreamlinedPageMaintenance } from '../../src/adapters/ea/fc27-streamlined-page.js';
import { createFc27StreamlinedReconciler } from '../../src/adapters/ea/fc27-streamlined-reconciliation.js';
import { createStreamlinedTransaction } from '../../src/streamlined/transaction.js';
import { createFc27StreamlinedExecution } from '../../src/adapters/browser/fc27-streamlined-execution.js';
import { createFc27StreamlinedSession } from '../../src/adapters/browser/fc27-streamlined-session.js';
import { projectFc27StreamlinedChallenge, locateFc27StreamlinedPage } from '../../src/adapters/ea/fc27-streamlined-read.js';

const now = () => 1000;
const lockManager = { request: async (name, options, task) => task({ name, mode: options.mode }) };

// A synthetic 275/375 replay. The observed diagnostic did not identify which
// page counter differed, so vary them separately, never as proof of EA values.
async function fixture({ pending = true, receipt = true } = {}) {
  const f = streamlinedRuntime({ targetScore: 5000, endTime: 50000 });
  const { root, input: { context, policy } } = f;
  Object.assign(f.challenge, { id: 375, setId: 275, submittedScore: 3140 });
  Object.assign(f.set, { id: 275, totalSubmittedScore: 0 });
  Object.assign(f.replies.rows[0], { id: 375, setId: 275, submittedScore: 4370 });
  const inspect = () => ({ context, challenge: projectFc27StreamlinedChallenge(locateFc27StreamlinedPage(root), context) });
  const { challenge } = inspect();
  const rows = f.selected.slice(0, 3).map((v, i) => ({ selectable: true, prerequisite: { ...v, points: 410 },
    item: { ...v, points: 410, id: 301 + i, key: 'item:' + (301 + i), pile: 'transfer', executionPile: 'club' } }));
  const result = planStreamlinedExternalSelection({ rows, challenge, status: 'observed' }, rows.map(row => row.item.key));
  const plan = createStreamlinedPlan({ context, challenge, policy, result, objective: 'inventory-first' });
  const memory = new Map(), get = (k, v = null) => memory.has(k) ? structuredClone(memory.get(k)) : v;
  const set = (k, v) => memory.set(k, structuredClone(v));
  const journal = createStreamlinedJournal({ get, set, now });
  const accepted = { schema: 1, status: 'accepted', code: 200, transportWarning: false, setId: 275, challengeId: 375,
    itemIds: plan.items.map(a => a.id), submittedScore: 4370, challengeCompleted: false, challengeAwardCount: 0,
    setAwardCount: 0, objectiveUpdatesPresent: false, rewardConfirmed: false };
  const players = f.state.players;
  if (pending) {
    const rec = await journal.begin(plan);
    Object.assign(rec.batches[0], { state: 'unknown', startingScore: 3140, ...(receipt ? { receipt: accepted } : {}) });
    await journal.write(context, rec, rec.revision);
    f.state.players = [];
  }
  const reconciler = createFc27StreamlinedReconciler(root, { now });
  const maintenance = await createFc27StreamlinedPageMaintenance(root, { now });
  const contribute = vi.fn(async () => { f.state.players = []; return accepted; });
  const replaceConsumed = vi.fn(async record => {
    expect((await journal.read(context)).submittedScore).toBe(record.submittedScore);
  });
  const tx = createStreamlinedTransaction({ now, journal, lock: { acquire: async () => () => {} }, adapter: {
    capabilities: { contributionVerified: true }, verify: async () => true, contribute, replaceConsumed,
    reconcile: reconciler.reconcile, finalize: maintenance.apply,
  } });
  const options = { context, now, get, set, lockManager };
  const session = createFc27StreamlinedSession({ inspect, get, set,
    readInputs: () => ({ ...f.input, ...inspect(), inventory: f.input.inventory.slice(3), assertCurrent() {} }),
    createCancellation: () => createFc27StreamlinedExecution(root, { ...options, localOnly: true }),
    createExecution: () => createFc27StreamlinedExecution(root, { ...options, canWrite: () => true }) });
  const other = () => {
    Object.assign(f.challenge, { id: 395, setId: 285, submittedScore: 100, scoreRequirement: 75000 });
    Object.assign(f.set, { id: 285, totalSubmittedScore: 100 });
  };
  return { ...f, plan, journal, context, players, tx, memory, session, contribute, replaceConsumed, other, inspect,
    guard: createStreamlinedPurchaseJournal({ get, set }) };
}

it.each(['aggregate', 'missing-count', 'stale-count'])('settles once despite stale page %s, then replaces only after checkpoint', async kind => {
  const f = await fixture({ pending: false });
  if (kind !== 'aggregate') {
    f.set.totalSubmittedScore = 3140;
    f.replies.rows[0].timesCompleted = kind === 'missing-count' ? null : 1;
  }
  const outcome = await f.tx.execute(f.plan, { approved: true, fingerprint: f.plan.fingerprint, batchIndices: [0], allowPartial: true });
  expect(outcome).toMatchObject({ status: 'partial', record: { submittedScore: 4370,
    batches: [{ state: 'confirmed', replacementsConfirmed: true }] } });
  expect(f.inspect().challenge.remainingScore).toBe(630);
  if (kind === 'aggregate') expect(f.set.totalSubmittedScore).toBe(0);
  if (kind === 'missing-count') expect(f.challenge.timesCompleted).toBe(0);
  for (const item of f.plan.items) expect(f.root.repositories.Item.club.items._collection[item.id]).toBeUndefined();
  expect((await f.tx.recover(f.context)).status).toBe('observed');
  expect(f.contribute).toHaveBeenCalledOnce();
  expect(f.replaceConsumed).toHaveBeenCalledOnce();
});

it('recovers the old partial receipt and offers to end only unexecuted replacement work on the same child', async () => {
  const f = await fixture();
  f.set.endTime++;
  const outcome = await f.session.recover();
  expect(outcome).toMatchObject({ status: 'recovered', historyAction: { canArchive: true, kind: 'contribution' } });
  expect(f.inspect().challenge.remainingScore).toBe(630);
  expect(await f.session.inspectCancellation()).toMatchObject({ canCancel: true, external: { challengeId: 375 } });
  expect(await f.session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: false });
  expect(await f.journal.read(f.context)).toBeNull();
  expect(f.calls.filter(c => ['contribute', 'move', 'bid'].includes(c.kind))).toEqual([]);
});

it.each([false, true])('checks a displayed pending external receipt on cancel (other child: %s) without replay', async foreign => {
  const f = await fixture();
  if (foreign) f.other();
  else f.challenge.submittedScore = 4370;
  f.set.endTime += 7;
  const page = f.inspect();
  expect(await f.session.inspectCancellation()).toMatchObject({ canCancel: true,
    external: { foreign, setId: 275, challengeId: 375, pendingWriteCount: 1 } });
  expect(f.calls.filter(c => c.kind === 'progress')).toEqual([]);
  expect(await f.session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: false });
  expect(f.inspect()).toEqual(page);
  expect(f.calls.filter(c => c.kind === 'progress')).toEqual([{ kind: 'progress', setId: 275 }]);
  expect(f.calls.filter(c => ['contribute', 'move', 'bid'].includes(c.kind))).toEqual([]);
  expect(await f.journal.read(f.context)).toBeNull();
  expect([...f.memory.keys()].some(key => key.includes(':history:'))).toBe(true);
  expect(await f.session.inspectCancellation()).toMatchObject({ draftOnly: true });
  const result = await f.session.plan({ mode: 'inventory', sources: ['club'] });
  expect(result).toMatchObject({ liveExecutionEnabled: true, plan: { challenge: f.inspect().challenge } });
  const next = await f.journal.begin(result.plan);
  expect(next.batches[0].state).toBe('waiting');
});

it.each(['score', 'present', 'no-receipt', 'cache'])('never releases unknown contribution on %s', async kind => {
  const f = await fixture({ receipt: kind !== 'no-receipt' });
  if (kind === 'score') f.replies.rows[0].submittedScore = 4500;
  if (kind === 'present') f.state.players = f.players;
  if (kind === 'cache') f.root.services.SBC._evictSubmittedItems = () => {};
  const prior = await f.journal.read(f.context);
  await f.session.inspectCancellation();
  expect(await f.session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: true });
  expect(await f.journal.read(f.context)).toEqual(prior);
  expect(f.calls.filter(c => ['contribute', 'move', 'bid'].includes(c.kind))).toEqual([]);
});

it('isolates a foreign score conflict without asserting success or releasing disputed materials', async () => {
  const f = await fixture();
  const original = await f.journal.read(f.context);
  f.other();
  f.replies.rows[0].submittedScore = 4500;
  await f.session.inspectCancellation();
  expect(await f.session.cancelPlan()).toMatchObject({ status: 'cancelled', previewOnly: false, isolated: true });
  expect(await f.journal.read(f.context)).toBeNull();
  expect(await f.journal.isolated(f.context)).toEqual([original]);
  expect(f.inspect().challenge.submittedScore).toBe(100);
  await expect(f.guard.assertAvailable(f.context, f.plan.challenge)).rejects.toThrow('HISTORY_TARGET_UNRESOLVED');
  await expect(f.guard.assertAvailable(f.context, f.inspect().challenge, f.plan.items)).rejects.toThrow('MATERIAL_RESERVED');
  await f.guard.assertAvailable(f.context, f.inspect().challenge, [{ id: 9999 }]);
  expect(await f.guard.reservedIds(f.context)).toEqual(expect.arrayContaining(f.plan.items.map(item => item.id)));
  const result = await f.session.plan({ mode: 'inventory', sources: ['club'] });
  expect(result).toMatchObject({ liveExecutionEnabled: true, plan: { challenge: f.inspect().challenge } });
  expect((await f.journal.begin(result.plan)).plan.challenge.id).toBe(395);
  expect(await f.journal.isolated(f.context)).toEqual([original]);
  expect(f.calls.filter(c => ['contribute', 'move', 'bid', 'removeSbcItems'].includes(c.kind))).toEqual([]);
});

it.each(['present', 'read-failed', 'rules', 'no-receipt'])('never isolates a foreign receipt on %s', async kind => {
  const f = await fixture({ receipt: kind !== 'no-receipt' });
  f.other();
  f.replies.rows[0].submittedScore = 4500;
  if (kind === 'present') f.state.players = f.players;
  if (kind === 'read-failed') f.replies.status = 401;
  if (kind === 'rules') f.replies.rows[0].scoreRequirement = 9999;
  const original = await f.journal.read(f.context);
  await f.session.inspectCancellation();
  expect(await f.session.cancelPlan()).toMatchObject({ previewOnly: true });
  expect(await f.journal.read(f.context)).toEqual(original);
});

it.each(['target', 'revision'])('cannot cancel through a stale %s', async kind => {
  const f = await fixture();
  await f.session.inspectCancellation();
  if (kind === 'target') f.other();
  else {
    const old = await f.journal.read(f.context);
    await f.journal.write(f.context, old, old.revision);
  }
  expect(await f.session.cancelPlan()).toMatchObject({ status: 'blocked' });
  expect((await f.journal.read(f.context)).batches[0].state).toBe('unknown');
  expect(f.calls.filter(c => c.kind === 'progress')).toEqual([]);
});
