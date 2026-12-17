# Streamlined purchase execution: findings and approved redesign

## 15 October 2026 — contribution diagnostics, 27.0.31

The 27.0.30 account export confirms three bought/moved players, 1,650 spent
within an approved 1,840 budget, and one settled contribution at 430/1,250.
The next contribution and two recovery attempts remain unresolved. The export
has one pending operation and two unconsumed purchases, but no underlying
contribution response/readback cause. This is not evidence of budget exhaustion,
and does not establish whether the second contribution reached EA.

27.0.31 adds isolated fixed-code diagnostics through the actual transaction,
purchase bridge and production log. Validation, dispatch exceptions, normalized
response/HTTP, receipt verification, readback, finalization and recovery are
distinguishable. Failure stages survive subsequent planning in the existing
bounded transaction summary. No raw response, receipt, physical/account identity,
fingerprint or free-form error text is exported. No transaction decision,
request count, retry, frozen authorization, protection, Journal schema or
economic objective changes. Same-version per-wave blocking and confirmed
consumption before repurchase remain unchanged.

Regression coverage includes accepted reply then failed readback, original
dispatch failure then missing receipt, invalid receipt, known EA rejection/
unknown classifications, finalization failure, diagnostic sink failures, and
settled first batch followed by unresolved second batch with repeated read-only
recovery. The original incident still needs an account recovery/export on the
new version; diagnostic completion is not an end-to-end runtime fix. Keep the
existing Journal, return to the same SBC, reconcile and inspect the new fixed
stage/cause before changing the transaction path. Do not clear or replay it.
Build/release evidence: [27.0.31](releases/27.0.31.md).

## Scope and state — 14 October 2026

Baseline: main `cd09458`, version 27.0.23. Fresh origin/main check matched it.
The latest diagnostic also reports 27.0.23. This review does not operate the
real account, clear journals or submit trades/contributions.

The user asks for a genuinely automated completion flow, rather than repeated
manual reconciliation. They also require English product UI for international
users; conversation with Sam can remain Chinese. The English Points Solver
patch was prepared on `codex/streamlined-english`. Other existing
modules are not represented as fully migrated by this scoped change.

## Findings

1. The selected market group requests eight copies of one exact version at
   reference price and approved cap 5,500. The route requires at least eight
   batches, with seven repeat purchases. The retained diagnostic includes a
   46,000 purchase-cost alternative with a one-batch estimate, versus 44,000
   for the selected market-only route. The existing lowest-value objective
   deliberately chooses cost over speed; a reference quote is not supply proof.
2. `NO_AFFORDABLE_CARDS` conflates distinct conditions. A local replay through
   the real planner, wave allocator and procurement driver reproduces it for
   no supply, insufficient budget, no capacity, and an already-held exact
   Club version. The last three cases perform zero market searches.
3. Reconciliation does not alter the frozen route. The diagnostic repeatedly
   reports recovered -> paused, with confirmed score unchanged at 1,660.
   An isolated replay also rejects a different plan as PURCHASE_RECOVERY_REQUIRED
   even with zero spend, no entries and no pending transaction. An incomplete
   goal is being treated like an unresolved transaction.
4. After all candidates in a wave have been attempted, a partial batch can
   still wait the configured 60 seconds. `waitForPartial` only runs timers;
   it does not continue searching. This is a deliberate existing wait policy,
   and must be displayed as batching wait, not claimed to be active search.
   Sam subsequently confirmed lowest material cost over fast completion.
5. Native search/bid/move diagnostics exist in the shared buyer, but Streamlined
   does not pass its `onEvent` recorder through. This export therefore lacks
   the actual market request/response facts needed to distinguish unavailable
   supply, search rejection/filtering, held-version blocking and capacity.
   No claim is made that EA had no listings, that a particular native request
   was wrong, or that increasing the price cap alone would fix this incident.

## Reproduction evidence

Local-only `node artifacts/streamlined-no-candidate-replay.mjs` exercises the
actual modules with synthetic state and an in-memory journal. It confirms
the selected 44,000 / eight-copy / one-version shape, the four conflated
pause conditions, recovery without route adaptation, and the changed-plan
block with no pending purchase. Irreversible effects: zero.
The first two prototype attempts had fixture import/cap omissions; the final
validated replay fixes those fixture issues without altering production code.

## Approved purchase redesign — lowest material cost

- Confirm the target, total spending limit and eligible inventory scope once.
  Keep locks, active-squad protection, source policy and exact receipts intact.
- Authorize an eligible candidate pool, not a single brittle exact-price route.
  Within that approval, adapt candidates and batch composition to actual
  availability and remaining points; never silently raise spending limits or
  expand inventory consumption.
