import { ownData } from '../../fc27/prelaunch-contract.js';
import { readFc27Context } from './fc27-local-read.js';
import { locateFc27StreamlinedPage, projectFc27StreamlinedChallenge } from './fc27-streamlined-read.js';
import { verifyFc27Methods } from './fc27-transaction-transport.js';
import { FC27_CLUB_COMPATIBLE_HASHES } from './fc27-club-read.js';
import { createFc27StreamlinedCache } from './fc27-streamlined-cache.js';
import { integer, same, fail, matchesStreamlinedReadback } from '../../streamlined/contract.js';
import { streamlinedResetProof } from '../../streamlined/completion.js';

export const FC27_STREAMLINED_PAGE_METHODS = Object.freeze([
  ['methods.hub', '81e6a860e8929e73fc8cc62db59442b9b45eb8aae900562ac808bd362cc83e80'],
  ['methods.notify', '626035e884aceedbca0ba6ddf853134ffeecaba9414b92a6d7a41a78474063f2'],
]);
// The alias points to the same reviewed EAObservable prototype method. No
// other page-local or transport notification method inherits this list.
export const FC27_STREAMLINED_PAGE_COMPATIBLE_HASHES = Object.freeze({
  'methods.notify': FC27_CLUB_COMPATIBLE_HASHES['EAObservable.prototype.notify'],
});
const setFields = ['totalSubmittedScore', 'challengesCompletedCount', 'timesCompleted'];

