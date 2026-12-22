---
name: myOfficeHRM
description: Quiet and precise, token-first design system for multi-tenant HR and payroll operations.
colors:
  accent-10: "#EBF5EF"
  accent-30: "#BFE0D2"
  accent-50: "#377B68"
  accent-70: "#225A4B"
  accent-90: "#163C35"
  accent: "#377B68"
  accent-foreground: "#FFFFFF"
  primary: "#163C35"
  primary-foreground: "#FFFFFF"
  ring: "#377B68"
  background: "#F8FAF9"
  foreground: "#26302C"
  card: "#FFFFFF"
  card-foreground: "#26302C"
  popover: "#FFFFFF"
  popover-foreground: "#26302C"
  secondary: "#EFF4F1"
  secondary-foreground: "#26302C"
  muted: "#EFF4F1"
  muted-hover: "color-mix(in oklab, var(--muted) 80%, var(--foreground))"
  muted-foreground: "#5A6B64"
  surface-elevated: "#FFFFFF"
  border: "#DCE5E0"
  input: "#C7D3CD"
  destructive: "#B4453B"
  destructive-foreground: "#FFFFFF"
  destructive-hover: "#90372F"
  success: "#3D9B62"
  success-foreground: "#10181A"
  warning: "#B48442"
  warning-foreground: "#10181A"
typography:
  display:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "3.375rem"
    fontWeight: 600
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.875rem"
    fontWeight: 600
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  page-title:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 600
    lineHeight: 1.333333
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.428571
    letterSpacing: "0em"
  button-label:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.428571
    letterSpacing: "0em"
  label:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 500
    lineHeight: 1.333333
    letterSpacing: "0em"
  nav:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    letterSpacing: "0em"
  eyebrow:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 700
    letterSpacing: "0.12em"
  micro:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.625rem"
    fontWeight: 700
    letterSpacing: "0.08em"
  status-label:
    fontFamily: "Inter Variable, Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 600
    letterSpacing: "0em"
  mono:
    fontFamily: "ui-monospace, SF Mono, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    letterSpacing: "0em"
rounded:
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  full: "9999px"
spacing:
  "1.5": "6px"
  "2": "8px"
  "2.5": "10px"
  "3": "12px"
  "3.5": "14px"
  "4": "16px"
  "5": "20px"
  "6": "24px"
  "8": "32px"
  "10": "40px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-primary-hover:
    backgroundColor: "{colors.accent-70}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-accent:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-accent-hover:
    backgroundColor: "{colors.accent-70}"
    textColor: "{colors.accent-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-secondary:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-secondary-hover:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-destructive:
    backgroundColor: "{colors.destructive}"
    textColor: "{colors.destructive-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-destructive-hover:
    backgroundColor: "{colors.destructive-hover}"
    textColor: "{colors.destructive-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  button-ghost-hover:
    backgroundColor: "{colors.muted}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 14px"
    height: "36px"
    typography: "{typography.button-label}"
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 12px"
    height: "36px"
    typography: "{typography.body}"
  card:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    rounded: "{rounded.xl}"
  badge-default:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.md}"
    padding: "2px 8px"
    typography: "{typography.label}"
  status-pill:
    backgroundColor: "{colors.accent-10}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.full}"
    padding: "4px 10px"
    typography: "{typography.status-label}"
  nav-item:
    backgroundColor: "transparent"
    textColor: "{colors.muted-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 10px"
    height: "36px"
    typography: "{typography.nav}"
  nav-item-active:
    backgroundColor: "{colors.accent-10}"
    textColor: "{colors.accent}"
    rounded: "{rounded.lg}"
    padding: "0 10px"
    height: "36px"
    typography: "{typography.nav}"
  dialog:
    backgroundColor: "{colors.popover}"
    textColor: "{colors.popover-foreground}"
    rounded: "{rounded.xl}"
    padding: "24px"
    width: "448px"
  sheet:
    backgroundColor: "{colors.card}"
    textColor: "{colors.card-foreground}"
    padding: "0"
    width: "min(470px, 100%)"
    height: "100vh"
  filter-chip:
    backgroundColor: "{colors.accent-10}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.full}"
    padding: "0 10px"
    height: "28px"
    typography: "{typography.status-label}"