- Separate normal scarcity/capacity/budget pauses from genuinely unknown
  purchases, moves or contributions. Reconcile known state in the background;
  do not require a recovery click for a zero-side-effect search failure.
- Close a useful partial batch when bounded search is exhausted. Do not
  present a timer-only delay as continuing to look for players.
- Record bounded search/offer/rejection and wave-exclusion facts. Show the
  actual blocker and next action, rather than the current umbrella message.
- Sam explicitly chose lowest material cost, accepting more batches and longer
  waits. The default remains `lowest-value`; no premium or faster route is
  automatically authorized. Sam also established commit/push main as this
  project's default after validation, unless explicitly told not to publish.

## Implementation in 27.0.24

- New previews freeze the eligible, quoted market substitution pool and every
  version's price cap into the plan fingerprint. The selected stock list is
  unchanged: other stock IDs do not become consumable by authorizing a pool.
- The execution button approves the displayed target, stock list, market pool,
  quote coverage and editable total purchase budget once. Default budget is
  the chosen route's cap sum, not a speculative extra allowance. After starting,
  this run's budget is frozen; a new budget requires a new explicit plan/action.
- Existing economic planning selects the lowest-cost feasible remaining market
  recipe within that approval after supply/holding blockers. An acquired cheap
  version is contributed before repeating it; the next expensive version is
  not bought merely to fill a wave sooner. Frozen estimates are not renewed;
  the exact selected-source quote is refreshed by the native adapter before
  purchase, and neither individual caps nor total budget can be raised.
- New schema 2 journals bind the immutable pool and bounded per-group demand
  to the approved plan. Old schema 1 journals keep their original route-only
  permission; read-only recovery does not migrate or expand them.
- The effective search cap is the lesser of the frozen card cap and remaining
  budget. A reviewed regression reproduces the old error of skipping a 200-coin
  offer because its per-card cap was 250 while the total budget was 200. Known
  bid rejections are kept distinct from empty supply and unknown receipts.
- Ordinary empty supply is retried at most twice, with 15-second waits, during
  the existing ten-minute approval. Stop, expiry and unknown receipts override
  retries. Capacity, already-held versions, budget, quote failures and native
  search rejections have separate reasons. Normal pauses can be retried directly.
- A different explicitly approved plan is allowed only after all dispatched
  effects have settled. The full old record is durably archived before
  replacement. Unconsumed purchases/unknown receipts are retained and block
  replacement; they are not dropped to satisfy a new route.
- Scoped Club holdings are read through the existing reviewed native read
  transport, in chunks of at most 50 version IDs, rather than inferred from
  partial/stale Club cache entries. Foreign or unverified rows stop execution;
  held stock is never silently adopted. Native search/bid/move events are now
  passed into the existing redacted diagnostic log.

## Local English UI validation

The Points Solver's labels, settings, tooltips, progress, protection errors,
quote warnings and recovery wording are translated. Numerical display uses
English separators; card/batch labels use singular/plural forms; native
player/SBC names remain unchanged. The pause message now says no executable
candidate for the current plan, rather than claiming verified market absence.
The language-only intermediate build passed 4,675 tests before the approved
redesign. It was not published as a completed purchase fix. The redesign's
version and final validation are recorded in the 27.0.24 release note.

## Remaining acceptance

### Ending a recovered plan for the current SBC

The 27.0.128 report shows 24,460 of 30,000 points, nine consumed cards and two
Club purchases. Reconciliation succeeds, then the selected Club batch fails
its exact entity read. Solve resumes the same saved selection.

After reconciliation, **结束本方案** ends the current selection when the
purchase and contribution records account for every dispatched write.
The button checks the current EA score and archives both local records
under the account lock. The next **生成方案** reads the Club again when Club
inventory is selected. Confirmed purchases still in Club can enter the new
preview under its ordinary inventory protections. Spent coins and confirmed
points remain in history. The user approves any new budget or contribution.

The production workflow regression covers a missing Club card left in the
page cache, two purchased Club cards, a reload and a new contribution of
those two cards with zero new purchases. Separate cases cover stale approvals,
changed records and unknown contribution outcomes. Old 27.0.128 logs could
misclassify purchased cards as stock. Diagnostics now classify by the receipt
on the selected plan item and include a public card version for a failed lookup.

The dedicated Chrome profile has the updated local 27.0.128 script, SHA-256
`4bff3417878b93ac6ca4578643a775651e775eb314c4d02fc114738b7be04fb9`.
The native directory displayed Ultimate Scream Upgrade at 30,000/30,000
with its repeat cooldown active. The historical 24,460-point state could be
replayed offline only. The live check opened the SBC directory without
changing account inventory or the account's purchase record.

Actual account search responses, supply and end-to-end automatic completion
remain unverified. Passing offline tests and the previous quote fix do not
prove real-account completion or market availability. No real purchases,
moves, contributions, journal clearing or browser installation were performed.

