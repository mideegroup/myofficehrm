# Phase 3 review — Leave, approval workflow, ESS, notifications, and Phase-4 spec readiness

**Reviewed range:** `c23318d384ffdb535609f055dec55958b04fb89b` (post-Phase-2/pre-Phase-3 boundary, PR #61) through `e48add957448805d09fceb337cc8b50352f44536` (P3-T10 / PR #76), covering P3-T1 through P3-T10.  
**Review date:** 2026-11-29.  
**Method:** phase-level review only. Per-card diffs were not re-reviewed; this pass checked cross-card seams, spec/spec and spec/implementation consistency, deferral tracking, migration/security posture, empirical infrastructure evidence, tenancy behavior, environmental hygiene, and Phase-4 readiness.

## Executive summary

Phase 3 is functionally strong on local evidence: the clean-export cold gate passes; PostgreSQL 18 migrations converge through `0073`; the DB-backed leave/workflow/notification/BFF suites pass apart from one date-dependent assertion; owner-tier erasure coverage passes; the canonical compose/e2e deployment provisions two tenants and runs the browser suite green after the disposable lane's rate-limit window resets; the leave e2e path exercises request submission, approval, rejection, drafts, attachments, notifications, module gating, and tenant denial end-to-end.

Phase-3 sign-off is nevertheless **blocked by hosted CI evidence**. Every examined Phase-3 merge PR (#62–#70 and #76) has the required `gate` job failed, with the expensive downstream lanes skipped. That is the same B1-class gap recorded in the Phase-1 review: merge decisions are not backed by the pipeline shape required by `docs/spec/08-Testing-and-Definition-of-Done.md` §8. The exact hosted failure could not be established because the historical job logs/artifacts were unavailable, but the observed check state is unambiguous.

The implementation's migration and tenancy posture is otherwise good: all twelve Phase-3 business tables inspected have RLS + FORCE + tenant-isolation policies; grants are deliberately narrow, including append-only-ish notification/findings postures and the column-limited `leave_policies.effective_to` update grant; the erasure suite passes. No cross-tenant leave leak was observed in the service-level or browser-level tests.

The main phase-level implementation risk is not basic correctness but operational assurance: one integration suite intentionally poisons a shared global audit chain and is permanently red on rerun; one leave assertion is calendar/timezone dependent; the workflow replay seam has an authorization-order inconsistency on the task-bound route; several recorded deferrals still lack an owning backlog disposition; and large-scale behavior remains only partially characterized.

## Findings by severity

### Blocker

#### B1 — Hosted CI is red on every examined Phase-3 merge, so the required merge evidence does not exist

`docs/spec/08-Testing-and-Definition-of-Done.md:85-101` requires the pipeline taxonomy: fast `gate`, then parallel `checks`, `integration`, `contract`, `e2e`, `security-sbom`, and `images`, with branch protection requiring every lane green. The workflow implements that dependency shape in `.github/workflows/ci.yml:40-67` (`checks` and `integration` both `needs: gate`).

Observed hosted state for the Phase-3 merge PRs:

- PR #62, #63, #64, #65, #66, #67, #68, #69, #70: `1 passed, 1 failed, 0 pending, 7 skipped`; `gate` failed.
- PR #76: `0 passed, 1 failed, 0 pending, 7 skipped`; `gate` failed.

The skipped downstream lanes mean there is no hosted matrix, integration, contract, e2e, security/SBOM, or image evidence for these merges. Local evidence in this review is strong, but it is not a substitute for the pipeline required by spec 08. Historical logs could not be retrieved (`BlobNotFound`/404 on the examined gate job), so the exact original failure remains unverified; the check outcome itself is verified.

**Recommendation:** repair/verify the hosted gate first, rerun the full workflow on the current `development` head, and only then treat Phase 3 as signed off. This must precede Phase-4 implementation.

### Should-fix

#### S1 — `platform-audit.integration.spec.ts` is green only once per database and permanently red on rerun

The file header explicitly says the tamper test permanently poisons the shared global chain and that a rerun needs a fresh schema (`apps/api/src/catalog/audit/platform-audit.integration.spec.ts:31-44`). That design is now empirically confirmed:

- first run on the disposable PostgreSQL 18 schema: **4/4 passed**;
- immediate second run on the same database: **1 passed, 3 failed**, with the chain verifier returning `ok=false` before each tamper-dependent assertion.

This is no longer merely a “pre-existing environmental” note: it is a suite-design property. A permanently red rerun violates the phase's test-hygiene expectations and makes local/CI signal dependent on invisible database history. By contrast, `invite.integration.spec.ts` passed **8/8** on the same disposable schema with `PROVISIONING_SETUP_TOKEN` aligned.

**Recommendation:** isolate the platform-chain suite per run (fresh schema/database per run, or a test-scoped chain fixture) rather than relying on operator knowledge. If global-chain poisoning is inherently required, split the destructive tamper case into a dedicated job that owns a disposable database.

#### S2 — A leave integration assertion is date/timezone dependent and is currently red around the UTC/Colombo week boundary

The leave fixture derives “next Monday” in UTC (`apps/api/src/leave.integration.spec.ts:498-508`) while the fixture entity and work schedule use `Asia/Colombo` (`apps/api/src/leave.integration.spec.ts:394-403`, `apps/api/src/leave.integration.spec.ts:550-567`). The approval test then asserts `onLeaveApplied === false` for a request “next week” (`apps/api/src/leave.integration.spec.ts:4061-4076`).

Observed on the disposable PG18 database at 2026-11-29 UTC evening: the DB-enabled five-file lane was **92/93 passed**; the single failure was this assertion because Colombo had already entered Monday while UTC was still Sunday. The failure is therefore time-dependent test fragility, not evidence of a product defect. It will disappear and reappear depending on when the suite runs.

**Recommendation:** derive the test date from the same business timezone and `businessTodayFor` semantics as the implementation, or freeze/inject the business clock in the fixture. This should be fixed before Phase 4 because otherwise the strongest DB suite has intermittent false-red signal.

#### S3 — Task-bound keyed replay can answer before authority, contrary to the leave contract's “key is not a credential” ruling

`docs/spec/modules/leave.md:810-820` records that an idempotency key alone is not a credential: replay answers only to the original decider (`task.decidedBy`) or a §9.2-authorized reader; anyone else receives the same 404. The request-bound implementation follows that ruling in `apps/api/src/hrm/leave/leave.service.ts:3064-3087`.

The shared core does not. In `apps/api/src/shared/workflows/workflow-core.service.ts:393-418`, a matching stored key returns the recorded task outcome before any authority comparison; the comment explicitly says `createdBy`/`decidedBy` is never compared for the replay. The task-bound route uses that core after resolving the task (`apps/api/src/hrm/leave/leave.service.ts:3719-3757`), while its own contract says unauthorized decide must answer `APPROVAL_NOT_ASSIGNED` and a decided task must answer `409 APPROVAL_TASK_STATE` (`apps/api/src/hrm/leave/leave.service.ts:3723-3727`; `docs/spec/modules/leave.md:1010-1020`). Because `decideLeg` routes keyed retries into `core.decide` before the ordinary state/authority path, an unauthorized caller who knows or guesses both a task id and a client-chosen key can receive the recorded request outcome instead of the contract denial.

This is a read/disclosure weakness rather than a second write: the replay branch cannot mint a second ledger or audit write. It is still inconsistent with the recorded security posture and with the explicit warning that client-chosen keys are guessable.

**Recommendation:** make the task-bound replay apply the same original-decider/authorized-reader gate before returning the recorded outcome, or amend the spec explicitly if a different task-bound posture is intended. Add a negative test for “foreign principal + correct key + task id”.

#### S4 — The deferral ledger is still incomplete for recorded Phase-3 decisions

The required pattern is that every recorded ruling lands in a backlog disposition, a D-P3/D-P4 card, or Phase-4's inherited gate. Two clear gaps remain:

1. **Per-type leave years.** `docs/spec/modules/leave.md:273-281` records per-type `yearStart` as a deferred follow-on, but no owning D-P3/D-P4 card was found. `D-P3-4` covers only mid-flight migration semantics for the existing tenant-level `leave.yearStart` and explicitly excludes per-type leave years (`docs/roadmap/phase-3-backlog.md:1348-1366`). Phase-4's inherited gate carries D-P3-1, D-P3-2, and D-P3-4, but not this item (`docs/roadmap/phase-4-backlog.md:91-104`). `leave.md` §16 also lists per-type leave years among non-goals (`docs/spec/modules/leave.md:1251-1254`) without a backlog home.
2. **`checklists.md` authorship.** The modules index says `checklists.md` is authored in the Phase-3 tail and gates Phase-4 checklists (`docs/spec/modules/README.md:13-19`). Phase-3's D-P3-5 repeats that expectation (`docs/roadmap/phase-3-backlog.md:1415-1416`). Phase-4 P4-T11 correctly gates checklist implementation on the spec being authored (`docs/roadmap/phase-4-backlog.md:459-462`), and P4-T12 says checklist implementation is out of scope because the spec is its own card (`docs/roadmap/phase-4-backlog.md:511-512`). However, no actual authorship card was found in either backlog. At `development` head the file is still absent.

**Recommendation:** before Phase-4 implementation, add explicit dispositions/cards for per-type leave years and `checklists.md` authorship, and sweep `leave.md` §16 plus the post-review rounds for any other recorded-but-unowned deferrals. This is precisely the B2-class tracking risk the phase review was asked to catch.

#### S5 — The implementation relies on a `leave.cancelled.system` payload fact that the event contract does not specify

`docs/spec/modules/leave.md:1085` specifies `leave.cancelled` as carrying `cancelledBy, reason`; §12.2's recipient table distinguishes self/admin cancellation (`docs/spec/modules/leave.md:1115-1118`). The implementation additionally emits a trusted `system` boolean (`apps/api/src/hrm/leave/leave.service.ts:2493-2511`) and the notification derivation uses it to distinguish system-driven cancellation from self/admin cancellation (`apps/api/src/hrm/notifications/notifications.service.ts:274-315`).

That may be the right implementation, but the contract has not been amended to say the field exists, who may set it, or how consumers must treat it. A downstream consumer implementing only §12.1/§12.2 cannot reliably reproduce the recipient split.

**Recommendation:** amend leave.md §12.1/§12.2 with the `system` flag's semantics and trusted-producer rule, or remove the derivation dependency and implement the split only from fields already in the contract.

### Nit

#### N1 — Immediate e2e reruns can be red because the auth rate-limit bucket persists in the compose database

The e2e lane deliberately sets `AUTH_RATE_LIMIT_MAX=50` because all proxied calls share one client-IP bucket (`tooling/e2e/compose.env:62-66`), while the README says reruns without `down -v` must converge (`tooling/e2e/README.md:60-67`). A first full run ended **28 passed / 2 failed**, with both failures being HTTP 429 login rate limits. After waiting for the rate-limit window and rerunning only `screen-patterns.spec.ts`, **3/3 passed**. The product behavior is correct; the lane documentation/setup does not make the rerun boundary obvious.

**Recommendation:** document that immediate full reruns require waiting out the auth window or recreating the lane, raise the test-lane cap, or reset the bucket in `globalSetup`.

#### N2 — P3-T10's evidence block still reads as a completion template rather than evidence

`docs/roadmap/phase-3-backlog.md:1282` still says “**Evidence (on completion):** commit pointer + the index diff.” The work clearly landed (PR #76 / `e48add9`), but the backlog's own evidence convention was not filled in. This is bookkeeping rather than product risk, but it weakens the deferral/evidence ledger this phase depends on.

## Verified strengths

| Area | Commands / probes run | Observed result |
| --- | --- | --- |
| Clean cold gate | `pnpm install --frozen-lockfile`; `pnpm turbo build typecheck lint`; `pnpm test`; `pnpm format:check` in a clean export | Install succeeded (622 packages). Turbo build/typecheck/lint: **45/45 tasks successful**. Tests: **31/31 tasks successful**; API suite in the cold lane: **201 passed, 348 skipped** because DB env vars were absent. Prettier: **all matched files use Prettier code style**. |
| Fresh PostgreSQL 18 migration convergence | `pnpm -F @myofficehrm/db-business migrate bootstrap`, then `apply`, `coverage`, `isolation`, `compat`, `drift`, `status` against the pinned `postgres:18` image | Bootstrap completed; migrations converged through **`0073_business_consistency_findings.sql`**; coverage/isolation/compat/drift/status all passed; final status reported **73 applied / 0 pending**. |
| DB-enabled domain suites | `vitest run` for `leave.integration.spec.ts`, `leave-sweeps.integration.spec.ts`, `workflows.integration.spec.ts`, `notifications.integration.spec.ts`, and `bff.integration.spec.ts` with real `BUSINESS_DATABASE_URL`/`CATALOG_DATABASE_URL` | **92/93 tests passed**. The only failure was the date/timezone-dependent `onLeaveApplied` assertion recorded as S2. |
| Owner-tier erasure posture | `vitest run src/erase.integration.spec.ts` with real DB env vars | **7/7 passed**, including manifest-driven owner-tier erasure coverage on the migrated schema. |
| Migration security posture | SQL inspection of `pg_class`/`pg_policy` and `information_schema` grants for the twelve Phase-3 tables | `leave_types`, `leave_policies`, `leave_entitlements`, `leave_balances`, `leave_requests`, `leave_adjustments`, `workflow_instances`, `workflow_tasks`, `notifications`, `notification_preferences`, `notification_templates`, and `consistency_findings` all have **RLS enabled, FORCE enabled, and tenant-isolation policies**. `consistency_findings` grants only SELECT/INSERT/UPDATE at table level with DELETE revoked; `notifications` has SELECT/INSERT/UPDATE and no DELETE; `leave_policies` exposes UPDATE only on `effective_to` as designed. |
| Docker compose smoke/provisioning | `docker compose -p e2e -f docker-compose.yml -f tooling/e2e/compose.override.yml --env-file tooling/e2e/compose.env up --build -d`; HTTP and SQL probes | api/postgres/clamd healthy, web up; `/` and `/api/health` returned 200 through the web origin; catalog contained active `e2e-alpha` and `e2e-beta`; the seeded business schema included leave types and `leave.yearStart = "01-01"`. |
| Seed convergence | `node dist/seed.js refresh --tenant <e2e-alpha uuid>` inside the running api container | Seed refresh completed successfully and returned the tenant admin user id without error. |
| Browser e2e | `pnpm exec playwright test` in `tooling/e2e`; targeted rerun of `tests/screen-patterns.spec.ts` after the auth rate-limit window | Full run: **28/30 passed**, with both failures being 429 rate limits rather than product assertions. Targeted rerun after the window: **3/3 passed**, so every browser scenario passed across the two runs. Leave scenarios passed end-to-end, including submit/approve/reject, drafts, attachments, notifications, pool decision, module-false denial, and ESS/admin affordance gating. |
| Cross-tenant behavior | DB-backed leave integration suite plus browser `deny.spec.ts` / org deny matrix | No foreign-tenant enumeration or mutation was exposed in the tested paths. Tenant A leave types/policies/requests were invisible or 404 to tenant B, and browser/API denial tests for foreign credentials/tokens passed. |
| Notification derivation end-to-end | DB-backed notification suite plus e2e leave notification scenarios | Notification integration tests passed. Browser tests verified the requester sees `leave.approved`, unread/read state changes, and approved self-cancel notifies the assignee. |
| Presence sweep enumeration | Code inspection after the recorded scale review item | The current implementation pages employees in chunks of 500 for both accrual and presence (`apps/api/src/hrm/leave/leave-sweeps.service.ts:1209-1234`); the old unconditional 10k-row trust/cap pattern is not what the current code does. |

## Cross-card consistency notes

No finding was taken on the following mandated checks because the implementation and specs are internally consistent or the item is already explicitly tracked:

- The `documents` notification category is an additive category, and `03` §8's category list is open-ended; `leave.md` records the addition explicitly.
- Draft overlap posture is consistent: drafts may overlap working state, are not checked at create, and are excluded from submitted/approved candidate sets (`docs/spec/modules/leave.md:462-468`).
- Zero-materialized balances are consistent with the ESS contract posture: eligible types remain requestable and `available` is derived rather than stored (`docs/spec/modules/leave.md:546-559`, `docs/spec/modules/leave.md:979`).
- The subject-registry binding shape is present: leave registers `leaveRequest`/`leave.request`/`leave:approve`/`leaveApprovals`/`leave:read`; the workflow core remains vocabulary-free.
- Parked mint creates no notification; requester-of-record resolution uses the subject employee's linked user rather than mutable `createdBy`; preference suppression and event-id dedupe are implemented at derivation time.
- `consistency:read` is intentionally seeded as its own read-only key because the findings surface spans leave and employee assertions (`packages/db/business/src/seed.ts:172-177`). No canon contradiction was found.
- `consistency_findings` has no lifecycle visibility columns, but its journal/append-only posture is consistent with the checker design and `03` §12's integrity posture; the REVOKE DELETE posture is implemented and verified.

## Phase-4 readiness

`docs/spec/modules/config-engine.md` is broadly coherent as a Phase-4 target, and `docs/roadmap/phase-4-backlog.md` covers the major spec surfaces through P4-T1..P4-T12. The F-CONFIG dispositions are plausible: F-CONFIG-2/3 are assigned to P4-T1, F-CONFIG-5 to P4-T6/P4-T9, and F-CONFIG-1/4/6 are informational mirrors rather than independent implementation cards.

Readiness is conditional, not clean: the hosted CI blocker must be discharged, the deferral ledger gaps in S4 must be closed, and the `checklists.md` authorship owner must exist before P4-T11 can honestly evaluate its checklist gate.

## Ordered recommendations

**Before Phase-4 implementation**

1. Restore and prove hosted CI green on current `development` (B1). Treat this as the first Phase-4 gate item.
2. Fix the permanently-red platform audit rerun design (S1) and the date/timezone-dependent leave assertion (S2) so the base suite is deterministic.
3. Close the task-bound replay authorization inconsistency and add the foreign-principal replay test (S3).
4. Reconcile the deferral ledger: add owners/dispositions for per-type leave years, `checklists.md` authorship, and any other §16/post-review rulings without a card (S4).
5. Amend the cancellation event contract for the trusted `system` flag or remove the implementation's dependency on it (S5).

**Legitimate deferrals / pre-production hardening**

1. Run synthetic scale probes before production scale-out: a large pending-task inbox, many leave types × employees for accrual, populated-tenant consistency scans, and notification fan-out volume. Static shapes are known (axis-3 full-pending enumeration, accrual's nested type×employee loop, one-transaction consistency scans), but this review did not establish empirical timings at scale.
2. Probe scheduled-job behavior in a live or long-running deployment; this review verified job logic in tests, not scheduler behavior over days.
3. Decide whether e2e's rate-limit window should be reset by harness design or merely documented (N1).
4. Fill P3-T10's evidence block and keep future “evidence on completion” placeholders out of merged cards (N2).

## Coverage note

Verified locally: clean cold gate; fresh PG18 migration convergence through 0073; migration coverage/isolation/compat/drift/status; DB-backed leave, sweeps, workflows, notifications, BFF, invite, platform-audit, and erase suites; Docker compose provisioning and seed refresh; browser e2e across Chromium; SQL-level RLS/grant inspection; cross-tenant behavior in the tested service and browser paths.

Not verified or only partially verified:

- **Hosted CI lane content:** check states were inspected, but historical logs/artifacts were unavailable, so the exact original gate failure is unknown. The downstream matrix/e2e/security/image lanes did not run on the examined PRs.
- **Large-scale empirical behavior:** no synthetic 1k/10k/100k-row probe was executed. Scale observations in this report are static shape checks plus existing-test behavior, not benchmark evidence.
- **Scheduled jobs in a live deployment:** job consumers were tested directly; long-running scheduler cadence, restart behavior, and multi-day convergence were not observed.
- **Seed drift beyond convergence:** `seed refresh` completed successfully on the e2e alpha tenant, but no deliberate drift-corruption probe was run.
- **PostgreSQL versions other than 18:** the project-pinned PostgreSQL 18 image was used. A system PostgreSQL 14 attempt failed at migration `0016` on `NULLS NOT DISTINCT` syntax; PostgreSQL 14 is not evidence of a product defect because the documented/pinned target is PostgreSQL 18.
- **Review scope:** product code was not modified, and no branch/commit was created. The deliverable is this uncommitted review file.

## Disposition update — 2026-11-30 (`feature/p3-review-fixes`, prepared uncommitted)

The review findings were dispositioned as follows:

| Finding | Disposition |
|---|---|
| B1 — hosted `gate` failure | **Account-level, not in-repo.** The PR #76/`e48add9` gate job `141465468420` completed in two seconds with zero steps, `runner_id: 0`, no runner name/group, and one check-run annotation: “The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings.” This exactly matches the Phase-1 billing/spending-limit annotation. Owner action required: settle the failed payment or raise the Actions spending limit, then rerun the full workflow on the current `development` head and require every downstream lane before Phase-4 implementation. No code workaround is appropriate. |
| S1 — platform audit rerun poisoning | **Fixed in-repo.** The destructive tamper case now proves the forged row inside one transaction through `PlatformAuditWriter.verify(tx)` and deliberately rolls it back; the shared append-only chain is never permanently poisoned. Proof: two consecutive suite runs on the same scratch PostgreSQL 18 database were both green, 4/4 then 4/4. |
| S2 — timezone-dependent leave assertion | **Fixed in-repo.** `nextMonday` derives from the fixture's `Asia/Colombo` business date, and the approval-path test freezes a Date-only clock on the UTC/Colombo week boundary that previously reproduced the false-red. Proof: `leave.integration.spec.ts` passed 59/59 on the scratch database. |
| S3 — task-bound replay authorization | **Fixed in-repo at the leave composition.** The core remains vocabulary-free. `decideLeg` binds a task-bound replay to the addressed task and trusts a replay-hit only for the original decider or a §9.2-authorized reader. A foreign principal with the correct key receives the task-bound contract denial (`409 APPROVAL_TASK_STATE` for the necessarily already-decided task); positive controls cover the original decider and an authorized reader. Proof: the targeted BFF replay test passed on the scratch database. |
| S4 — deferral-ledger gaps | **Dispositioned.** D-P4-7 owns per-type leave years; D-P4-8 owns `checklists.md` authorship as a standalone Phase-4 prerequisite before P4-T11 checklist scope. The §16/§17/post-review sweep result is recorded in `phase-4-backlog.md`; no additional unowned implementation deferral was found. |
| S5 — `leave.cancelled.system` contract fact | **Documented.** `leave.md` §12.1 carries the field and §12.2 records its trusted producer-only semantics and consumer use; header bumped to v0.9.1 / 2026-11-30. |
| N1 — e2e immediate rerun rate limit | **Fixed in the harness.** The limiter is process-memory, so there is no SQL state to reset. `globalSetup` restarts the disposable lane's api container and waits through the proxy before seeding; the README records the decision. Proof: two immediate back-to-back Chromium runs were both green, 30/30 then 30/30. |
| N2 — P3-T10 evidence placeholder | **Filled.** The evidence block names PR #76/`e48add9` and the actual index/docs diff. |

The review's own legitimate deferrals were considered and remain deferred unchanged: synthetic scale probes, live-scheduler observation, PostgreSQL-version compatibility beyond the pinned PostgreSQL 18 target, and seed-drift probes. No D-P3/D-P4 scope was expanded by this disposition card.
