# Theming — token pipeline & scheme model

<!--
status: explainer
version: 0.2
owner: product owner
class: explainer — how the theming mechanism works (spec 10 §2);
       normative rules live in spec 17, cited throughout
depends-on: 17 (token taxonomy §2, schemes §3, state/contrast §4,
            mechanism §6, colourMap contract §7, boundaries §8),
            03 §7 (ThemeToken persistence seam), 16 (mobile
            colourMap consumption), roadmap §1.3 (extraction)
last-updated: 2026-11-23
-->

The theme layer is `packages/theme` — extracted from the external design
POC at P0-T3 (roadmap §1.3). One JSON file drives both the CSS variable
surface and a typed TS registry, so tenant theming, dark mode and
rebrands are data changes, never code changes (`17` §1). This doc
describes the mechanism **as built**; spec `17` remains the authority on
scheme names, step roles and AA pairing — where this doc and `17`
disagree, `17` wins and this doc is stale.

## 1. Token pipeline

```text
colourmap.json (single source — moves, never forks)
   │
   ├──► src/colours.ts — typed colourMap registry + runtime API
   │      → @myofficehrm/theme (. export) — TS consumers
   │
   ├──► src/scheme-css.ts — scheme-css plugin (theme/vite-plugin)
   │      → virtual:schemes.css — :root/.dark + [data-scheme] blocks
   │      → layered over index.css — role aliases + @theme map + base
   │
   └──► @myofficehrm/theme/colourmap.json subpath export
          → non-DOM consumers (mobile, charts, canvas, email)
```

