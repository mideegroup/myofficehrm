/**
 * Deep brand surface (P2-T2 port — `myofficehrm-theme` `feature/portal-ui`
 * `src/lib/brand.ts`): radial accent bloom over the accent-90 anchor,
 * used for auth/flow side panels. Scheme-aware — every value is a
 * `packages/theme` token (`17` §2, no baked hex).
 */
export const BRAND_PANEL_BG =
  "bg-[radial-gradient(ellipse_at_80%_15%,var(--accent-50)_0%,var(--accent-70)_34%,var(--accent-90)_62%),linear-gradient(150deg,var(--accent-90),color-mix(in_oklab,var(--accent-90)_78%,black))]";

/** Subtle dot texture layered over BRAND_PANEL_BG (decorative, aria-hidden). */
export const BRAND_PANEL_DOTS =
  "[background-image:radial-gradient(var(--accent-70)_0.7px,transparent_0.7px)] [background-size:18px_18px]";