## 15 December 2026 — cancel a settled purchase plan when points differ (local 27.0.137)

Historical first attempt. The cancellation restrictions and verification
results below are superseded by **27.0.138 implementation and verification**.

### Confirmed behavior

The 27.0.136 incident (Set 265 / Challenge 360) showed a saved 49,000 / 60,000
and a 5,500 / 60,000 page projection. The purchase log reported two confirmed
batches, 12 consumed cards, 20,300 spent out of 42,631, no pending write and no
unconsumed purchases. Generate enforced the saved score while carrying the old
balance. Recovery could restore the same record, and continuing hit the progress
check again. There was also an inventory identity conflict. The log does not
establish why the two scores diverged or which projection was current on EA.

Reinstall the root userscript and refresh the Web App. Open the original child
challenge → **FCAT 积分解题** → **取消当前计划** → **生成方案**. There is no need to
continue a purchase or run recovery first. Check the new preview against the
EA challenge before approving it. The button operates on the same account,
set, child and target only. It compares local records and displays both scores
when different, but neither requires equality nor requests a server score.
After cancellation, the next preview uses the score and inventory
available to the normal planning path and requires a new purchase approval;
the cancelled plan's spending limit is not inherited. The complete old
purchase/contribution evidence remains archived. Confirmed consumed item IDs
stay quarantined; bought-but-not-moved cards block cancellation. Settled Club
holdings may be rediscovered through the normal inventory read.

Cancellation never buys, moves, contributes, or clears a record. An unknown
buy/move/contribution, an unsettled journal, a changed journal revision, or an
unverified identity must continue to block cancellation and explain that
reconciliation is required. This action is separate from continuing the old
plan, ending with the old budget, and archiving a different SBC's history.
It does not change pure-inventory recovery, Gallery, FSU protections, or
trading rules. It does not refund coins, return consumed cards or reset EA.

### Implementation steps

1. Reuse `canRestartStreamlinedPurchase` with a distinct `user-cancelled`
   retirement reason. Validate archived evidence and reserve the consumed
   identities. A new procurement can replace the exact archived contribution
   snapshot even if it reuses Club cards from a rejected wave.
2. Offer cancellation on open and after preview, route selection, recovery
   or execution. The local-only executor skips native provider setup. Recheck the
   exact saved outer and inner journals under the existing account lock before
   retirement and check the target again before each local write. Do not act on
   a pending purchase, move, contribution or separate active inventory plan.
3. Clear the old preview on success. Use the current child score, refresh Club
   when selected, and drop the old balance, spend carry and supply exclusions.
   Keep the old operation reference to block stale authorizations from another
   tab. A new explicit confirmation is required before any purchase.
4. Run the cross-step cases in `tests/unit/fc27-streamlined-whole-flow.test.js`
   and the offline panel in `scripts/browser-inspection/streamlined-smoke.mjs`,
   then check the full suite and builds.

### Scenario matrix and acceptance

| Scenario | Expected result | Evidence |
| --- | --- | --- |
| Page score differs; writes settled | Cancel without progress GET, buy, move or contribution; Generate uses current score | Whole-flow 12,210 → 9,000 and offline Chrome 20 → 10; passed |
| Confirmed Club purchases remain | Full receipts archived; new mixed plan may reuse Club stock after a new click | Whole-flow 101/102, old balance 150, new authorization 7,500; passed |
| Consumed IDs | Exact copies unavailable even if stale inventory returns them | Whole-flow with 101/102 consumed, only 103 selected; passed |
| Unsettled purchase or contribution | Keep active evidence, no cancellation or EA calls | Whole-flow buy-pending, bought, move-pending, pending, unknown; passed |
| Account, child or journal changes, Stop | No retirement on stale selection, interrupted local copy permits retry | Whole-flow plus Chrome stale revision with preview retained; passed |
| Repeated click, reload or old tab | One retirement, no replay or stale budget | Whole-flow stale preview and Chrome untrusted click; passed |
| Original logged-in account | Verify child score and new preview only, no automatic contribution | Pending user check |

### 27.0.137 status and resume point

Local source and root/dist build complete. The 47 whole-flow cases passed.
The offline narrow-screen evidence is `artifacts/fc27-browser/streamlined-cancel-drift.png`.
Root and dist 27.0.137: 3,256,557 bytes, SHA256
`11c811b9645b6122f11221105da1d4013ec9035157b75c957a02d7d3faba936b`.
FC27 focused: 108 files / 2,082 tests and the full offline Chrome run passed
(`node scripts/verify-fc27-prelaunch.mjs --browser`). Full `npm run verify` stopped
at 6,993/6,994 passing: `market-task-composition.test.js:188` (Unassigned
capacity). Replayed in isolation using HEAD sources in memory: the same
failure occurred, with three bids instead of one. Substituting only the
parent of aa8c105's market adapter passed. In aa8c105, the capacity test in
`fc27-market-task-native.js` is inside the Club-missing-only condition.
This is a separate trading regression, not changed here. Build, dist and FSU
asset checks were therefore also run separately and passed.

