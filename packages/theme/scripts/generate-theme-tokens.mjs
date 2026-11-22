/**
 * generate-theme-tokens — emits docs/architecture/theme-tokens.md from
 * colourmap.json (single source, spec 17 §7). The doc is GENERATED —
 * never hand-edited. Accent + neutral values come from the JSON; global
 * status values are parsed from index.css so both live sources are
 * reflected without restating values.
 *
 * Run: `pnpm generate:theme-tokens` (repo root) or
 * `pnpm -F @myofficehrm/theme generate:tokens`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const COLOURMAP = fileURLToPath(new URL("../colourmap.json", import.meta.url));
const INDEX_CSS = fileURLToPath(new URL("../index.css", import.meta.url));
const OUT = fileURLToPath(
  new URL("../../../docs/architecture/theme-tokens.md", import.meta.url),
);

const map = JSON.parse(readFileSync(COLOURMAP, "utf8"));
const css = readFileSync(INDEX_CSS, "utf8");

const cssBlock = (sel) => {
  const m = css.match(
    new RegExp(`${sel.replace(".", "\\.")}\\s*\\{([^}]*)\\}`),
  );
  return m?.[1] ?? "";
};
const cssVar = (block, name) =>
  block.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1] ?? "—";

const STEP_ROLES = {
  10: "Tint fills (badges, icon tiles, selected-row bg)",
  30: "Mid accent — borders, dividers on tint, hover-on-tint",
  50: '**Base accent** — `--accent`, `--ring`, logo "HRM"',
  70: "Hover/pressed (state = next step, never opacity)",
  90: "Dark anchor — `--primary` source, accent-foreground pairs",
};
const SCHEME_NOTES = {
  default:
    ' — brand green (confirmed default)\n\nShares its family with the marketing site\'s editorial register. This is what the app ships as and what "reset to default" restores.',
  teal: " — catalog option",
  graphite:
    " — catalog option (monochrome / no-colour)\n\nThe premium minimal option: near-black accent in lt, near-white in dk, achromatic greys.",
};

const table = (head, rows) =>
  `| ${head.join(" | ")} |\n|${head.map(() => "---").join("|")}|\n${rows.map((r) => `| ${r.join(" | ")} |`).join("\n")}\n`;

const NEUTRAL_ORDER = [
  "background",
  "card",
  "popover",
  "surface-elevated",
  "muted",
  "secondary",
  "border",
  "input",
  "foreground",
  "muted-foreground",
];

const parts = [];
parts.push(`# myOfficeHRM — Design Token Hex Reference

<!--
status: generated — emitted by packages/theme/scripts/generate-theme-tokens.mjs
generated-from: packages/theme/colourmap.json (+ status tokens from index.css)
do-not-edit: regenerate via \`pnpm generate:theme-tokens\`
class: reference doc — NOT normative (spec 17 names schemes/roles only)
-->

Machine-readable palette values, emitted for humans. **Live source:**
\`packages/theme/colourmap.json\` — this document is a GENERATED artifact
(JSON → doc); if it and the JSON disagree, the JSON wins and the doc is
stale — regenerate, don't patch.

Pattern: MiDee named colour schemes. Each scheme = a 5-step accent scale
(10/30/50/70/90) **plus a neutral surface ramp**, in light (\`lt\`) and dark
(\`dk\`) variants; \`dk\` inverts so a semantic token means the same *role* in
both modes. Neutral ramps share one lightness ladder — only hue/chroma
shift per scheme, so contrast carries over by construction.
`);

for (const [name, scheme] of Object.entries(map)) {
  const note = SCHEME_NOTES[name] ?? " — catalog option";
  parts.push(`## Scheme: \`${name}\`${note}

Accent:

${table(
  name === "default"
    ? ["Step", "`lt`", "`dk`", "Role"]
    : ["Step", "`lt`", "`dk`"],
  Object.entries(scheme.lt).map(([step, lt]) =>
    name === "default"
      ? [step, `\`${lt}\``, `\`${scheme.dk[step]}\``, STEP_ROLES[step] ?? ""]
      : [step, `\`${lt}\``, `\`${scheme.dk[step]}\``],
  ),
)}
Neutrals:

${table(
  ["Token", "`lt`", "`dk`"],
  NEUTRAL_ORDER.map((t) => [
    `\`${t}\``,
    `\`${scheme.neutrals.lt[t]}\``,
    `\`${scheme.neutrals.dk[t]}\``,
  ]),
)}`);
}

parts.push(`## Derived semantic tokens (all schemes)

- \`--accent\` = step 50 · \`--primary\` = step 90 (lt dark-anchor / dk
  near-white) · \`--ring\` = \`--accent\`
- \`--accent-foreground\` / \`--primary-foreground\` = the scheme's vetted
  pair — the scheme-css plugin emits the candidate (step-10, near-white,
  near-black) maximising minimum AA contrast across the fill and its
  step-70 hover, per scheme per mode
- Hover on accent = step 70 · tint surfaces = step 10 · accent borders = step 30
- \`card/popover/secondary-foreground\` = \`foreground\`
- \`--muted-hover\` = color-mix of \`--muted\` toward \`--foreground\`
  (dedicated hover token — spec 17 §4)
`);

const ltBlock = cssBlock(":root");
const dkBlock = cssBlock(".dark");
parts.push(`## Status — global, does NOT re-tint per scheme

${table(
  ["Token", "`lt`", "`lt-foreground`", "`dk`", "`dk-foreground`"],
  ["success", "warning", "destructive"].map((s) => [
    `\`${s}\``,
    `\`${cssVar(ltBlock, s)}\``,
    `\`${cssVar(ltBlock, `${s}-foreground`)}\``,
    `\`${cssVar(dkBlock, s)}\``,
    `\`${cssVar(dkBlock, `${s}-foreground`)}\``,
  ]),
)}
Destructive hover (dedicated token, spec 17 §4): \`${cssVar(ltBlock, "destructive-hover")}\` (lt) ·
\`${cssVar(dkBlock, "destructive-hover")}\` (dk).
`);

parts.push(`## Shape / elevation / type

- \`--radius: 0.5rem\` (8px — MiDee standard); sm/md/lg/xl derived −4/−2/0/+4px
- \`shadow-sm/md/lg\`: lt = primary-tinted color-mix (follows scheme anchor);
  dk = black alpha 0.4/0.5/0.6 (global)
- \`--font-sans\`: Inter Variable (bundled, fontsource — no CDN)
- \`--font-mono\`: system mono stack

## Rules (mirror of spec 17 language)

1. Components reference **steps/roles**, never raw hex.
2. State change = adjacent scale step; no \`/85\`-style opacity states.
3. \`dk\` step N = \`lt\` step (100−N) — semantic inversion, not restated palettes.
4. Every filled token ships a vetted \`-foreground\` pair (WCAG AA).
5. \`--ring\`/\`--accent\`/\`--primary\` are aliases — retheme = swap scale + ramp.
6. \`default\` is itself a scheme — "reset to default" = re-apply \`default\`.
7. Scheme = accent scale + neutral ramp on a fixed lightness ladder;
   statuses stay global.
`);

writeFileSync(OUT, parts.join("\n"));
console.log(`generate-theme-tokens: wrote ${OUT}`);
