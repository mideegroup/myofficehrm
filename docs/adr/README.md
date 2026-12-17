# Architecture Decision Records

ADRs record *significant* decisions — context, options, consequences —
at the moment they are decided.

## Governance (read first)

- **`00` §6 remains the live index.** The decision log holds every
  decision's ID, status, value, and spec of record. An ADR is the
  *record* of a decision; the log is the *index and state*. One home
  each — a decision never lives only in an ADR, and ADRs never silently
  diverge from the log. Every ADR MUST name the `00` §6 ID it records.
- New ADRs are written **at decision time** (open → decided). The first
  live one is `0003-orm-selection` (F10 spike output).
- Backfill ADRs (0001, 0002) are *thin records* — the normative
  reasoning already lives in the specs; they index it, they do not
  restate it. No full backfill program — spec docs carry the history.
- Status lifecycle mirrors `00` §6: proposed → accepted → superseded.
  A superseding ADR points at what it replaces; the old file is edited
  to `superseded by NNNN`, never deleted.

## Index

| # | Decision | `00` §6 | Status | Date |
|---|----------|---------|--------|------|
| 0001 | Tenant strategy — DB-per-tenant + catalog | F6, F7, F12–F14 | partially superseded by 0007 | 2026-11-22 |
| 0002 | Authentication model — per-tenant credentials + web/BFF flows | F7, F8, D7 | superseded by 0008 (was accepted backfill, amended by 0007) | 2026-11-22 |
| 0003 | ORM selection — Prisma vs Drizzle | F10 | accepted — Drizzle | 2026-11-23 |
| 0004 | Tenant resolution & scoped-executor design | F6/F7/F13 mechanics | accepted — amended by 0008, 0010 | 2026-11-24 |
| 0005 | Entitlement mechanism | D4 | accepted | 2026-11-24 |
| 0006 | Auth token & secret mechanics | D7 detail, F8 detail | accepted — amended by 0008 | 2026-11-24 |
| 0007 | Tenant data placement — shared business DB + PostgreSQL RLS | F6, F7, F13, F14 | accepted — amended by 0008 (F7), 0010 (placement) | 2026-11-23 |
| 0008 | Global accounts & two-step tenant token exchange | F7, F8, F13, D7, D20 | accepted | 2026-12-12 |
| 0009 | Tenant security principals & referential actor integrity | D23, D25 | accepted — D25 generalized by 0011 | 2026-12-12 |
| 0010 | Tenant placement routing seam | D24 (F3/F6 detail) | accepted | 2026-12-12 |
| 0011 | Employment-scoping framework | D26 (generalizes D25) | accepted | 2026-12-18 |

Later ADR slots deliberately unnumbered until their module specs exist:
`CustomFieldValue` shape and `ThemeToken` shape (Phase-4), payroll DSL +
rounding + function registry and pack signing (Phase-6/7), SDK
compatibility policy (pre-commercial). Written at decision time per the
governance rule above.

## Template

```markdown
# NNNN — <Decision Title>

<!--
status: proposed | accepted | superseded by NNNN
decides: 00 §6 <ID>
spec-of-record: <spec doc(s) that own the normative detail>
date: YYYY-MM-DD
-->

## Context
What forces the decision; constraints; the spec sections that frame it.

## Decision
The chosen option, stated plainly.

## Options considered
Alternatives with the decisive trade-offs.

## Consequences
What this makes easier, harder, or forbidden; follow-on work it creates.
```