No version bump, installation, real account cancellation or EA transaction.
Leave all private diagnostics outside Git. Before live acceptance confirm
the same account and child, then use the button and inspect the remaining
score on Generate. If an unsettled record is reported, reconcile it first;
do not clear storage or continue a mismatched plan.

### 2026-12-16 — Cancel after an independent inventory contribution

The 16:37 UTC export shows four failed previews on 27.0.137 for Set 265,
Challenge 360. Each recovery ignored the settled purchase history (12 cards,
two batches, no pending purchases or holdings) and observed the separate
48,100-point contribution. The earlier purchase checkpoint was 49,000.
The external selection contributed five Club copies from 20,600 to 48,100,
followed by five successful Transfer replacements. The child in the screenshot
shows 5,500 / 60,000. This does not establish the current server score.
The first fix required the inner contribution to belong to the purchase.
It hid Cancel even after both operations had settled.

Plan and acceptance for this follow-up

| Start and action | Expected result and evidence to collect |
| --- | --- |
| Settled purchase and separate confirmed stock/Transfer record on the same child, open directly or recover | Show the current page score and both historical scores. Offer Cancel without an EA request. Test the production journals and offline Chrome. |
| Click Cancel, reopen and generate | Save both exact snapshots in one retirement entry. Keep both sets of consumed IDs excluded and replacement cards available. Drop old purchase authorization. No EA writes or automatic execution. |
| Child, revision, receipt or replacement state differs, or a write is pending | Keep unresolved evidence and block unsafe retirement. Preserve the existing budget-restart contract. Test negative paths and repeated clicks. |
| Original account | User can cancel from the normal dialog and inspect the newly calculated remainder. Real account verification pending. |

Initial plan — reproduce the mixed history with synthetic IDs, then update
the local archive validation, score display and browser coverage.

The user further requested an exit and recalculation for every mismatch.
Keep Cancel available in the main dialog, including an unsaved preview.
For unresolved writes, conflicting records or unreadable history, discard
the selected preview and detach this child for read-only replanning in
the current session. Preserve the evidence. Do not offer purchase or
contribution from this preview, including after switching routes. Explicit
recovery can recheck the original record. Verify unknown writes, a broken
journal, a plain draft, and a changed child separately. A stale click must
never archive a different snapshot.

### 27.0.138 implementation and verification

- The main dialog keeps Cancel available when idle. With only an unsaved
  draft it clears the preview. With the two settled records above, one
  local retirement entry preserves both snapshots. Only the confirmed
  donors, never the incoming replacement copies, join the purchase's
  consumed-ID exclusions. The budget-preserving restart predicate is unchanged.
- If an unknown operation, inconsistent evidence, or a storage failure
  prevents archival, the dialog exits the plan and can generate an estimate
  for the current child without constructing an execution adapter. The
  restriction also applies when selecting another route. This fallback is
  in memory, not a durable settlement. A page reload or explicit recovery
  returns to the original evidence. Never clear the account store.
- Whole-flow tests passed (54). Synthetic Set 265 / child 360 replay
  reproduced blocked generation and observed recovery before the fix.
  After cancellation and session recreation the child starts at 5,500,
  remaining 54,500. A stale Club donor is skipped and the corresponding
  replacement is eligible. Unknown writes, a corrupt journal and a failed
  archive write preserve the evidence. No automatic purchase, move or
  contribution. Chrome fixture at 390 × 700 checks both the mixed history
  and a separate unresolved move, zero network requests. Evidence:
  `artifacts/fc27-browser/streamlined-cancel-independent.png`.
- Pending real-account check: install the new userscript, refresh the Web
  App and open FCAT 积分解题 in the relevant child. Choose 取消当前计划
  directly, then 生成方案. Compare the child score and remainder to the
  current EA page before considering any further action. Neither step
  consumes cards. No real account changes in this validation.
- 27.0.138 verification: FC27 prelaunch 108 files / 2,089 tests and the
  full offline Chrome suite passed. Root and dist match, 3,261,849 bytes,
  SHA256 `dc17973618385907a9b3b1ddcbf7b6d3de576ef6e39e5687c52b6446ddb4084d`.
  FSU assets unchanged (26.09.12). Full verify: 7,000 / 7,001 passed;
  the existing trading capacity case at market-task-composition.test.js:188
  still fails as on aa8c105. No trading logic or test expectations changed
  in the Streamlined commit. Build, dist, and FSU checks passed separately.