---

# Design System: myOfficeHRM

## Overview

**Creative North Star: "Quiet Operations Ledger"**

myOfficeHRM is an Operate-mode product: people come here to complete payroll, leave, employee, security, and configuration tasks accurately, not to be sold to. The interface therefore behaves like a quiet operations ledger. Its voice is quiet and precise: dense enough for professional work, explicit about state, and restrained in ornament. Hierarchy comes from semantic color roles, typographic weight, compact spacing, borders, and small shadows rather than decorative illustration or loud brand moments.

The system is token-first and scheme-adaptive. `packages/theme/colourmap.json` is the single color source; `packages/theme/index.css` defines global status, radius, shadow, font, and semantic alias tokens; `packages/ui` plus its Storybook stories are the canonical component inventory; `apps/web` shows how those primitives compose into the shell, auth, and module surfaces. The application ships in the `default` scheme, but every semantic role must survive all fifteen schemes and both light and dark mode without component rewrites.

Visual anti-references are deliberate: no marketing-page gradients inside operational screens, no raw Tailwind palette utilities, no one-off status colors, no alpha-based hover fills outside the documented exceptions, no heavy glass or floating-card theatrics, and no decorative typeface competing with Inter. The auth brand panel is the one permitted persuasion surface; even there, the radial bloom, dots, inverse wordmark, and product illustration are built from scheme tokens.

**Key Characteristics:**

- Semantic tokens and enumerated accent steps (`10`, `30`, `50`, `70`, `90`) rather than raw hex or palette names.
- Quietly layered surfaces: crisp borders, tonal fills, compact controls, and small shadows.
- Inter Variable everywhere, with monospace reserved for codes, tokens, and technical values.
- Explicit state inventory: loading skeletons, empty states, errors with retry or copy-only endings, permission-denied states, unsaved-change guards, and destructive confirmations.
- Light/dark parity and fifteen-scheme retheming as product requirements, not visual extras.

## Colors

The palette is systematic rather than decorative: each scheme pairs a five-step accent scale with a hue-matched neutral ramp, while success, warning, and destructive colors remain global across schemes. Frontmatter values are the shipped `default` scheme in light mode; runtime values are CSS variables regenerated per scheme and mode.

### Primary

