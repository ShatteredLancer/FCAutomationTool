import { fail, integer } from '../../streamlined/contract.js';
import { createFc27ClubReadTransport } from './fc27-club-read.js';
import { fc27TrafficRuntime, observeFc27TrafficResult } from './fc27-market-traffic-runtime.js';

// The Transfer tab need not have opened in this session. Read it before
// projecting its repository; a failed refresh is not an empty inventory.
export async function refreshFc27StreamlinedTransfer(root, check) {
  check();
  let reply;
  try {
    const service = fc27TrafficRuntime(root)?.services?.Item;
    reply = await observeFc27TrafficResult(service?.requestTransferItems?.());
  } catch { fail('TRANSFER_READ_UNVERIFIED'); }
  check();
  if (reply?.success !== true) fail('TRANSFER_READ_UNVERIFIED');
}

export async function readFc27StreamlinedTransferClubConflicts(root, ids, check,
  { createTransport = createFc27ClubReadTransport, onProgress = () => {} } = {}) {
  check();
  if (!Array.isArray(ids) || ids.length > 20000 || ids.some(id => !integer(id, 1)) || new Set(ids).size !== ids.length) {
    fail('TRANSFER_CLUB_READ_UNVERIFIED');
  }
  if (!ids.length) return [];
  const transport = await createTransport(root, { nativeReauth: true }), conflicts = [];
  for (const [index, definitionId] of ids.entries()) {
    // An omitted version in a multi-ID response does not prove Club absence.
    // Do not rely on the filtered stock pool or the Transfer duplicate flag.
    const seen = new Set();
    for (let start = 0; ; start += 250) {
      check();
      if (start >= 20000) fail('TRANSFER_CLUB_READ_UNVERIFIED');
      const rows = await transport.readPage({ start, count: 250, definitionIds: [definitionId] });
      check();
      if (!Array.isArray(rows) || rows.length > 250) fail('TRANSFER_CLUB_READ_UNVERIFIED');
      for (const row of rows) {
        if (!integer(row?.id, 1) || !integer(row.definitionId, 1) || row.pile !== 'club' || seen.has(row.id)) {
          fail('TRANSFER_CLUB_READ_UNVERIFIED');
        }
        seen.add(row.id);
      }
      if (rows.some(row => row.definitionId === definitionId)) { conflicts.push(definitionId); break; }
      if (rows.length < 250) break;
    }
    onProgress(index + 1, ids.length);
  }
  return conflicts;
}
