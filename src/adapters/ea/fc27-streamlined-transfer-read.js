import { fail } from '../../streamlined/contract.js';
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
