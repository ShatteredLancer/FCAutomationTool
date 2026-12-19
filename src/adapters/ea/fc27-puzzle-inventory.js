import { countFc27CachedClubPlayers } from './fc27-local-read.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';

const validPuzzleClubCount = n => Number.isSafeInteger(n) && n >= 0 && n <= 20000;
const failPuzzleInventory = () => { throw Error('FC27_PUZZLE_INVENTORY_RELOAD_FAILED'); };

// FSU owns the actual load. A timeout only abandons this solve; a late load
// must never continue into planning or saving.
async function waitForLoad(promise, check) {
  const deadline = Date.now() + 90000;
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setInterval(() => {
        try {
          check();
          if (Date.now() >= deadline) failPuzzleInventory();
        } catch (error) { reject(error); }
      }, 250);
    })]);
  } finally { clearInterval(timer); }
}

// Only the explicit native fill uses this preflight. Do not turn a passive
// inspection or a recovery of a pending save into an inventory refresh.
export async function ensureFc27PuzzleInventory(root, { check, progress, evidence }) {
  const base = root.info?.base, events = root.events;
  if (base?.initialized !== true || base.year !== 27 && base.year !== '27') return;
  const current = () => {
    check();
    if (root.info?.base !== base || root.events !== events) failPuzzleInventory();
  };
  try {
    current();
    if (base.reloadPlayersPromise) {
      progress({ stage: 'planning', phase: 'inventory-wait' });
      await waitForLoad(base.reloadPlayersPromise, current);
      current();
    }
    const cache = base.clubCache;
    const expected = cache?.expected;
    const incomplete = ['validation-failed', 'validating'].includes(cache?.status);
    // Older FSU builds without count metadata retain their normal readiness
    // gate. Never infer "empty" from a missing expected count.
    if (!incomplete && !validPuzzleClubCount(expected) && typeof events?.reloadPlayers !== 'function') return;
    const count = countFc27CachedClubPlayers(root);
    if (!incomplete && count === expected) return count;
    evidence.inventoryRawClubCount = count;
    if (validPuzzleClubCount(expected)) evidence.requestedCount = expected;
    // Transfers and SBCs can legitimately change a previously verified total.
    // In that case a single fresh count can avoid a full Club reload.
    if (!incomplete && cache?.localDirty === true) {
      evidence.phase = 'inventory-check';
      progress({ stage: 'planning', phase: evidence.phase });
      const reader = await createFc27ClubReadTransport(root);
      current();
      const live = await reader.readCount();
      current();
      if (countFc27CachedClubPlayers(root) === live) {
        evidence.inventoryClubCount = live;
        evidence.status = 'verified';
        return live;
      }
    }
    evidence.phase = 'inventory-reload';
    progress({ stage: 'planning', phase: evidence.phase, inventoryClubCount: count, requestedCount: evidence.requestedCount });
    current();
    if (typeof events?.reloadPlayers !== 'function' || base.reloadPlayersPromise) failPuzzleInventory();
    const ok = await waitForLoad(events.reloadPlayers({ reason: 'puzzle-inventory', forceReset: true, showLoader: false }), current);
    current();
    const after = base.clubCache;
    evidence.inventoryClubCount = countFc27CachedClubPlayers(root);
    if (ok !== true || base.state !== true || after?.status !== 'ready'
        || !validPuzzleClubCount(after.expected) || after.expected !== evidence.inventoryClubCount) failPuzzleInventory();
    evidence.status = 'verified';
    return after.expected;
  } catch (error) {
    evidence.status = 'blocked';
    check();
    if (/^FC27_CLUB_HTTP_\d{3}$/.test(error?.message)) throw error;
    failPuzzleInventory();
  }
}
