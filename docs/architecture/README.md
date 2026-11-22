# Architecture Docs (explainer class)

**Explainer docs** — "how it works in the code" — per spec `10` §2.
Distinct from `docs/spec/` (normative canon): these describe the system
as built; specs describe what MUST be true.

**Authoring rule:** written as the code they explain lands — never ahead
of it. An explainer written early forks the spec and rots. Exception:
`theming.md` may be written now (the mechanism is already implemented in
`myofficehrm-theme` and moves into `packages/theme` at Phase 0).

## Planned docs

| Doc | Written when | Covers |
|---|---|---|
| `theming.md` | Phase 0 (theme extraction) | token pipeline, scheme model, packages/theme usage |
| `theme-tokens.md` | now — becomes **generated** | hex reference emitted from `colourmap.json` |
| `multi-tenancy.md` | Phase 1 | resolution, client registry, provisioning, migration fan-out (from P0-T7 design doc) |
| `permissions.md` | Phase 1–2 | RBAC + field groups + manager scope as implemented |
| `data-model.md` | Phase 2 | entity tour by domain (catalog vs tenant) |

Add per `10` §2 as features land: api · configuration · workflows ·
reporting · security · development · deployment · plugin-development.
