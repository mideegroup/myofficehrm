/** Decorative category tints — an ENUMERATED exception surface (the
 *  prototype's `lib/tints.ts`, P2-T3 port). Categorical variety on stat
 *  tiles and avatars is a deliberate design constant — but the
 *  prototype's raw palette hues (`violet-100`, `amber-100`, …) are not
 *  portable: spec 17 §2 forbids raw colour names in component code and
 *  §4's exception table is the only alpha surface there is. The map
 *  therefore resolves to TOKEN roles only — the accent-10 tint plus the
 *  enumerated status-tint fills (`bg-<status>/10` + status foreground) and the
 *  muted pair — so a retheme recolours every entry and both modes come
 *  free. Pages never write tint classes inline. */
export const decorativeTints = {
  default: "bg-accent-10 text-accent",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  danger: "bg-destructive/10 text-destructive",
  muted: "bg-muted text-muted-foreground",
} as const;

export type DecorativeTint = keyof typeof decorativeTints;

/** Cyclic order for avatar/category assignment — deterministic by index.
 *  The alarming `danger` tint stays off the rotation; it exists for
 *  semantic tiles (risk/exception categories), not people. */
export const avatarTintCycle: string[] = [
  decorativeTints.default,
  decorativeTints.success,
  decorativeTints.warning,
  decorativeTints.muted,
];

// `chartSwatches` is deliberately NOT ported: inline-style chart fills
// are hex literals — spec 17 §7's `colourMap` registry (packages/theme)
// is the canon machine-readable source for every non-CSS surface, and
// duplicating swatch hexes here would maintain the same values twice.
