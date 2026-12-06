# Testing ExamOS

How I test that the guarantees hold, what the tests have shown so far, and what they do not prove yet. Every count below comes from a real run; the runs are listed in [the run ledger](#the-run-ledger).

Contents

1. [The pyramid](#the-pyramid)
2. [Unit tests](#unit-tests)
3. [Property tests](#property-tests)
4. [Integration suites](#integration-suites)
5. [The scenario runner](#the-scenario-runner)
6. [The ten invariants and their outside evidence](#the-ten-invariants-and-their-outside-evidence)
7. [The five scenarios](#the-five-scenarios)
8. [Fault injection tools](#fault-injection-tools)
9. [The run ledger](#the-run-ledger)
10. [What the tests do not prove yet](#what-the-tests-do-not-prove-yet)

## The pyramid

| Layer | What it runs against | Count today | Command |
|---|---|---|---|
| Unit | Pure functions, no infrastructure | 873 tests in 36 files, all passing | `npm run check` (with type check and both lints) |
| Property | The allocation rule on random worlds | 1,000 worlds per property | part of the allocation unit tests |
| Integration | Real PostgreSQL, RabbitMQ, Redis and SeaweedFS, services as host processes or containers | 9 suites with 209 tests, plus a 3-test scale suite, each green on a freshly reset environment | `npm run test:int` per workspace |
| Scenario | The full Docker Compose stack, every invariant judged from outside | 5 scenarios written; scenarios 1, 2, 4, 7 and 10 PASS on seed 1; seed 2: scenario 1 PASS, scenario 2 FAIL; seed 42 not run | `docker compose run --rm runner scenario <n> --seed <s>` |

The rule I follow: a pure decision (the payment confirm state machine, the allocation rule, scoring, the retry classifier, the runner's own verdicts) is proven exhaustively by unit and property tests; a mechanism that depends on infrastructure (outbox, inbox, retries, crash recovery, constraints) is proven by integration tests that break the infrastructure; a guarantee to a stakeholder is proven by a scenario that attacks it on the full stack and checks it from outside.

## Unit tests

From the `npm run check` after the lookup merge (873 tests):

| Package | Tests | What they cover |
|---|---|---|
| payments | 355 | The confirm decision under every order of arrival of callback, duplicate callback, synchronous answer and status query (generated permutations), for one and two attempts; order and attempt rules |
| contracts | 117 | Every event, job and API schema against its examples; topology (critical lanes, retired bindings); the upcaster; the sheet codec |
| runner | 114 | The verdict rule, every outside check against data broken on purpose, quiesce rules, scoreboard rows |
| platform | 85 | Retry classification (cause chains, aggregate errors, no query parameters in reasons), suspect isolation, message parsing, configuration bounds, clock ordering against a stub Redis |
| scoring | 62 | Scoring rule, approval rules, explanations (new entrants included), limits on waiting steps and stuck chunks |
| testkit | 34 | PRNG reference values, BigInt oracle hand cases (ties at half a hundredth, negative marks, deviation 0), integer square root to 10^30 |
| allocation | 30 | Allocation rule cases plus the property tests below |
| lookup | 20 | The publish gate (an unloaded revision is never published), date-of-birth hashing, name and phone masking, timeline facts that never carry answers, phone or date of birth, synthetic load-test data, the public invariant summary |
| admitcard | 25 | Card rules, PDF drawing, configuration |
| registration | 18 | Application and login domain rules |
| scanning | 13 | Manifest, release and intake rules |

## Property tests

`services/allocation/test/allocate.property.test.ts` uses fast-check with 1,000 random worlds per property:

- no seat of a centre, shift and type is used twice, and no candidate has two seats;
- a candidate with a scribe need gets only a scribe seat, a ground-floor need only a ground or scribe seat;
- nobody with a need is unplaced while a seat they can use is free, and no general candidate is unplaced while any seat is free (D-30);
- seated count equals the smaller of applicants and seats when no need is unplaced;
- shuffling the input gives the same result and the same hashes;
- the compact engine (D-31) returns exactly the result and input hash of the earlier object engine kept under `test/reference`.

Property tests of invariants 2 to 4 under random sequences of runs, uploads and redeliveries are on the roadmap.

## Integration suites

Each suite runs alone on a freshly reset environment (databases, virtual host, Redis index and bucket prefix wiped). Counts are from the last green run.

| Suite | Tests | What it breaks on purpose |
|---|---|---|
| platform | 78 (21 files), three green runs in a row | Kills the relay mid-batch; restarts the broker twice while 2,000 rows publish (every row applied exactly once); kills a consumer mid-handler; refuses database connections six times (no attempt used); a poison message that `SIGKILL`s its process (dead-lettered after exactly 5 crashes, neighbours applied once); a dead-letter queue that refuses publishes (message never lost); invalid job payloads (dead-lettered without reaching the handler); relay priority order; stale bindings removed; statement and connect timeouts; HMAC over raw bytes; clock offset survival |
| registration | 11 | 20 concurrent submits with one key make one application; the same key with a different body gets 409; a candidate sees only their own application; unknown id and wrong secret get the same 401; the 6th wrong attempt gets 429 even with the right secret; photo versions and refused non-images; `fee.paid` twice with different event ids confirms once; 5,000 applicants and the outbox drains |
| payments | 16 | Callback without a valid signature refused; mismatching callback leaves a discrepancy; the same callback twice confirms once; a failure callback does not fail the attempt (the status query decides); process killed before and after the gateway call; timeout then two callbacks, one an hour late; reconciler settles with no callback; 50 concurrent pays on one order give one gateway charge; decline then paid gives one settled charge; another candidate's order is 404; a late success after a second paid attempt is refunded once |
| allocation | 21 | 20,000-applicant run, never overfilled, every need met, one `seat.assigned` per assignment; identical rerun writes nothing; verify says no match on changed input or a hand-edited unplaced table; an occupied seat, a second seat for one candidate and a seat of the wrong type refused by the constraints; two active runs refused; idempotent run requests; the stale-run sweeper leaves live runs alone and frees a stuck one |
| allocation scale | 3 | 900,000 dry run, identical rerun and verify under the 160 MB heap cap (host processes with the compose flag) |
| admitcard | 11 | 1,000 cards with one worker killed at 40% (exactly 1,000 cards, PDFs and events); crash point between PDF upload and commit; triple duplicate delivery gives one card; a stale v1 job after v2; the database refusing a second valid card; a job whose message never reached the queue resent by the sweeper |
| scanning | 14 | The scenario 7 flow: upload broken at 40% then resumed (stores exactly the manifest, one `sheet.read` per candidate); the same batch twice at the same time with no duplicate sheet; a bad body never replaces a stored sheet; corrupt files at the head of a batch quarantined while the rest is processed; unreadable sheets and second different sheets go to review; latest device time wins whatever the arrival order; intake closes only when nothing is open; an ingest job rerun after a crash before commit gives one reading |
| scoring | 32 (7 files) | Final revision after a key that changes 3 answers and drops 1: every mark equals the BigInt oracle, every entry has provenance, the 4 questions are explained; rebuilding the revision gives the same snapshot bytes; a redelivered chunk changes nothing; a worker killed inside a rescore chunk leaves scores = sheets with none duplicated; constraint refusals; approval order and base; a failed build; scores changing under a build refused; stuck steps and lost chunks; a candidate token refused on every route that returns marks |
| lookup | 18 | A snapshot of 1,000 results loaded ahead of its minute; nothing of the revision on any route for 1,000 correct pairs before `publishAt`, everything after; the same 404 for a wrong date and an unknown id, 429 after 5 failures; an old QR token invalid whatever order the invalidation and the issues arrive in; `admitcard.issued` v2 read through the upcaster; helpdesk masking and access log; department lists limited to the token's department; a rebuild from the event log gives identical tables; a replayed fact changes nothing |
| runner | 8 | The runner frame against a fake stack, and Docker kill, stop and restart through the socket |

## The scenario runner

`tools/runner/` runs a scenario end to end against the running stack:

1. **Wait for quiet.** Every queue empty and every service's outbox at zero unpublished rows. A queue holding work with no consumer is an error ("workers down?") unless it is named in `QUIESCE_IDLE_QUEUES`; a failing management API is an error, never "nothing to wait for".
2. **Reset.** `POST /control/reset` on every service and simulator (a reachable service that fails to reset is fatal), purge the retry tiers, empty the card, photo and snapshot buckets.
3. **Seed.** One PRNG seeded from the command line generates all data, and the runner remembers what it seeded (the "world"), so it can recompute expectations on its own.
4. **Act and inject faults** (below).
5. **Wait for quiet again**, then run every invariant check and print one scoreboard row.

### The verdict for one invariant

Implemented in `decide()` (`tools/runner/src/invariants/types.ts`), in this order:

| Verdict | When |
|---|---|
| FAIL | Any evidence source reports a violation. Also FAIL: a check that examined zero rows where the runner knows rows were expected (a "hollow" check). |
| PASS | Every outside source listed for that invariant examined at least one row, nothing is pending, and nothing blocked. A service's own self-check can cause a FAIL but can never produce a PASS. |
| BLOCKED | A check crashed, a service was unreachable, or a route it needs does not exist. A 404 for a missing route is a blocker, not a correct refusal. |
| NA | The scenario did not exercise the invariant (no population), or its outside check is not written yet. NA is printed as NA, never counted as a pass. |

### The verdict for a scenario

Implemented in `judge()` (`tools/runner/src/scenario.ts`): a scenario passes only if no invariant is FAIL, no invariant is BLOCKED (inside or outside its own list), and every invariant in its `mustHold` list is PASS. An NA in `mustHold` fails the scenario, because the scenario did not prove what it claims.

On top of that, I count a scenario as passing for the project only after it passes with three different seeds in a row on a freshly started stack.

### Two declared scope cuts

Until objections exist, two compose settings narrow the runner, and both are printed on every run:

- `RUNNER_PENDING_ROUTES`: a probe of a listed route (the objection routes in scoring; notifications has left the list now that the service is merged) that answers "route not found" becomes a printed note instead of a blocker. A listed route that does answer is judged as usual, and an unlisted missing route still blocks.
- `QUIESCE_IDLE_QUEUES`: now empty, so every queue, including notifications, is waited on.

Both are removed when the objection routes land. Lookup has left both lists: its routes are probed like any other and its queues must drain.

## The ten invariants and their outside evidence

| Invariant | Outside evidence the runner needs for PASS | Check today |
|---|---|---|
| INV1 Fee charged once, upheld objection refunded once | Gateway simulator ledger: per applicant at most one settled charge, charges on unknown orders flagged, exactly one refund per upheld objection; compared with the payments summary | Written; PASS in scenario 1 |
| INV2 No centre and shift over capacity | Export of assignments counted per centre, shift and seat type against the capacities the runner seeded; no seat number twice | Written |
| INV3 One seat per candidate, rerun identical | Every seeded candidate has one active seat or one unplaced row, never both or neither; result hash recomputed from the export; reruns compared by a runner-side input epoch, not the service's own input hash; placement rule (nobody unplaced beside a usable free seat) | Written |
| INV4 No sheet lost or scored twice | Hub simulator ledger (what was really sent, per sheet) against the sheets and scores exports: stored + rejected + missing = manifest; exactly one released sheet and one score at the latest key for every candidate who must be scored | Written |
| INV5 Every mark traces to image, key and normalisation | Marks recomputed by the BigInt oracle; every final entry has a normalised mark, normalisation version, rank and the latest final key the runner published; the image hash exists in the object store | Written |
| INV6 Published only when fully scored, never early | Lookup hammered with correct credentials before `publishAt`; completeness recomputed from exports at approval | Not written: lookup is built and its own suite shows nothing visible before the minute, but the runner check is still a stub that reports NA |
| INV7 No silent change | Every approved snapshot's hash equals the hash taken at approval; every changed entry has an explanation; lookup history shows every revision | Written, including the lookup history part |
| INV8 Replaced card invalid everywhere | One valid card per candidate in the export; every PDF exists with non-zero size; every old QR token answers invalid | Written (old-token part waits for reissue) |
| INV9 Everyone notified, never twice on a channel | SMS and WhatsApp simulator ledgers | Notifications is merged; the runner check is still a stub that reports NA |
| INV10 Nobody sees another's data | Candidate A requests every candidate-scoped route for B on every service and expects 404; A's own pages must not contain B's id, name, phone or date of birth; QR fields against an allow-list; anonymous object store reads refused | Written; PASS in scenario 1 (with the pending notifications and objection routes noted) |

## The five scenarios

| # | Scenario | Faults injected | Default scale | Must hold | State |
|---|---|---|---|---|---|
| 1 | Pay once despite gateway faults | The named applicant's payment is processed but never answered (timeout), then its success callback arrives twice, one copy an hour late (clock advanced); background payers meet more timeouts, duplicate callbacks, and 5 definite declines followed by a second attempt | 1 named + 200 background payers | INV1, INV10 | PASS on seed 1, full stack, 104.6 s |
| 2 | Allocation, needs met, rerun identical | Tight capacity: general seats for 90% of general demand, enough ground and scribe seats; about 5% ground-floor and 1% scribe needs; run, rerun, verify, recompute the hash from the export, check nobody is unplaced beside a usable free seat | 5,000 applicants registered through the real path (`--scale medium`: 20,000; 900,000 timing run through synthetic load) | INV2, INV3 | PASS on seed 1, full stack: 4,980 seated, 20 unplaced, every need met, rerun hash identical |
| 4 | Admit cards, worker killed | A crash point between PDF upload and database commit, plus a real `SIGKILL` of one worker container at 40% | 3,000 cards | INV8 | PASS on seed 1, full stack: the crash point fired, the worker was killed at 40%, 3,000 cards with no gap or duplicate, every PDF present |
| 7 | Upload breaks and resumes, batch twice | Hub A stops at 40% and resumes; hub B sends the same batch twice at once, then again (at least 3 sends per sheet, counted from the hub ledger) | 2 batches of 400 | INV4 | Written; flow covered by the scanning suite; two full-stack runs on seed 1 failed on harness problems (below); not passing yet |
| 10 | Revised key: 3 changed, 1 dropped | Three shifts scored on provisional keys and published as revision 1; final keys change 3 answers and drop 1 question on shift 1; the pipeline rescores, normalises and builds revision 2 (a manual build fallback is recorded and fails the scenario unless explicitly allowed) | 500 sheets per shift | INV4, INV5, INV7 | Written; flow covered by the scoring suite; PASS through the runner on the full stack on seed 1 (latest run 6 Dec 2026 05:51Z, after two FAILs the same morning) |

What scenario 2 found on the way to its pass: registration of 20,000 applicants worked, but the runner's quiet-wait gave up after 180 s while `registration.events` still held about 9,200 messages. The consumer was not stuck (every `fee.paid` was applied on its first attempt); it drains at about 40 events per second on the laptop and about 8 per second while applications are still being written, because its pool of 5 connections sits idle in transaction while the process is CPU bound. INV3 then reported FAIL only because allocation never ran. The fix scales the wait after a bulk registration with the number of applicants, and the default scale became 5,000 (20,000 at `--scale medium`). One more run failed when a 3 s management API timeout aborted the quiet-wait; then the scenario passed.

What scenario 4 found on the way to its pass: its first two runs failed before reaching the card run, on the same drift that failed scenarios 1 and 2 (below), and on 37,715 orphaned events in `lookup.events` left by an earlier scenario 2 run whose worker pool kept registering after the scenario had failed. A third run covered only 1,343 of 3,000 cards: the quiet-wait trusted stale management statistics while 1,600 `seat.assigned` events still waited for admitcard (INV8 coverage FAIL; no duplicates, every PDF fine). With exact ready counts it passed.

What scenario 7 found on the way to its pass: run 1 failed because two service resets returned 500 (scoring hit a deadlock in `TRUNCATE`; lookup overflowed its stack deleting 100,000 cached keys after the load test) and leftover demo data then failed INV4 and INV5. Run 2 failed because the runner's hub upload call timed out at its 15 s default while two copies of batch B were still sending, so 247 sheets of B were not stored when the scenario stopped. Both are problems in the test harness and the test-only reset routes, not a lost sheet. Run 3 also failed; after further fixes run 4 passed on seed 1, and a later run on the final commit passed again.

## Fault injection tools

| Tool | Where | What it does |
|---|---|---|
| Gateway fault switches | `simulators/src/gateway.ts`, schema `GatewayFaultsSchema` in `packages/contracts/src/api/simulators.ts` | `timeoutNext` (process, never answer), `callbackCopies`, `callbackDelaysMs` (on the business clock), `statusQuery` (truth, pending or wrong, for a count), `declineNext`, `failRate` (by hash of seed and attempt), `refundTimeoutNext`, `down` |
| Hub behaviour | `simulators/src/hub.ts` | Break a batch after a fraction, truncate a file, send a batch twice or concurrently, corrupt and unreadable sheets, honour 503 `Retry-After`; ledger lines `declared`, `sent`, `truncated`, `rejected`, `retry`, `broken` |
| Crash points | `packages/platform/src/faults.ts` | A named point (for example `admitcard.after_upload`) kills the process with `SIGKILL` after a set number of jobs |
| Container chaos | `tools/runner/src/chaos.ts` | Kill one copy, stop, start or restart a compose service through the Docker socket |
| Clock | `POST /control/clock` | Advance or set business time on every service at once |

Random faults are decided by a hash of the seed and the message reference, not by call order, so a seed reproduces them. The exact moment of a real container kill is not deterministic; the assertions (no gaps, no duplicates) are, and crash points give exact interleavings.

## The run ledger

I append every test run to an append-only ledger (a JSONL file kept next to the repository, not in it): when, suite, package, expected, actual, verdict and a note. At the time of writing it holds 148 entries: 115 PASS, 31 FAIL and 2 INFRA (infrastructure not up after a reboot, recorded so it is not mistaken for a code result). The failures are the useful part:

1. **Platform, first run after a reboot: 76 of 78.** Two real bugs. A clock poll that started before a reset could write the old offset back (fixed with a write counter, plus a unit test that orders a poll against a write and fails without the fix). A dead-letter test watched for the queue message before the alert row and log line existed (it now waits for the same signal as the other failure-path test). A third, a poison-crash test racing the child's exit, was found in my own runs. Then three green runs in a row of all 78.
2. **Integration drift found by reading, before any full-stack run.** The runner counted gateway refunds with status `succeeded` while the contract says `completed`; scenario 7 sent `breakAfter` as a count while the hub takes a fraction. Both fixed by parsing through the contract schemas.
3. **A review of the runner found that its checks could pass on nothing**, for example scenario 7 passing with zero sheets scored. The fix introduced BLOCKED, the hollow-check FAIL, the "must be scored" population, and the rule that a queue with work and no consumer fails the quiet-wait. Runner unit tests went from 76 to 100.
4. **Scoring fixes were written test first.** Each of five fixes has a ledger row with the new tests failing against the old code (3, 1, 2, 2 and 4 failures), then a row with them passing: diff against the last approved revision and approve in order; a failed build marked `failed`; explanations for new entrants; normalise under locks and build from one snapshot; alerts instead of endless waits.
5. **Allocation at 900,000.** A first dry run passed in 52.5 s without the heap cap. Review arithmetic showed the object engine could not fit the compose cap of 160 MB, which would crash-loop and leave the run stuck. The compact engine (D-31) passed at the cap: 65 s, rerun 24.5 s, verify 17 s, peak heap 118 MB.
6. **A ledger parser bug.** The first check rows recorded 117 tests (only the first workspace's summary); correction rows record the true total (817 at that point). The ledger is append-only, so the wrong rows stay with their corrections after them.
7. **First full-stack runs: scenarios 1, 2 and 4 all FAIL, all on integration drift, no invariant violation.** Run 1: the stub SMS, WhatsApp and department simulators had no reset route, and a failed reset is fatal. Run 2: the runner sent a 7-character `Idempotency-Key` where registration requires 8 to 100, so applicants 1 to 9 got 400; the runner's worker pool then kept registering after the first failure, which left 37,715 orphaned events. Run 3 of scenario 1: INV1 PASS, INV10 BLOCKED on routes of services not built yet; the same run exposed a runner bug (a router 404 body counted as a QR verify answer). Fixes: deterministic keys of a valid length, a pool that stops taking work after a failure and settles in-flight calls, the declared pending routes, 60 s for queue purges on reset. Each came with a test.
8. **Scenario 1 PASS** (seed 1, full stack, 104.6 s): INV1 and INV10 PASS, 8 invariants NA (not exercised), nothing BLOCKED. Scenario 2 then failed on the 180 s quiet-wait described above.
9. **Scenarios 2 and 4 PASS on seed 1** after the quiet-wait fixes described under [the five scenarios](#the-five-scenarios), and scenario 1 passed again on the same build.
10. **Lookup.** One repository check failed because the clock lint found `Date` in lookup code and tests; after the fix, 20 unit and 18 integration tests passed. The first load test (one replica through nginx) met its targets only up to about 250 requests per second, so it is recorded as FAIL; nginx then got a kept-alive upstream pool and lookup 3 replicas; the rerun moved the knee up but still misses the top stage of the target, so it is recorded as FAIL too. The figures are in the README.
11. **Scenario 7 FAIL three times, then PASS** on seed 1; the failures were harness problems described above.
12. **Latest check:** `npm run check` exit 0 with 873 unit tests in 36 files after the lookup merge.

## What the tests do not prove yet

- Scenarios 1, 2, 4, 7 and 10 pass on seed 1 only. Seed 2 has scenario 1 PASS and scenario 2 FAIL; seed 42 has not been run. The three-seed gate is not met.
- INV6 and INV9 have no outside check in the runner yet: lookup is built but its runner check is still a stub, and INV9's outside check against the simulator ledgers is not written although notifications is merged. INV10 is checked only over the routes that exist.
- No restart chaos scenario (broker, database or a service restarted mid-flow on the full stack); the platform suite covers broker restarts and process kills at the mechanism level only.
- The load test covers lookup only (`tools/loadtest`: result lookup and card status); nothing says where registration or the upload path starts to shed, and lookup itself has no early refusal of its own.
- The issues listed as open in the README (limiter, callback replay window, card job terminal state, absent correction, intake snapshot, summary overflow, allocation rerun movement) have no failing test committed yet; each fix will come with one.
- The marks oracle against PostgreSQL on 300 random populations was a one-off check whose script is not committed; the committed comparison is the one inside the scoring suite.