- **accent-10** (#EBF5EF light default): tint fills for active navigation, selected rows, avatar wells, info alert surfaces, filter chips, and subtle emphasis.
- **accent-30** (#BFE0D2 light default): mid accent for tint-surface borders, text selection, filter/pagination borders, auth illustration accents, and hover-on-tint.
- **accent-50 / accent** (#377B68 light default): base action accent, ring color, logo emphasis, checked controls, stepper completion, unread dots, and small solid cues.
- **accent-70** (#225A4B light default): hover/pressed step for accent and primary actions; also used in deep brand gradients.
- **accent-90 / primary** (#163C35 light default): dark anchor for primary buttons, tooltip surfaces, avatar initials, and the auth brand panel background.
- **accent-foreground / primary-foreground** (#FFFFFF in default light): generated contrast-vetted foregrounds. In default dark they become #0C1814 because the accent scale inverts.

Step semantics are normative. `10` means tint fill, `30` means mid/border, `50` means base accent, `70` means hover/pressed, and `90` means dark anchor. Dark mode uses the same step numbers with the inverted `dk` scale; for default dark the anchors are accent-50 #8CCDB1, accent-70 #C1E3D4, accent-90 #F4F8F2, background #101917, and foreground #EDF4F0. The generator chooses each filled token's foreground from vetted candidates by maximizing the minimum WCAG contrast across the fill and its step-70 hover, and the theme package's validation test treats that AA floor as a product requirement.

### Neutral

- **background** (#F8FAF9): the app canvas behind work surfaces.
- **foreground** (#26302C): primary reading text.
- **card / popover / surface-elevated** (#FFFFFF): cards, menus, dialogs, sheets, and raised work surfaces.
- **secondary / muted** (#EFF4F1): secondary fills, tab tracks, skeletons, inactive control wells, and subdued panels.
- **muted-hover** (`color-mix(in oklab, var(--muted) 80%, var(--foreground))`): the dedicated table-row and muted-surface hover token.
- **muted-foreground** (#5A6B64): secondary text, icons, labels, placeholders at the documented alpha exception, and inactive navigation.
- **border** (#DCE5E0): ordinary surface separation.
- **input** (#C7D3CD): form-control borders, slightly stronger than surface borders.

Neutral ramps are hue-matched to the active scheme but hold a consistent lightness ladder, so contrast and hierarchy carry across the catalog. Never substitute a generic grey scale for the active scheme's neutral ramp.

### Status

Status color is global semantic meaning, not scheme decoration:

- **success** (#3D9B62 light, #6BC489 dark): approved, active, enabled, clean, published, and on-track states.
- **warning** (#B48442 light, #DFBE87 dark): pending or submitted, draft, on-leave, scanning, and non-production environment warnings.
- **destructive** (#B4453B light, #E07A6E dark): rejected, expired, purge, validation failure, and irreversible actions.
- **destructive-hover** (#90372F light, #C96D62 dark): the dedicated destructive-button hover token.

Status-tinted fills may use the enumerated `bg-<status>/10` and `border-<status>/40` pattern because status tokens carry no step scale. `StatusPill` keeps the label in neutral foreground and uses a solid status dot; `Badge` and decorative icon tiles may use status-colored text only inside the component's existing paired treatment.

### Scheme catalog

The catalog contains fifteen schemes: `default`, `teal`, `cyan`, `steel`, `blue`, `indigo`, `violet`, `magenta`, `plum`, `pink`, `crimson`, `red`, `ember`, `olive`, and `graphite`. `default` is the brand scheme and reset target. The launch picker currently curates `default`, `teal`, `ember`, and `graphite`; Storybook still exercises the complete catalog. Tenant theme descriptors may also write a bounded set of custom properties for radius, font family, base size, heading scale, sidebar width, and content width.

### Named Rules

**The Semantic Token Rule.** Components consume semantic roles and enumerated steps only. Raw hex belongs in `colourmap.json`, the token swatch story, or a server-supplied data swatch — never in component class names.

**The Step-State Rule.** Color state change moves to the adjacent scale step or a dedicated token: accent hover is `accent-70`, destructive hover is `destructive-hover`, muted row hover is `muted-hover`. Do not approximate state with `/85` or another ad hoc alpha utility.

**The Scheme Invariance Rule.** A component may arrange color roles, but it may not assume a hue, a light background, or a dark foreground. If a treatment fails in any scheme or mode, the treatment is wrong — the scheme catalog is not responsible for fixing it.

## Typography

**Display / Body / Label-Mono Fonts:** Inter Variable with the system sans fallback, plus the system monospace stack (`ui-monospace`, SF Mono, Menlo, Consolas) for codes and machine-like values. Inter carries the entire product voice; there is no decorative serif, display face, or CDN dependency.

### Hierarchy

- **Display** (600, 54px at the auth xl breakpoint, 1.05 line-height, tight tracking): reserved for the auth brand statement. Below xl it begins at 36px; it is not a routine in-app heading size.
- **Headline** (600, 30px, tight tracking): sign-in headings and the responsive upper end of `PageIntro` titles.
- **Page title** (600, 24px mobile / 30px from `sm`, tight tracking): `PageIntro`, the canonical module-page opening.
- **Title** (600, 20px, tight tracking): settings-section and compact page headings; dialogs usually step down to 18px.
- **Body** (400, 14px, relaxed-to-normal reading rhythm): default control, table, form, and paragraph text.
- **Compact body** (400–600, 13px): navigation rows, notification text, dense record values, and row-level metadata.
- **Label** (500, 12px): errors, helper text, table headers, metadata, and small UI copy; form labels themselves are 14px medium text.
- **Eyebrow** (700, 11px, 0.12em tracking, uppercase): page and panel kickers such as `PEOPLE`, `WORKSPACE`, and sheet titles.
- **Micro label** (700 in table/section headings and 600 in stepper labels, 10px): table sort headers and section labels use uppercase with 0.08–0.12em tracking; stepper labels use tight leading without the tracked treatment.
- **Status label** (600, 11px): `StatusPill` text.
- **Mono** (400, usually 11–12px in token tables, larger in MFA entry): verification codes, design-token values, request references, and technical payloads. MFA codes may use wide numeric letterspacing; ordinary UI copy never does.

Use `font-medium` for control labels and ordinary emphasis, `font-semibold` for titles, important values, large numeric values, and active navigation, and reserve `font-bold`/`font-extrabold` for micro-labels, the wordmark, compact count badges, active record tabs, and rare action emphasis. Numeric operational values use `tabular-nums` when alignment matters.

**The One Voice Rule.** Inter is the product voice. Do not introduce a second personality font for headings, dashboards, or “premium” moments; create hierarchy with size, weight, tracking, spacing, and color role.

## Layout

The default shell is a stable operations workspace: a left sidebar (248px expanded, 72px collapsed), a 66px sticky header, and a scrolling content column. The content container is centered with responsive padding — 16px on small screens, 24px from `sm`, 40px from `lg` — and a default maximum width of 1600px. `scrollbar-gutter: stable` prevents lateral movement when pages switch between scrollable and non-scrollable states.

Layout descriptors can select `left-sidebar`, `top-nav`, `hybrid`, or `compact-sidebar` behavior. In top navigation the header owns the logo pairing and a horizontal key-module strip appears below it; hybrid keeps both sidebar and strip; compact-sidebar forces the rail collapsed. Module surfaces may add a 208px mini-sidebar at `lg`; below `lg` the same destinations collapse into a native select jump menu rather than a second navigation vocabulary.

The spacing rhythm is Tailwind's scale, used compactly and consistently: 6–10px for control-internal gaps, 12–16px for component padding and small groups, 20–24px for card sections and page groups, and 32–40px for page-level separation or shell padding. Common control heights are 36px (`h-9`) for standard inputs/buttons, 32px (`h-8`) for compact controls, 40px (`h-10`) for toolbar/search controls, and 48px (`h-12`) for auth hero fields. Touch-sized icon buttons are usually 36px; dense row actions may be 28px.

The responsive breakpoints in use are Tailwind's `sm` through `xl` steps: `sm` 640px, `md` 768px, `lg` 1024px, and `xl` 1280px. Tables are allowed horizontal overflow inside a keyboard-focusable scroll region rather than corrupting the page layout. Dashboard definitions compose on a 12-column grid with 16px gaps; ordinary module pages favor stacked sections (`space-y-6` or `space-y-8`) and card grids such as one column, then two at `sm`, three at `xl`.

Tenant theme tokens can move the shell within bounded seams: base font size scales the root rem, heading scale zooms content headings only, sidebar width and content width are CSS variables, and radius/font family can be replaced by the published theme descriptor. These are configuration inputs, not permission to hand-write per-page layout values.

**The Stable Shell Rule.** Chrome dimensions, scroll ownership, and navigation vocabulary stay stable while records and widgets change inside the content region. Do not let a page invent its own shell, hide the scrollbar gutter shift, or duplicate navigation with a different visual language.

## Elevation & Depth

Elevation is quiet and structural. Most operational surfaces are flat-bordered cards with `shadow-sm`; menus, dialogs, sheets, and toasts use `shadow-lg`; small floating explanatory surfaces such as tooltips use `shadow-md`. Depth never substitutes for state color or hierarchy.

**Shadow Vocabulary:**

- **shadow-sm** — light mode: `0 1px 2px 0 color-mix(in oklab, var(--primary) 8%, transparent)`; dark mode: black at 40%. Used on inputs, cards and table containers, switches, and small raised controls.
- **shadow-md** — light mode: `0 4px 12px -2px color-mix(in oklab, var(--primary) 10%, transparent)`; dark mode: black at 50%. Used for compact floating content such as tooltips.
- **shadow-lg** — light mode: `0 12px 32px -8px color-mix(in oklab, var(--primary) 14%, transparent)`; dark mode: black at 60%. Used for popovers, dropdowns, dialogs, sheets, toasts, and the auth illustration card.

Light-mode shadows are primary-tinted so they follow the scheme anchor; dark-mode shadows are black alpha. Scrim layers use `bg-foreground/40`, the sanctioned scrim exception; dialogs add a 2px backdrop blur, sheets do not. This alpha is for occlusion, not for ordinary hover or fill states.

**The Border-First Rule.** Separate operational surfaces with `border-border`, tonal fills, and spacing before reaching for shadow. If a card needs a large shadow to read inside the workspace, the layout or contrast is probably wrong.

## Shapes

The radius system is a small cascade derived from an 8px base radius: 4px (`sm`), 6px (`md`), 8px (`lg`), and 12px (`xl`). Standard controls and record rows use gently rounded rectangles (8px); small inner elements and menu rows use 4–6px; cards, dialogs, file-drop zones, and launcher tiles use 12px; record sheets remain edge-flush while their row language uses control radii. Avatars, status dots, stepper nodes, switches, filter chips, and `StatusPill` are fully round.

Borders are normally 1px solid `border`; inputs use the stronger `input` token. The file upload dropzone is the visible exception with a 2px dashed border that turns accent-colored over an accent-10 fill while dragging. The auth brand illustration may use a 10px card radius because it is a representational object inside the persuasion panel, not a new product radius.

**The Radius Cascade Rule.** Outer containers are the softest (`xl`), controls sit one step tighter (`lg`), inner rows and chips tighter still (`md`/`sm`), and `rounded-full` belongs to circular elements plus deliberately pill-shaped status and filter controls. Do not mix in arbitrary large radii for emphasis.

## Components

### Buttons

Buttons are compact, medium-weight, rounded-8px controls with a 2px accent ring and 1px ring offset on focus. The medium size is 36px high with 14px horizontal padding and 14px text; small is 32px with 10px padding, 12px text, and a 6px radius; large is 44px with 20px padding and 16px text; icon buttons are 36px square and require an accessible name.

Variants are exact: `primary` uses `primary` with hover `accent-70`; `accent` uses `accent` with hover `accent-70`; `secondary` is a bordered background button with hover `muted`; `destructive` uses `destructive` with hover `destructive-hover`; `ghost` is borderless foreground text with hover `muted`. Disabled state is element-level `opacity-50` plus removed pointer events. `asChild` is supported for links and router navigation without changing button anatomy.

### Badges, status, and identity

`Badge` is a small rectangular label (6px radius, 8px horizontal padding, 12px text) in default, accent, secondary, outline, success, warning, and destructive variants. It is appropriate for compact categorical labels.

`StatusPill` is the canonical enumerated-status renderer: fully rounded, 10px horizontal padding, 11px semibold label, tinted chip, solid 6px status dot, and text in a neutral foreground role rather than status-colored text. Tones resolve through `statusTone`; unmapped statuses fall back to `info`. The map covers Active, On leave, Probation, Pending, In progress, Approved, Rejected, Expired, On track, Enabled, Disabled, Inactive, Off, Draft, Published, Superseded, Archived, Purged, Renamed, and Read-only. Inert states use `neutral`, not alarm color.

`Avatar` is circular accent-10 with accent-90 initials in small (28px), medium (36px), and large (44px); images cover the same circle. The exported decorative tint cycle is token-based, and the danger tint stays out of the people rotation.

### Form controls

`Input`, `Textarea`, and `SelectTrigger` share one anatomy: 36px-high rounded-8px control (textarea minimum height 80px), input border, background fill, 12px horizontal padding, 14px text, `shadow-sm`, muted placeholder, and a 2px accent focus ring. `Input` and `Textarea` add transition-colors. `aria-invalid` switches the border to destructive and the ring to the sanctioned destructive/30 treatment. Disabled controls use opacity-50 and `cursor-not-allowed`.

`Field` owns label, required marker, control, description, and error ordering. Required markers are destructive asterisks; errors are 12px destructive text with `role="alert"` and replace the neutral description. `Label` is 14px medium foreground and dims with a disabled peer.

`Checkbox` and `RadioGroupItem` are 16px controls with input borders, small shadows, accent checked state, and the standard ring. `Switch` is a 36×20px rounded track, muted off and accent on, with a 16px translating thumb. Radio groups default to an 8px vertical grid but may be arranged horizontally by composition. Select content is a minimum-128px rounded-8px popover with a 4px padding shell; items use 6px radius, 32px left padding for the accent check, 14px text, and accent-10 focus fill.

`DatePicker` is a 208px-wide (`w-52`) button trigger with calendar icon, popover month grid, Monday-first weekdays, 32px-high day cells, muted out-of-month days, accent today, and solid accent selected day. It is controlled and closes on selection.

`FileUpload` is a rounded-12px dashed dropzone with centered upload icon tile, browse copy, type/size hint, drag-active accent tint, and removable file rows. Rejections report through toast; file selection is controlled and upload destination stays consumer-owned.

### Cards, page structure, and settings

`Card` is a 12px-radius bordered card with `shadow-sm`. Header, content, and footer use 20px horizontal/vertical rhythm; header has a 6px internal gap and content/footer remove top padding. Titles are semibold with tight tracking; descriptions are 14px muted.

`PageIntro` opens module pages with an 11px uppercase accent eyebrow, 24/30px semibold title, optional 14px muted description, and a trailing action cluster. It carries a 24px bottom margin.

`EmptyState` centers a 22px muted icon, 14px semibold title, optional 12px muted description constrained to a small measure, and optional action with 56px vertical padding. Use it in tables, cards, pages, permission-denied lanes, and empty feeds rather than blank space or fake rows.

`SettingsCard` is a configuration section with an uppercase accent `CONFIGURATION` eyebrow, 20px title, optional admin-only badge, bordered rows at least 68px high, right-aligned controls, and a bordered save/reset footer. Reset always passes through the built-in `ConfirmDialog`.

`Separator` is a 1px `border` fill, horizontal or vertical. `Stepper` uses 28px circular nodes: completed solid accent with check, current accent ring/tint, upcoming bordered card fill with muted text; connectors are 2px rounded bars.

### Feedback

`Alert` is persistent, non-dismissible inline feedback in exactly four tones: `info`, `success`, `warning`, and `danger`. It uses a rounded-8px tinted border/fill, 17px leading icon, 13px relaxed text, optional bullet summary, `role="status"` for non-danger tones, and `role="alert"` for danger. Transient mutation feedback belongs in toast instead.

`Toaster`/Sonner renders popover-colored, border-bearing, `shadow-lg`, radius-8px toasts with sonner's rich color semantics. `EnvBanner` is a 32px warning-tinted strip above shell chrome for non-production deployments; production renders nothing.

`Skeleton` is a pulsing 6px-radius muted block. `TableSkeleton` mirrors real column shapes so loading tables do not jump. Loading is never a bare spinner when the layout of the eventual content is known.

### Overlays and menus

`Dialog` centers a maximum-448px popover surface over the foreground/40 scrim with a 2px backdrop blur. Content is rounded-12px, bordered, padded 24px, and `shadow-lg`; the close button sits at the top right. Footer actions stack full-width in reverse on small screens and align right from `sm`.

`ConfirmDialog` is the canonical destructive/irreversible confirmation: 40px rounded icon tile (destructive tint or accent tint), 16px title, 13px relaxed description, secondary cancel, and destructive/primary confirm. `ReasonDialog` uses the same chrome plus a required bounded textarea and character count; confirm remains disabled until the trimmed reason is non-empty. `UnsavedChangesDialog` standardizes dirty-form leave copy — “You have unsaved changes” and “Leaving now will discard them.” — with `Discard` and `Keep editing` actions.

`Sheet` is the canonical side panel: full-height card surface, width `min(470px, 100%)` by default, foreground/40 scrim, edge slide-in over 200ms, and no backdrop blur. Its header is a compact bordered row with an 11px tracked title and a 32px close button. `RecordSheet` uses width `min(540px, 100%)`.

`Popover` is a 288px-wide rounded-8px bordered popover with 16px padding and `shadow-lg`. `DropdownMenu` uses a minimum 160px popover, 4px padding shell, 6px-radius rows, 14px text, accent-10 focus fill, disabled opacity, labels in 12px muted type, and hairline separators. Destructive menu rows use destructive text; ListSurface row actions add destructive/10 focus fill.

`Tooltip` is a small inverted primary surface: 6px radius, 10px horizontal and 6px vertical padding, 12px text, a 320px maximum width, and `shadow-md`. `Tabs` in ordinary content use a muted rounded-8px track with 4px padding; active triggers receive background fill, foreground text, and `shadow-sm`. Record-sheet tabs switch to an underline model: transparent track, bottom border, 13px labels, active accent text/border.

### Data display and pagination

`Table` is a dense semantic table inside a keyboard-focusable horizontal overflow region. Header cells are 40px high, 12px muted medium text; body cells use 12px padding and 14px text. Rows have hairline bottom borders, hover `muted-hover`, and selected state `accent-10`.

`SortableHead` turns headers into 10px bold controls with 0.08em tracking and a 12px arrow affordance; `ListSurface` adds the uppercase presentation. Inactive icons are muted, active icons accent. First sort contact is ascending; repeated contact toggles direction.

`Pagination` is the direct numbered pattern: a bordered top footer, “Showing X–Y of N” summary, 28px square buttons, active page in accent-10 with accent-30 border, disabled opacity, and a skeleton summary while loading. `LoadMorePagination` is the cursor pattern: centered small secondary button in a bordered footer, disappearing entirely when `nextCursor` is null. Do not invent totals for cursor APIs.

`NotificationList` rows use 32px rounded icon tiles in the default decorative tint, 13px notification text, 11px muted timestamps, hover muted, and a small accent unread dot. Empty feeds use the canonical empty state.

### ListSurface

`ListSurface` is the canonical index/list scaffold. It composes `PageIntro`, a 40px search field, optional filter toggle with active-count badge, a collapsible filter card, active-filter pills, reset/apply actions, and a rounded-12px table card. The table header carries title, optional total-count pill, subtitle, and action slot. Rows may be keyboard/click activatable without swallowing nested controls, and overflow actions use a 28px more-horizontal button.

Its state inventory is explicit: ready, loading skeleton rows, error inside the table with optional retry, permission-denied replacing the work surface with an empty-state lane, and consumer-described empty states in a spanning table cell. Destructive row actions never execute directly: they route through `ConfirmDialog` or `ReasonDialog` and return focus to the initiating row action.

### RecordSheet

`RecordSheet` is the canonical read-by-default record detail/edit sheet. It opens with the standard sheet chrome, then a centered identity block: leading avatar or mark, 18px name, 14px muted subtitle, `StatusPill`, and read-mode actions. Detail sections use 10px uppercase muted headings and rows with 8px radius, border, 14px horizontal padding, 10px vertical padding, 12px muted labels, and 13px semibold right-aligned values.

Editing flips editable rows in place while fixed facts stay read-only. Save failure renders a persistent danger `Alert` inside the sheet; the footer is a bordered right-aligned lane with ghost cancel and bold accent save. Save outcomes are saved, conflict, and error — conflict is neither a toast nor an ordinary error. Close and tab switches consult the shared unsaved-changes dialog; consumers route record switches and shell navigation through the same controller seam so drafts are never silently discarded. Record-sheet tabs use the underline tab variant and remain horizontally scrollable when narrow.

### Application shell and auth composition

The sidebar uses card fill, hairline borders, 17px lucide icons, 13px navigation text, 36px rows, 10px bold tracked group labels, active accent-10/accent rows, and dimmed unshipped destinations. The tenant card is a 52px rounded-8px bordered strip with an accent-tint initial tile. The header is 66px high with breadcrumbs, a 240px command-search affordance, notification bell, mode toggle, and user menu. The command palette reuses dialog chrome with a top-offset 18% placement, 48px search row, listbox rows, muted active fill, and accent direction arrow.

The app launcher is a drill-in popover maximum 30rem wide: breadcrumb, search row, fixed tile grid (two columns below `sm`, three from `sm`), 88px tile rows, rounded-12px bordered tiles, accent icons, muted disabled tiles, and a home/dashboard footer. It is additive navigation, not a replacement for the sidebar or top strip.

The sign-in page is the sole split persuasion/task composition: a deep accent radial-gradient brand panel with dot texture, inverse wordmark, tight `mO` mark, feature checklist, and token-built product illustration beside a light task form. Other auth, recovery, MFA, and tenant-entry pages are centered narrow task compositions. Auth pages pin light mode while mounted. Sign-in and reset-password credential fields are icon-led 48px inputs, with the six-digit sign-in MFA lane stepping to 56px; other recovery/enrollment fields keep 48px controls without assuming a leading icon. Primary submit buttons are bold and full-width; credential and password-recovery submits deepen the accent fill, while enrollment and tenant step-up may use the standard primary. This treatment belongs to auth/recovery/entry surfaces only.

## Do's and Don'ts

### Do:

- **Do** use semantic tokens (`background`, `card`, `muted`, `accent-*`, `success`, `warning`, `destructive`) and the enumerated scale steps exactly as defined.
- **Do** verify every new or changed component in Storybook across schemes and both light and dark mode; the toolbar exists for all fifteen schemes.
- **Do** use `accent-70`, `destructive-hover`, or `muted-hover` for hover/pressed treatment rather than opacity.
- **Do** use `StatusPill` and `statusTone` for enumerated statuses, `Alert` for persistent feedback, and toast for transient mutation feedback.
- **Do** compose index pages through `ListSurface` and record detail/edit flows through `RecordSheet` when those scaffolds fit; use their built-in loading, empty, error, permission, confirmation, and unsaved-change lanes.
- **Do** keep focus visible with the 2px accent ring and preserve keyboard access to horizontally clipped tables, rows, menus, sheets, dialogs, and command surfaces.
- **Do** use the exact alpha exceptions already established: status tints (`/10` fills and `/40` borders), destructive invalid rings (`/30`), muted placeholders (`/70`), scrims (`foreground/40`), and element-level disabled opacity (`disabled:opacity-50`).
- **Do** render server-supplied data colors, such as a leave-type swatch, as inline data color only when the value is data rather than a UI token.
- **Do** keep the auth brand treatment confined to auth and recovery surfaces.

### Don't:

- **Don't** write raw hex, raw palette utilities (`green-700`, `slate-200`, etc.), or one-off color-mixes in component or page code.
- **Don't** invent new schemes, fonts, status hues, decorative themes, or component variants outside the token and Storybook vocabulary.
- **Don't** use `/85`, `/90`, or ad hoc alpha fills as hover states; state is a scale step or a dedicated token.
- **Don't** hardcode light-mode assumptions, pin ordinary workspace pages to light, or write inline `--accent-*` overrides that defeat dark-mode retheming.
- **Don't** use large marketing shadows, glassmorphism, gratuitous gradients, or decorative illustration inside operational screens.
- **Don't** render fake notifications, fake table rows, or placeholder data as if it were real; use skeleton, empty, error, or permission-denied states honestly.
- **Don't** put destructive actions behind bare clicks or custom confirmation copy; use `ConfirmDialog` or `ReasonDialog`.
- **Don't** invent totals for cursor-paginated APIs or use numbered pagination where only a cursor exists.
- **Don't** bypass the shared navigation, sheet, table, and form anatomies with one-off page-level replacements.
