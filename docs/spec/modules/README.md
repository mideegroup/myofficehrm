# Module Specs

Per-module detail specifications — normative, same conventions as the
canon (header block, MUST/SHOULD, `depends-on` pointing at canon docs —
module specs detail, they never re-decide decisions in `00` §6).

**Authoring rule (roadmap §3):** a module spec is normative before its
build phase starts; authored during the *preceding* phase — spec one
phase ahead.

## Schedule

| Spec | Author during | Gates build of | Status |
|---|---|---|---|
| `employee-core.md` | Phase 1 tail | Phase 2 — Employee Core | **authored** (P1-T13) |
| `leave.md` | Phase 2 | Phase 3 — Leave | **authored** (P2-T12) |
| `config-engine.md` | Phase 3 | Phase 4 — Config & UI engine | **authored** (P3-T10) |
| `checklists.md` | Phase 3 tail | Phase 4 — checklists/onboarding-offboarding | scheduled (D-P3-5 pull-forward — not Phase-3 gate scope) |
| `workflow-reporting.md` | Phase 4 | Phase 5 — Workflow + reporting | **authored** (P4-T12) |
| `attendance.md` | Phase 5 | Phase 6 — Attendance V1.1 | **authored** (P5-T11) |
| `payroll-engine.md` | Phase 6 | Phase 7 — payroll engine | scheduled |
| `statutory-pack-contract.md` | Phase 6 | Phase 7 — pack interface | scheduled |
| `ess-bff-impl.md` (optional) | Phase 6 | Phase 7 — BFF impl | only if `13` needs an impl-side companion |

Not needed as module specs: ESS contract (spec `13` is the contract),
mobile (spec `16`), platform/tenancy (specs `02`/`03`/`14` carry it).
