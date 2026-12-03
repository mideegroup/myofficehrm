## Summary

<!-- What does this PR do, and which spec section / issue / backlog card
     does it implement? (e.g. "P5-T4 — workflow SLA reminders", spec 09 §7) -->

## Checklist

- [ ] Spec/issue referenced above; the change matches the spec's intent
- [ ] `CHANGELOG.md` row added (and `docs/README.md` changelog row)
- [ ] Touched specs have bumped header `version` + `last-updated`
- [ ] Tests added/updated per `docs/spec/08` DoD (RLS isolation, tenant
      resolution, field-group, and auth paths carry security tests)
- [ ] `pnpm turbo build typecheck lint` + `pnpm test` + `pnpm format:check` pass
- [ ] Boundary rules respected — no cross-domain table reads, no new
      driver imports outside `shared/`/`db-*` (see `AGENTS.md`)
- [ ] Business-schema migrations are expand-contract only
- [ ] Seeds/fixtures contain fictional data only — no real personal data
      (`docs/spec/10` §8)

## Notes for reviewers

<!-- Anything non-obvious: design rulings, deferred work, blast radius -->

---

**Security fixes:** do not describe exploit details in this public PR —
coordinate via `security@mideegroup.com` (see `SECURITY.md`).

**External contributors:** the CLA bot will ask you to sign
`CLA.md` before this PR can merge — it's what keeps the open-core +
premium dual-license model viable.
