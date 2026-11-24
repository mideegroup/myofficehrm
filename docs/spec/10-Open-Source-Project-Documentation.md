# myOfficeHRM — Open-Source Project Documentation

<!--
status: normative
version: 0.5
owner: product owner
depends-on: 00 (D1 license — decided; LICENSE+CLA text due at publication; D16 docs home)
last-updated: 2026-11-24
-->

## 1. Required Repository Files

`README.md` · `LICENSE` (core — see §5; the commercial license lives in the
private `myofficehrm-premium` repo, not this one) ·
`CONTRIBUTING.md` · `CODE_OF_CONDUCT.md` · `SECURITY.md` · `CHANGELOG.md` ·
`CLA.md` + CLA-assistant config · `TRADEMARK.md` · `.env.example` ·
`docker-compose.yml` · **`AGENTS.md`** — project rules for AI development
agents (module conventions, tenancy rules, DoD pointer to `08`); required,
this codebase is built partly by agents (`01` §2).

## 2. Recommended Documentation

`docs/` in the product repo (`00` D16 — this planning set migrates there at
repo creation so specs version with code): architecture · database · api ·
configuration · themes · workflows · reporting · security · development ·
deployment · plugin-development · **decision log export** (`00` §6 stays
the live copy or moves wholesale — one home, not two).

## 3. README Requirements

What the project is (name: **myOfficeHRM** — `00` F1) · features ·
screenshots · stack · quick start · docker install · demo credentials ·
configuration · API (platform + `13` ESS contract) · editions (community vs
premium — `12`) · contribution · license.

## 4. CONTRIBUTING.md

Dev setup · branching · coding standards · testing requirements · PR
requirements · commit expectations · architecture expectations (`02`,
`03`) · how to add modules/config capabilities · **CLA requirement**: every
PR signs the CLA (bot-enforced) — without it the commercial dual-license
dies (`12` §2). State this plainly; surprise CLAs breed resentment.

Named high-value contribution surfaces: **statutory packs** (`15`) and
**language packs** — both are data+rules contributions, reviewable via
golden vectors and translation QA respectively.

## 5. LICENSE

**Decided (`00` D1): AGPL-3.0 core + CLA + commercial terms on premium
packages** (private packages, D17). LICENSE + CLA text written at
publication; CLA-assistant enforced before any external PR.

Do not copy a license file in "temporarily" — the first public commit sets
the terms for every contribution after it. Rejected: MIT/Apache (no SaaS
protection); BSL (not OSI-approved, breaks the open-source claim — `12` §2).

## 6. SECURITY.md

Supported versions · how to report vulnerabilities · what to include ·
responsible-disclosure expectations · security boundaries (`07`) · **no
sensitive vulnerability details published before remediation** · target
response SLAs for triage.

## 7. Developer Quick Start

Prerequisites → clone → install → env → PostgreSQL → **catalog + business
migrations** (`03` §11 — two schema sets, one physical DB suffices) → seed
demo data → start frontend/backend → tests. The two-schema-sets +
RLS-role step is the difference from the original doc — document it
clearly or every new contributor trips on it.

## 8. Data Policy

No real employee personal information in repos, examples, seeds, fixtures —
fictional demo data only (`00` §3, `08` §9).

## 9. Supply-Chain & Release Policy (new)

- SBOM generated in CI · signed release artifacts · dependency review in CI
  (`08` §8) — enterprise self-hosted procurement increasingly requires these
  (`12` §8).
- **Pin policy** — every GitHub Actions `uses:` pins the reviewed commit
  SHA of its referenced tag (the tag stays as a trailing `# vX` comment so
  diffs stay readable); every base/service image — Dockerfile `FROM`,
  compose `image:`, CI service containers — pins its manifest digest
  (`name:tag@sha256:`). Pin bumps ride the dependabot watchers
  (`.github/dependabot.yml`), never manual tag edits. (P1-T11)
- Release tags + changelog discipline; version compat documented (`14` §3's
  expand-contract rule applies to releases).

## 10. Documentation Principle

Every major architectural feature ships documentation before or alongside
implementation — and every decision lands in `00` §6's log, not tribal
knowledge.
