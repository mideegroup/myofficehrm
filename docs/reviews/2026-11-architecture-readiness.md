# Architecture Readiness Review — 2026-11

<!--
status: normative
version: 0.1
owner: product owner
class: review record — point-in-time gate assessment, not living spec
depends-on: spec 00–17 (full set), myofficehrm-theme base/app-foundation
last-updated: 2026-11-22
-->

Review of the complete spec set (`docs/spec/00–17`) and the implemented
design-system foundation (`myofficehrm-theme`, branch `base/app-foundation`)
against the question: **can the architecture phase be closed?**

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
| Design system & theming | `17` | token taxonomy, scheme model, mechanism, colourMap contract | **implemented** — see below |

### Theme foundation vs spec 17 (verified in code)

| Spec 17 requirement | Status in `base/app-foundation` |
|---|---|
| Semantic token taxonomy, roles only in components | ✅ `index.css` defines full role set; `components/ui/*` reference role utilities only |
| Schemes = named complete token sets; 5-step lt/dk scale, dk inversion | ✅ 15 schemes in `colourmap.json` (default + 14 catalog) |
| Per-scheme neutral ramp on shared lightness ladder | ✅ every scheme carries `neutrals.lt/dk` |
| Global status tokens | ✅ success/warning/destructive defined once, not per-scheme |
| Single source → CSS + TS map generated, not maintained twice | ✅ `scheme-css` Vite plugin emits `virtual:schemes.css` from the JSON; `colours.ts` is the typed accessor |
| Token-write application; attribute-driven; compose with dark | ✅ `applyScheme` sets `data-scheme`; `.dark` independent; pre-paint init in `index.html` |
| Inter bundled, no CDN font | ✅ `@fontsource-variable/inter` |
| Component layer + living reference | ✅ 20 Radix+Tailwind primitives; `/ui` style-guide page |

## Gaps & clarifications found (small; none block Phase 0)

1. **Spec 17 §4 alpha-modifier violations in theme code.** §4 normatively
   prohibits opacity-modifier states, yet present: `button.tsx` hover
   `bg-primary/85`, `bg-destructive/85`; `badge.tsx` status tints
   `border-*/40` + `bg-*/10`; `dialog.tsx` scrim `bg-foreground/40`;
   `table.tsx` `hover:bg-muted/60`; input family placeholder `/70`,
   `ring-destructive/30`. **Resolution:** during extraction to
   `packages/ui` — filled surfaces and hover states move to step-based or
   dedicated solid tokens; decide whether scrim/placeholder get dedicated
   tokens or a §4 carve-out (scrim is defensible; hover states are not).
   Either fix code or amend 17 — do not leave both.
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
5. **Theme repo mixes marketing site + design system.** Extraction
   copies `packages/theme` + `packages/ui` + the `/ui` style guide into
   the monorepo; marketing pages stay behind per `17` §1 (separate
   register/repo). `colourmap.json` MUST move, not fork — the theme repo
   should consume or retire its copy.
6. **Repo does not exist yet.** `D:\git\myofficehrm` is a docs-only
   folder at review time; D16 says specs migrate into the product repo —
   resolved by converting this folder in place when the repo is created
   (owner action: `git init` / GitHub remote, first push is a deliberate
   protected-branch operation).

## What "architecture complete" does NOT mean

- Every detail decided — module specs, the F10 call, the DSL choice, and
  the premium boundary are deliberately deferred *by the specs* to named
  gates. Completeness = nothing unowned remains.
- Code exists — Phase 0 hasn't started. The theme foundation is the only
  implemented artifact, and it is conformant modulo the §4 items above.

## Recommendation

Close the architecture phase. Begin Phase 0 per
`docs/roadmap/phase-0-backlog.md`; treat `00` §6 as the gate register —
re-confirm provisionals first, run the F10 spike early, and let module
specs arrive one phase ahead.