- **`packages/theme/colourmap.json`** — the single source of truth for
  every *scheme palette* colour value: accent scales + neutral ramps.
  The global status tokens (`--success`/`--warning`/`--destructive`)
  deliberately live in `index.css`, outside the JSON (§2). The file
  *moved* from the POC (roadmap §1.3: "moves — single source, MUST NOT
  fork"); nothing else may carry scheme palette values.
- **`src/colours.ts`** — the typed accessor over the JSON. `SchemeEntry`
  = `{ lt, dk, neutrals: { lt, dk } }` where `lt`/`dk` are
  `Scale = Record<ScaleStep, string>`, `ScaleStep = 10|30|50|70|90`, and
  `neutrals` are `NeutralRamp` maps keyed by CSS token name. The literal
  `Schemes` map pins `ColorScheme` as a strict union of the catalog
  names — registering a scheme means adding its key here alongside the
  JSON values (the `as` cast trusts the JSON; a missing key leaves the
  scheme unreachable to typed consumers), and names stay standard
  colour words per `17` §3. Exports `colourMap`,
  `ColorScheme`, `DEFAULT_SCHEME = "default"`, `LAUNCH_SCHEMES` (the
  §2 curated picker subset), plus the runtime API
  (§3). Re-exported from `src/index.ts` — the package's `.` export.
- **`src/scheme-css.ts`** — `schemeCss()`, a Vite plugin exported as
  `@myofficehrm/theme/vite-plugin`. It resolves `colourmap.json`
  relative to the plugin file, falling back to the
  `@myofficehrm/theme/colourmap.json` package export for bundled
  configs, and serves `virtual:schemes.css` (`SCHEMES_VIRTUAL_ID`)
  generated from the JSON. Scheme `default` → `:root` and `.dark`
  blocks; every other scheme → `[data-scheme="<name>"]` and
  `[data-scheme="<name>"].dark` — per-mode blocks so scheme selection
  and dark mode compose freely. Each block emits the `--accent-*` scale,
  the scheme's neutral ramp, and the two vetted `-foreground` values
  (§2). The JSON is re-read on every `load` and registered with the dev
  server watcher (`configureServer` + `handleHotUpdate`), so palette
  edits hot-apply without a restart.
- **`index.css`** — the base token layer, exported as
  `@myofficehrm/theme/index.css`. It imports bundled Inter Variable
  (fontsource — no CDN, `17` §5) and `tailwindcss`, declares
  `@custom-variant dark` on `.dark`, and writes **role aliases only** in
  `:root`/`.dark`: `--accent` → `--accent-50`, `--primary` →
  `--accent-90`, `--ring` → `--accent-50`, plus `-foreground` *fallbacks*
  that never decide shipped contrast (the plugin's generated blocks
  always supply the vetted pair). Also lives here: the global status
  tokens (§2), `--muted-hover` (`color-mix` of `--muted` toward
  `--foreground`), `--radius` (0.5rem) and the shadow trio. `@theme`
  registers the font/radius scales; `@theme inline` maps `--color-*`
  utilities to `var(--token)` so utilities emit `var()` resolved at the
  use site — a token override propagates without a rebuild (`17` §6).
  `@layer base` sets `color-scheme` per mode, the body
  `bg-background text-foreground` baseline, the `outline-ring`
  focus-visible ring, `--accent-30` selection, and the
  `prefers-reduced-motion` scroll override.
- **Import order is load-bearing**: consumers import
  `@myofficehrm/theme/index.css` first and `virtual:schemes.css` second
  so the generated scheme blocks win the cascade (`apps/web` `main.tsx`
  comment).

## 2. Scheme model — what the JSON holds

15 named schemes ship in `colourmap.json`: `default`, `teal`, `cyan`,
`steel`, `blue`, `indigo`, `violet`, `magenta`, `plum`, `pink`,
`crimson`, `red`, `ember`, `olive`, `graphite`. `default` is the brand
green the app ships as and what "reset to default" restores; the rest
are tenant-selectable catalog entries. The launch picker surfaces a
**curated subset — `default`, `teal`, `ember`, `graphite`** (`17` §9
D-th-1, decided 2026-11-23); the full catalog stays reachable for
future tiers — recorded intent: Starter `default` + `teal`,
Professional additional curated schemes, Enterprise all schemes +
custom branding.

Each scheme is a **5-step accent scale plus a neutral ramp**, in `lt`
and `dk` variants:

- Step semantics (`17` §3): 10 tint fills · 30 mid accent/borders · 50
  base accent · 70 hover/pressed · 90 dark anchor (`--primary` source).
- The `dk` scale inverts the `lt` scale (dk step N ≈ lt step 100−N), so
  a semantic step keeps the same *role* in both modes — the plugin
  emits both from the same entry; nothing restates a palette.
- The neutral ramp carries the ten surface/text tokens
  (`background`, `foreground`, `card`, `popover`, `secondary`, `muted`,
  `muted-foreground`, `surface-elevated`, `border`, `input`), tinted to
  the scheme's hue family so a retheme recolours the whole canvas.
  Ramps share one lightness ladder — only hue/chroma shift per scheme,
  so foreground/background contrast carries over by construction (`17`
  §3), and `validate-theme` proves it per release (§5).
- **Status tokens are global** — `destructive`/`success`/`warning` live
  in `index.css` per mode and never re-tint per scheme; the validator
  fails any per-scheme key outside `lt`/`dk`/`neutrals`.
- **State = adjacent step or a dedicated token, never opacity** (`17`
  §4): hover on accent is step 70; surfaces with no step get dedicated
  tokens (`--muted-hover`, `--destructive-hover`); the §4 alpha
  exceptions table stays the only permitted alpha usages.
- **AA by construction**: the plugin emits `-foreground` values chosen
  by the candidate maximising the minimum contrast across the fill and
  its step-70 hover (scheme step-10 vs `#FFFFFF`/`#10181A` constants) —
  `--accent-foreground` covers step 50 + its hover,
  `--primary-foreground` covers step 90 + the same hover (`17` §4).

## 3. Runtime API (`src/colours.ts`)

Scheme selection is a **token-write operation only** (`17` §6/§8): the
API writes `data-scheme` on an element — defaulting to
`document.documentElement`, so drafts can preview on a scoped element
(`17` §6 preview) — and never injects stylesheets or markup.
Attribute-based by design: inline `--accent-*` overrides would beat
`.dark` forever and break dark-mode re-theming.

| Function | Semantics |
|---|---|
| `applyScheme(scheme)` | `default` removes `data-scheme` (falls back to the baked `:root`/`.dark`); any other scheme sets it. Persists `localStorage["scheme"]`; storage failures are swallowed. |
| `resetScheme()` | Removes `data-scheme` and clears persistence — reset *is* the baked `default` scheme (`17` §3). |
| `currentScheme()` | Reads `data-scheme`; returns `default` when unset or not a known scheme. |
| `initScheme()` | Restores the persisted scheme **validated against `colourMap`** (`v in colourMap` — unknown values are dropped, never written to the DOM); call as early as possible — `apps/web/index.html` runs an inline restore synchronously pre-paint (a visible theme flash is a defect, `17` §6). The inline script is *not* equivalent: it copies ANY stored string onto `data-scheme` without validating. The divergence is harmless — an unknown value matches no generated `[data-scheme]` block, so the `:root`/`default` values apply; `initScheme()` then runs post-hydration and sanitizes the attribute anyway. |

Dark mode is **app-side, not packaged**: the theme layer ships the
`.dark`/`@custom-variant` CSS but no mode helper. `apps/web` owns the
`localStorage["mode"] = "light"|"dark"` key and the `.dark` toggle in
`src/theme/use-dark-mode.ts`; the `index.html` inline script applies
both keys pre-paint (`mode` absent → `prefers-color-scheme`) and must
stay in sync with those two files — the seam is documented in all three
places.

## 4. Consumers

- **`apps/web`** — `vite.config.ts` wires `react()`, `tailwindcss()`,
  `schemeCss()`; `src/main.tsx` imports `@myofficehrm/theme/index.css`
  then `virtual:schemes.css` (order load-bearing, §1) and calls
  `initScheme()`. `index.html` carries the inline pre-paint script.
  `components/scheme-picker.tsx` (a `Select` over the curated
  `LAUNCH_SCHEMES` export via `applyScheme`/`currentScheme`) and
  `components/mode-toggle.tsx` live in the `app-shell.tsx` topbar.
  `dev`/`build` scripts run `pnpm -F @myofficehrm/theme build` first —
  the `./vite-plugin` export resolves `dist/` (Vite needs a runnable
  plugin) while `.` resolves `src/` (the dev-source pattern).
- **`apps/storybook`** — the component workshop (`17` §9, decided).
  `.storybook/main.ts` adds `schemeCss()` + `tailwindcss()` in
  `viteFinal`; `preview.tsx` imports the same two CSS entries and
  registers two toolbar globals — `scheme` (items generated from
  `Object.keys(colourMap)`, so new schemes appear automatically) and
  `mode` (light/dark). A decorator applies `data-scheme` + `.dark` to
  the root element per render, so every story covers all schemes ×
  dark mode.
- **`packages/ui`** — primitives consume the `--color-*` utilities only
  (`bg-accent-10`, `text-muted-foreground`, …); `tokens.stories.tsx`
  browses the live `colourMap`.
- **Non-DOM consumers** — `@myofficehrm/theme/colourmap.json` is a
  package subpath export serving surfaces CSS variables cannot reach:
  React Native mobile (`16`), charts, canvas, email templates — the
  `17` §7 colourMap contract. One JSON, two consumers, never maintained
  twice.

## 5. Tooling

- **`packages/theme/scripts/validate-theme.mjs`** — wired as the
  package's `test` script (`turbo test` picks it up). Two gates:
  *structure* — every scheme has exactly the 5 steps × 2 modes, exactly
  the 10 neutral tokens × 2 modes, `#RRGGBB` values, `default` present,
  no keys outside `lt`/`dk`/`neutrals`; and *contrast* — every
  fill ↔ `-foreground` pair the token model exercises meets WCAG AA
  4.5:1, mirroring the plugin's vetted-pair selection and checking the
  neutral ramp pairs plus the global status pairs parsed from
  `index.css`.
- **`packages/theme/scripts/generate-theme-tokens.mjs`** — package
  script `generate:tokens` (repo-root alias
  `pnpm generate:theme-tokens`). Emits `docs/architecture/theme-tokens.md`
  from `colourmap.json` (+ status values parsed from `index.css`).
  That doc is generated — on disagreement the JSON wins; regenerate,
  don't patch.

## 6. Boundaries — what this layer does NOT do

- Tenant-scoped persistence (`ThemeDefinition`/`ThemeToken`, `03` §7 /
  `17` §6) is the Phase-4 studio surface — not built; today's
  persistence is `localStorage` per browser profile.
- Freeform colour picking stays bounded (`17` §8): only with validated
  `-foreground` pairs; a scheme name can never produce a contrast
  failure — that is the validator's job to keep true.
- `17` §9 status: picker curation decided — launch subset `default`,
  `teal`, `ember`, `graphite` (D-th-1); names confirmed (D-th-2);
  per-user overrides deferred (D-th-3); `ThemeToken` shape deferred to
  Phase 4 (D-th-4).
- Hex values live in `colourmap.json` + the generated
  `theme-tokens.md`; docs and component code reference schemes/roles
  only (`17` §7).
