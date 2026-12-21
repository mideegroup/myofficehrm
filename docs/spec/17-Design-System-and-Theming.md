# myOfficeHRM — Design System & Theming

<!--
status: normative
version: 0.5
owner: product owner
depends-on: 00 (§3 no arbitrary injection, D11), 03 (§7 ThemeDefinition/ThemeToken),
            04 (§7 Theme Builder — this doc refines its token list),
            12 (white-label boundary), 16 (mobile colourMap sharing),
            18 (surface-behavior authority — the interaction conventions
            these tokens serve)
last-updated: 2026-12-21
-->

## 1. Goal & Scope

One token architecture powering the admin web app, the ESS portal, the
mobile app and the documentation site. Theming is a *token problem, not a
CSS problem* (`04` §7) — every visual surface is driven by semantic design
tokens so that tenant theming, dark mode and future rebrands are data
changes, never code changes.

Surface *behavior* — overlay, editing, feedback and list conventions —
lives in `18`, the surface-behavior authority; this doc stays the token
and theming authority and never re-rules interaction.

Out of scope: the public marketing site (separate repo, separate brand
expression). It MAY use a distinct editorial palette drawn from the same
hue family — one brand family, two registers: editorial register for
marketing, UI register for product.

## 2. Token Taxonomy (naming standard)

Semantic roles only. Components MUST reference roles — raw colour names or
hex values MUST NOT appear in component code. This doc is the token-naming
authority; `04` §7's earlier list is superseded and defers here.

- **Surfaces**: `background` · `card` · `popover` · `muted` · `secondary` ·
  `surface-elevated`
- **Text**: `foreground` · `muted-foreground` (+ a `-foreground` pair for
  every fill token)
- **Brand**: `primary` (dark anchor — buttons, brand surfaces) · `accent`
  (interactive colour — links, active states, selected items, `--ring`)
- **Status**: `destructive` · `success` · `warning`
- **Forms & focus**: `border` · `input` · `ring`
- **Non-colour**: `radius` (+ derived `sm`/`md`/`lg`/`xl`) · `shadow-*` ·
  `font-sans` · `font-mono`

Every fill token MUST ship a vetted `-foreground` pair meeting the WCAG AA
product target (`08`).

## 3. Colour Schemes

A **scheme** is a named, complete, accessibility-vetted token set — a MiDee design-system convention.
Tenants select a scheme *name*; they do not author colour values.

- Each scheme defines a 5-step semantic scale: **10 · 30 · 50 · 70 · 90**
  in light (`lt`) and dark (`dk`) variants.
- Step semantics: 10 = tint fills · 30 = mid accent/borders · 50 = base
  accent · 70 = hover/pressed · 90 = dark anchor (`--primary` source).
- The `dk` scale **inverts** the steps (dk step N ≈ lt step 100−N): a
  semantic step keeps the same *role* in both modes rather than restating a
  palette.
- Aliases: `--accent` = step 50 · `--ring` = `--accent` · `--primary` =
  step 90 · `--accent-foreground` = the scheme's vetted pair.
- Each scheme also supplies a **neutral surface ramp** in `lt`/`dk` —
  `--background`, `--foreground`, `--card`, `--popover`, `--secondary`,
  `--muted`, `--muted-foreground`, `--surface-elevated`, `--border`,
  `--input` — greys tinted to the scheme's hue family so a retheme recolours
  the whole canvas, not just accent elements (decided: full-ramp schemes).
- Ramp contrast is derived structurally: every scheme's ramp MUST keep the
  reference lightness ladder (near-white bg / white card / ~0.9 border /
  ~0.2 text in lt; inverted in dk) — only hue and chroma shift per scheme,
  so foreground/background contrast carries over for every scheme.
- Status tokens (`--success`, `--warning`, `--destructive`) are **global** —
  they do not re-tint per scheme; a success state stays green under a violet
  scheme.
- **Default scheme: `default`** — the brand green scheme (decided). It
  shares its hue family with the marketing site's editorial register and
  is what "reset to default" restores. All other schemes (`teal`, …) are
  tenant-selectable catalog entries (§9, D-th-1 decided).
- Scheme names MUST be plain, standard colour words (`teal`, `indigo`,
  `plum`, `graphite`) — no brand prefixes, no invented compound names.
- The `colourMap` catalog MAY register a generous set; the tenant-facing
  picker surfaces a curated subset — at launch: `default`, `teal`,
  `ember`, `graphite` (§9, D-th-1 decided).

## 4. State Derivation & Contrast

- Interactive state changes MUST use the adjacent scale step (50 → 70 on
  hover/pressed); where the scale defines no step for that surface, a
  dedicated hover/active token MUST be defined — opacity-modifier states
  (`/85`-style) are prohibited; they blend with unpredictable backgrounds.
- Tint surfaces use solid step-10, never `accent/10` alpha fills; the
  status-tint exception below exists only because status tokens carry no
  step scale.
- The same accent logic applies to all controls: buttons, links, nav
  selected states, checkboxes, radios, switches, focus rings.
- Every filled state MUST pair with its scheme-vetted `-foreground`; AA
  compliance is a product requirement (`01`/`04`/`08`), not a per-screen
  decision.

### Enumerated alpha exceptions (decided 2026-11-22)

Alpha modifiers are permitted ONLY for the cases below — each exists
because no token in the model expresses it. New alpha usages MUST NOT be
added without amending this list. Hover states are never an exception:
they use steps or dedicated tokens.