// Copy authoritative progress into existing native entities, rather than replay
// _applyOneClickSubmission (which creates rewards and increments counters again).
// Completed cycles require a fresh hub read without claimCompensationRewards.
export async function createFc27StreamlinedPageMaintenance(root, { now = () => Date.now(),
  createCache = createFc27StreamlinedCache } = {}) {
  const context = readFc27Context(root), page = locateFc27StreamlinedPage(root);
  if (!page) fail('PAGE_UNAVAILABLE');
  const dao = root.services?.SBC?.sbcDAO;
  const methods = { hub: dao?.getHub, notify: root.EAObservable?.prototype?.notify };
  const checked = await verifyFc27Methods({ methods, crypto: root.crypto }, FC27_STREAMLINED_PAGE_METHODS,
    FC27_STREAMLINED_PAGE_COMPATIBLE_HASHES);
  const cache = await createCache(root, { now });
  const assert = () => {
    checked(); cache.assert();
    if (!same(readFc27Context(root), context) || locateFc27StreamlinedPage(root)?.controller !== page.controller
        || root.services?.SBC?.sbcDAO !== dao || dao.getHub !== methods.hub
        || page.challenge.onDataChange?.notify !== methods.notify) fail('PAGE_CHANGED');
  };
  const writable = (object, keys) => {
    if (keys.some(key => Object.getOwnPropertyDescriptor(object, key)?.writable !== true)) fail('PAGE_FIELDS_UNVERIFIED');
  };
  const hub = () => new Promise((resolve, reject) => {
    let observer, done = false; const owner = {};
    const finish = (error, value) => {
      if (done) return; done = true; clearTimeout(timer);
      try { observer?.unobserve(owner); } catch { /* own observer only */ }
      if (error) reject(error); else resolve(value);
    };
    const timer = setTimeout(() => finish(Error('FC27_STREAMLINED_SET_READ_TIMEOUT')), 15000);
    try {
      assert(); observer = methods.hub.call(dao); // no compensation/reward claim option
      observer.observe(owner, (_sender, reply) => {
        try {
          assert();
          if (ownData(reply, 'success') !== true || ownData(reply, 'status') !== 200) fail('SET_READ_FAILED');
          const container = ownData(ownData(reply, 'response'), 'sets');
          const collection = ownData(container, '_collection') ?? container;
          if (!collection || typeof collection !== 'object' || Object.keys(collection).length > 1000) fail('SET_READ_UNVERIFIED');
          const matches = Object.keys(collection).map(key => ownData(collection, key)).filter(row => ownData(row, 'id') === page.setId);
          if (matches.length !== 1) fail('SET_READ_UNVERIFIED');
          const set = matches[0];
          for (const key of setFields) {
            if (!integer(ownData(set, key))) fail(`SET_${{ totalSubmittedScore: 'SCORE',
              challengesCompletedCount: 'CHALLENGE_COUNT', timesCompleted: 'CYCLE_COUNT' }[key]}_UNVERIFIED`);
          }
          if (['repeats', 'repeatabilityMode'].some(key => ownData(set, key) !== ownData(page.set, key))) fail('SET_CHANGED');
          // EA's createSet rebases remaining seconds with Math.round(Date.now()).
          // A fresh hub entity can therefore have a different positive expiry.
          // This post-commit read copies counters only: never copy that expiry
          // or extend the frozen plan's permission for any subsequent request.
          if (!integer(ownData(set, 'endTime'))
              || (set.endTime === 0) !== (page.set.endTime === 0)) fail('SET_EXPIRY_UNVERIFIED');
          finish(null, Object.fromEntries(setFields.map(key => [key, set[key]])));
        } catch (error) { finish(error); }
      });
    } catch (error) { finish(error); }
  });
  const prepare = refs => {
    assert(); cache.prepare(refs);
    writable(page.challenge, ['submittedScore', 'status', 'timesCompleted']);
    writable(page.set, setFields);
    const count = ownData(page.challenge, 'timesCompleted');
    if (setFields.some(key => !integer(ownData(page.set, key))) || count != null && !integer(count)) fail('PAGE_FIELDS_UNVERIFIED');
  };
  return Object.freeze({ prepare, dirty: cache.dirty,
    async apply(record, batch, evidence) {
      prepare(batch.refs);
      const current = projectFc27StreamlinedChallenge(page, context), fresh = evidence?.challenge;
      const completed = batch.receipt?.challengeCompleted === true;
      if (!fresh || !same(fresh.context, context)
          || !integer(evidence.timesCompleted) && evidence.timesCompleted !== null
          || !same(current, { ...fresh, status: current.status, submittedScore: current.submittedScore, remainingScore: current.remainingScore })
          || !matchesStreamlinedReadback(record.plan.challenge, fresh, batch.receipt)) fail('PAGE_PROGRESS_UNVERIFIED');
      if (evidence.cycleResetConfirmed === true || completed && fresh.submittedScore === 0) {
        if (evidence.cycleResetConfirmed !== true
            || !streamlinedResetProof(batch.receipt, record.plan.challenge, fresh, evidence.timesCompleted)) fail('PAGE_PROGRESS_UNVERIFIED');
      }
      let set;
      if (completed) {
        set = await hub();
        // A changed cycle after reconciliation must never be hidden by a hub read.
        if (set.totalSubmittedScore < fresh.submittedScore) fail('PAGE_PROGRESS_UNVERIFIED');
      } else {
        if (current.submittedScore !== (batch.startingScore ?? record.submittedScore)
            && current.submittedScore !== fresh.submittedScore) fail('PAGE_PROGRESS_CHANGED');
        const total = page.set.totalSubmittedScore + fresh.submittedScore - current.submittedScore;
        // The parent aggregate and local counter can lag the child. A verified
        // partial receipt does not depend on either. Never invent a parent
        // total or a completion increment from the child score.
        const reliable = integer(total) && total >= fresh.submittedScore
          && integer(evidence.timesCompleted) && evidence.timesCompleted === page.challenge.timesCompleted;
        if (!reliable && !(batch.receipt?.challengeCompleted === false && fresh.status === 'IN_PROGRESS'
            && fresh.submittedScore < fresh.targetScore && fresh.submittedScore === batch.receipt.submittedScore
            && fresh.submittedScore === evidence.submittedScore)) fail('PAGE_PROGRESS_UNVERIFIED');
        set = reliable ? { totalSubmittedScore: total } : {};
      }
      assert();
      // apply rechecks fresh evidence before any eviction. All page assignments
      // below target writable data fields and are idempotent if notification or
      // the subsequent GM checkpoint fails.
      cache.apply(record, batch, evidence);
      Object.assign(page.set, set);
      const progress = { submittedScore: fresh.submittedScore, status: fresh.status,
        ...(integer(evidence.timesCompleted) ? { timesCompleted: evidence.timesCompleted } : {}) };
      // Missing readback counters remain missing/unchanged; never fabricate +1.
      Object.assign(page.challenge, progress);
      methods.notify.call(page.challenge.onDataChange, progress);
      // The native work area draws this header on appearance/selection only.
      // Challenge notifications update the model without repainting the bar.
      // A closed/replaced view must never invalidate an accepted contribution.
      try {
        const visible = locateFc27StreamlinedPage(root);
        if (visible?.controller === page.controller && visible.challenge === page.challenge && visible.vm === page.vm) {
          const work = visible.controller.workAreaController;
          for (const ref of batch.refs) visible.vm.deselectItem?.(ref);
          if (typeof work._refreshSelectionControls === 'function') work._refreshSelectionControls();
          else work.getView()?.setProgressBar?.(fresh.submittedScore, visible.vm.getSelectedScore(), fresh.targetScore);
          const requirements = visible.controller.requirementsController;
          if (completed && requirements?.hasRendered && requirements.viewModel?.getChallenge() === visible.challenge) {
            const vm = requirements.viewModel, view = requirements.getView();
            view.render(visible.challenge, vm.getSetAwards(), true, vm.isSingleChallenge());
            if (fresh.status !== 'COMPLETED') {
              view.setConfirmText(root.services.Localization.localize('sbc.oneclick.workarea.reviewselection'));
              view.setConfirmEnabled(requirements.reviewEnabled);
            }
          }
        }
      } catch { /* The native view reads the updated entity when reopened. */ }
      return true;
    },
  });
}
