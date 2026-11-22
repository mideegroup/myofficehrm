# Architecture Readiness Review — 2026-11

<!--
status: normative
version: 0.2
owner: product owner
class: review record — point-in-time gate assessment, not living spec
depends-on: spec 00–17 (full set)
last-updated: 2026-11-22
-->

> Scoped to the spec review 2026-11-22 — findings against the external
> design-system POC were elided; the unabridged report is archived outside
> this repo.

Review of the complete spec set (`docs/spec/00–17`) against the question:
**can the architecture phase be closed?**

## Verdict

**Yes — the architecture phase is complete, conditional on executing the
Phase-0 gates the specs already schedule.** The remaining items are
execution gates with named owners and deadlines, not unresolved
architecture. Nothing found in review requires reopening a decided or
frozen decision.

The declaration stands when these gates run — they are the spec's own plan,
not new work invented by this review:

1. F10 ORM spike (Phase 0) → decision recorded in `adr/0003` + `00` §6.
2. Provisional-decision re-confirmation sweep (spec 09 §2) — owner
   re-confirms every `provisional` entry in `00` §6 at Phase-0 start.
3. Module-level specs authored one phase ahead into `docs/spec/modules/`
   (see `docs/roadmap/development-roadmap.md` §spec-authoring).

## Evidence — spec coverage × implementation status

| Area | Spec of record | Coverage | Foundation status |
|------|----------------|----------|-------------------|
| Vision, boundaries, decision governance | `00` | normative; frozen non-negotiables + full decision log | — |
| V1 scope | `01` | normative; success criteria testable | — |
| Stack, modules, tenancy, BFF | `02` | NestJS/React decided (F9/F11); module buckets + boundary rules written into root `AGENTS.md` | not built — Phase 0 |
| Two-DB data model | `03` | catalog + tenant entity sets specified incl. sensitive-data groups, conventions, multi-DB migration rules | not built — Phase 1 |
| Config & UI engine | `04` | field types, form/layout/menu/dashboard/theme builders, config lifecycle | tokens exist; engine Phase 4 |
| Module map + pipeline contracts | `05` | every module versioned + edition-tagged; cross-module data flow contractual | — |
| Workflow/reporting/integration | `06` | engine model, outbox, query governor, provider interfaces | Phase 5 |
| Security & compliance | `07` | authn/authz, field groups, isolation, encryption, audit, plugin security | Phase 1–2 |
| Testing & DoD | `08` | test layers incl. contract/compat + security tests; CI shape; DoD | CI Phase 0 |
| Phases & task template | `09` | build order + per-task contract | — |
| OSS repo docs & license | `10` | repo file list, CLA policy, SBOM/release policy | Phase 0 (repo bootstrap) |
| Commercial model | `12` | edition boundary, entitlement, pricing model | Phase 7 |
| ESS/BFF public contract | `13` | surface, versioning, capability negotiation, auth, conventions | Phase 7 (BFF thin slice may seed earlier) |
| Deployment & operations | `14` | three topologies, provisioning, migration fan-out, metering, backups, demo ops | Phase 0–1 partial, SaaS Phase 7 |
| Payroll strategy | `15` | engine model, pack contract, jurisdiction picks (LK free / AU premium) | Phase 7 |
| Mobile | `16` | pairing, auth, offline, push relay, distribution | V1.5 (closed repo) |
| Design system & theming | `17` | token taxonomy, scheme model, mechanism, colourMap contract | POC-verified; ports to `packages/theme` + `packages/ui` at P0-T3 |

## Gaps & clarifications found (small; none block Phase 0)

1. **Spec 17 §4 alpha-modifier states in the design POC.** §4 normatively
   prohibited opacity-modifier states; the POC's primitives used them for
   hover fills, status tints, scrim, placeholder, and rings.
   **Resolved 2026-11-22:** spec `17` §4 amended (v0.2) — enumerated
   exception table for non-hover cases; hover states move to step-based or
   dedicated tokens at extraction (P0-T3).
2. **Spec 09 Phase-3 vs Phase-5 workflow ambiguity.** Leave ships
   approvals in Phase 3; the "internal workflow engine" is Phase 5.
   Reading consistent with `06` §1 (one approval abstraction): Phase 3
   ships a minimal `WorkflowInstance`/`WorkflowTask` linear-approval core;
   Phase 5 expands it into the full trigger→condition→action engine.
   Confirm and record when `docs/spec/modules/leave.md` is authored.
3. **ESS web portal contract choice.** Whether the ESS *web* portal
   consumes the `13` BFF contract (dogfooding) or platform REST is not
   stated. Clarify at Phase 3 (Leave/ESS build); does not block Phase 0.
4. **Tracked open decisions (owned, scheduled — not gaps):** F10 ORM
   (Phase-0 spike → `adr/0003`); D-th-4 `ThemeToken` shape (with `03` §7
   detail); `CustomFieldValue` polymorphic shape (`03` §7 — Phase-4
   evaluation); `15` §5 formula-DSL choice + rounding matrix (payroll
   build); D2b post-V1.5 premium boundary (before statutory pack #2);
   D-th-1 launch picker size (provisional 3–4 vetted schemes — 15 exist
   in the catalog, picker curates).
5. **Repo does not exist yet.** `D:\git\myofficehrm` is a docs-only
   folder at review time; D16 says specs migrate into the product repo —
   resolved by converting this folder in place when the repo is created
   (owner action: `git init` / GitHub remote, first push is a deliberate
   protected-branch operation).

## What "architecture complete" does NOT mean

- Every detail decided — module specs, the F10 call, the DSL choice, and
  the premium boundary are deliberately deferred *by the specs* to named
  gates. Completeness = nothing unowned remains.
- Code exists — Phase 0 hasn't started. The external design-system POC is
  the only implemented artifact; its `17` §4 items resolve at extraction
  (P0-T3).

## Recommendation

Close the architecture phase. Begin Phase 0 per
`docs/roadmap/phase-0-backlog.md`; treat `00` §6 as the gate register —
re-confirm provisionals first, run the F10 spike early, and let module
specs arrive one phase ahead.