| Case | Example | Why no token exists |
|------|---------|---------------------|
| Overlay scrims | `bg-foreground/40` | a scrim's purpose is to blend with whatever it covers |
| Status tint fills/borders | `bg-success/10`, `border-warning/40` | status tokens are global — no per-status step scale |
| Focus-ring alpha | `ring-destructive/30` | ring emphasis, not a surface fill |
| Placeholder text | `placeholder:text-muted-foreground/70` | de-emphasis on a known surface |
| Disabled affordance | `disabled:opacity-50` | element-level opacity, not a colour blend |

## 5. Shape, Elevation & Typography

- `--radius` is a single knob (default 8px) — the derived scale means a
  tenant's shape preference retunes the whole UI from one token.
- Elevation = surface + shadow together: `surface-elevated` for
  dropdowns/dialogs/sticky elements, `shadow-sm/md/lg` tint-coded to the
  scheme's dark anchor in light mode, neutral black in dark.
- Typeface: **Inter Variable**, bundled (fontsource) — no CDN font
  dependency; self-hosted and air-gapped deployments MUST NOT phone out for
  fonts (`14`). `--font-mono` = system mono stack.

## 6. Theming Mechanism

- Source of truth: CSS custom properties on `:root` / `.dark`, mapped to
  utilities via Tailwind `@theme inline` — utility classes emit
  `var(--token)` resolved at the use site, so token overrides propagate
  without rebuilds.
- Persistence: theme state is tenant-scoped config-as-data — a
  `ThemeDefinition`/`ThemeToken` record (`03` §7) storing the scheme name
  plus any permitted overrides. `schemaVersion`, export/import and audit
  apply automatically (`04` §9).
- Bootstrap: the active scheme's tokens are applied pre-paint (same pattern
  as the dark-mode init script) — a visible theme flash is a defect.
- Precedence: base `:root` < `.dark` < tenant theme overrides. Per-user
  overrides MAY layer above tenant theme later (§9, deferred).
- Resolution: the tenant scheme is workspace branding — it applies to
  every user of the tenant from sign-in, not as a per-user preference
  (per-user overrides remain the §9 deferred lane); the sign-in response
  carries the scheme so first paint of the session is already branded.
  Pre-auth rendering is deployment-dependent [DECIDED — 2026-12-21 owner
  ruling]: in **SaaS** the tenant is unresolvable before authentication,
  so auth surfaces (login, forgot/reset password) always render the
  default MiDee scheme — the sign-in surface is the product's brand
  constant; in **self-hosted** single-tenant installs the tenant scheme
  is resolvable pre-auth and brands every surface including login.
  Client-side persistence of the scheme is a flash-prevention cache only
  — the tenant configuration record is the source of truth.
- Preview: theme drafts MUST apply to a scoped element for admin preview
  without publishing.
- Runtime application is a token-write operation only (`applyTheme`-style):
  set CSS variables, never inject stylesheets or markup.

## 7. colourMap Contract

A typed TS registry — `colourMap[scheme].lt|dk[step]` — is the
machine-readable source for the same values, because CSS variables cannot
reach every surface: React Native mobile (`16`), charts, canvas, email
templates. CSS vars and the TS map MUST be generated from one source, not
maintained twice. Raw hex values are a code/working-doc concern; specs
reference schemes and roles only.

## 8. Boundaries

- Theme writes are token writes — no arbitrary CSS/JS injection (`00` §3).
- Free tier: scheme selection, logo, radius/spacing preferences = ordinary
  tenant configuration (`04` §7).
- Premium: mark removal / full white-label is a commercial feature and a
  trademark matter (`12` §§2–3) — entitlement-gated, not a theme setting.
- Freeform colour picking MAY be offered later only with validated
  `-foreground` pairs (auto-derived or locked presets); a scheme name can
  never produce a contrast failure.

## 9. Open Decisions

| ID | Decision | Note |
|----|----------|------|
| — | Default scheme = `default` (brand green); teal = catalog scheme | **decided** (this doc) |
| — | Scheme contract = accent scale + per-scheme neutral ramp (statuses global) | **decided** (this doc) |
| — | §4 alpha exceptions enumerated (scrim, status tints, ring, placeholder, disabled); hover states use steps/dedicated tokens, never alpha | **decided** (this doc, 2026-11-22) |
| — | Component workshop = Storybook at `apps/storybook` — isolated per-state browsing over `packages/ui`; scheme switcher is a toolbar global covering all schemes + dark mode | **decided** (this doc, 2026-11-22) |
| D-th-1 | Launch picker surfaces a curated subset: `default`, `teal`, `ember`, `graphite` | **decided** (2026-11-23) |
| D-th-2 | Scheme names confirmed as defined (`default`, `teal`, `ember`, `graphite`, …) | **decided** (2026-11-23) |
| D-th-3 | Per-user theme overrides atop tenant theme | **deferred** — future phase |
| D-th-4 | `ThemeToken` shape: scheme-name-only vs name + permitted overrides | **deferred to Phase 4** per roadmap |

**Forward note — tiered scheme packaging (recorded intent, not yet a
requirement):** the curated subset is expected to stratify by plan —
Starter: `default` + `teal` · Professional: additional curated schemes ·
Enterprise: all schemes + custom branding. Confirmed at entitlement
design time (D4, Phase 4).
