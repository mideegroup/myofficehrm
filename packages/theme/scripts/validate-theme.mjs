/**
 * validate-theme — colourmap.json structural + contrast gate (spec 17 §§3–4).
 *
 * Structure: every scheme = a 5-step accent scale (10/30/50/70/90) in `lt`
 * and `dk` plus a `neutrals.lt/dk` surface ramp; no other keys — status
 * tokens are global (index.css), never per-scheme.
 *
 * Contrast: every fill ↔ -foreground pair exercised by the token model
 * must meet WCAG AA (4.5:1) — accent/primary pairs per scale, neutral
 * surface/text pairs per ramp, global status pairs from index.css.
 *
 * Run: `node scripts/validate-theme.mjs` (wired as the package `test`).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const COLOURMAP = fileURLToPath(new URL("../colourmap.json", import.meta.url));
const INDEX_CSS = fileURLToPath(new URL("../index.css", import.meta.url));

const STEPS = ["10", "30", "50", "70", "90"];
const NEUTRAL_TOKENS = [
  "background",
  "foreground",
  "card",
  "popover",
  "secondary",
  "muted",
  "muted-foreground",
  "surface-elevated",
  "border",
  "input",
];
const SCHEME_KEYS = ["lt", "dk", "neutrals"];
const AA = 4.5;
const HEX = /^#[0-9A-Fa-f]{6}$/;

const errors = [];
const fail = (msg) => errors.push(msg);

// ---------- structure ----------

const map = JSON.parse(readFileSync(COLOURMAP, "utf8"));
const names = Object.keys(map);
if (!names.includes("default"))
  fail(`scheme catalog must include "default" (spec 17 §3)`);

const checkScale = (scheme, mode, scale) => {
  const keys = Object.keys(scale ?? {});
  for (const s of STEPS)
    if (!keys.includes(s)) fail(`${scheme}.${mode}: missing step ${s}`);
  for (const k of keys)
    if (!STEPS.includes(k)) fail(`${scheme}.${mode}: unexpected key "${k}"`);
  for (const [k, v] of Object.entries(scale ?? {}))
    if (!HEX.test(v))
      fail(`${scheme}.${mode}.${k}: "${v}" is not a #RRGGBB value`);
};

const checkRamp = (scheme, mode, ramp) => {
  const keys = Object.keys(ramp ?? {});
  for (const t of NEUTRAL_TOKENS)
    if (!keys.includes(t))
      fail(`${scheme}.neutrals.${mode}: missing token "${t}"`);
  for (const k of keys)
    if (!NEUTRAL_TOKENS.includes(k))
      fail(`${scheme}.neutrals.${mode}: unexpected token "${k}"`);
  for (const [k, v] of Object.entries(ramp ?? {}))
    if (!HEX.test(v))
      fail(`${scheme}.neutrals.${mode}.${k}: "${v}" is not a #RRGGBB value`);
};

for (const [name, scheme] of Object.entries(map)) {
  for (const k of Object.keys(scheme ?? {})) {
    if (!SCHEME_KEYS.includes(k))
      fail(
        `${name}: unexpected key "${k}" — statuses are global (index.css), never per-scheme`,
      );
  }
  checkScale(name, "lt", scheme?.lt);
  checkScale(name, "dk", scheme?.dk);
  checkRamp(name, "lt", scheme?.neutrals?.lt);
  checkRamp(name, "dk", scheme?.neutrals?.dk);
}

// ---------- WCAG contrast ----------

const srgb = (hex) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const luminance = (hex) => {
  const [r, g, b] = srgb(hex).map(lin);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** Each fill ↔ -foreground pair the token model exercises (spec 17 §4:
 *  every filled state pairs with a vetted -foreground, AA is a product
 *  requirement). */
const pair = (label, fill, fg) => {
  const r = ratio(fill, fg);
  if (r < AA)
    fail(`${label}: ${fill} ↔ ${fg} = ${r.toFixed(2)}:1 < AA ${AA}:1`);
};

/** Mirror of the scheme-css plugin's vetted-pair selection: the
 *  -foreground emitted for a fill family is the candidate maximising the
 *  minimum contrast across the fills that share it (base + step-70
 *  hover). The check fails if even the best candidate misses AA. */
const FG_CANDIDATES = ["#FFFFFF", "#10181A"];
const pickForeground = (fills, step10) => {
  let best = step10;
  let bestMin = Math.min(...fills.map((f) => ratio(f, step10)));
  for (const c of FG_CANDIDATES) {
    const m = Math.min(...fills.map((f) => ratio(f, c)));
    if (m > bestMin) {
      best = c;
      bestMin = m;
    }
  }
  return { fg: best, minRatio: bestMin };
};

for (const [name, scheme] of Object.entries(map)) {
  for (const mode of ["lt", "dk"]) {
    const s = scheme[mode];
    const n = scheme.neutrals[mode];
    const at = `${name}.${mode}`;

    // --accent-foreground covers step-50 fill + step-70 hover
    const accent = pickForeground([s["50"], s["70"]], s["10"]);
    if (accent.minRatio < AA)
      fail(
        `${at} accent-foreground: best candidate ${accent.fg} reaches only ${accent.minRatio.toFixed(2)}:1 < AA`,
      );
    pair(`${at} accent fill (50)`, s["50"], accent.fg);
    pair(`${at} accent hover (70)`, s["70"], accent.fg);

    // --primary-foreground covers step-90 fill + step-70 hover
    const primary = pickForeground([s["90"], s["70"]], s["10"]);
    if (primary.minRatio < AA)
      fail(
        `${at} primary-foreground: best candidate ${primary.fg} reaches only ${primary.minRatio.toFixed(2)}:1 < AA`,
      );
    pair(`${at} primary fill (90)`, s["90"], primary.fg);
    pair(`${at} primary hover (70)`, s["70"], primary.fg);

    pair(`${at} accent-10 fill ↔ foreground`, s["10"], n["foreground"]);
    pair(`${at} accent-30 ↔ foreground`, s["30"], n["foreground"]);

    // Primitive pairings — token combos shipped by packages/ui, not only
    // vetted fill↔-foreground pairs. Avatar initials render accent-90
    // on accent-10 ("coloured initials on tint", spec 17 §4); the
    // earlier accent-50 pairing failed AA in 7/30 scheme/mode pairs.
    pair(`${at} primitive avatar accent-90 ↔ accent-10`, s["90"], s["10"]);
    pair(`${at} background ↔ foreground`, n["background"], n["foreground"]);
    pair(`${at} card ↔ foreground`, n["card"], n["foreground"]);
    pair(`${at} popover ↔ foreground`, n["popover"], n["foreground"]);
    pair(`${at} secondary ↔ foreground`, n["secondary"], n["foreground"]);
    pair(
      `${at} surface-elevated ↔ foreground`,
      n["surface-elevated"],
      n["foreground"],
    );
    pair(`${at} muted ↔ muted-foreground`, n["muted"], n["muted-foreground"]);
    pair(
      `${at} background ↔ muted-foreground`,
      n["background"],
      n["muted-foreground"],
    );
    pair(`${at} card ↔ muted-foreground`, n["card"], n["muted-foreground"]);
  }
}

// Global status tokens live in index.css (:root = lt, .dark = dk) — parse
// them so the fill ↔ -foreground pairs are checked against the file, not
// restated values.
const css = readFileSync(INDEX_CSS, "utf8");
const cssBlock = (sel) => {
  const m = css.match(
    new RegExp(`${sel.replace(".", "\\.")}\\s*\\{([^}]*)\\}`),
  );
  return m?.[1] ?? "";
};
const cssVar = (block, name) =>
  block.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];
for (const [sel, mode] of [
  [":root", "lt"],
  [".dark", "dk"],
]) {
  const block = cssBlock(sel);
  for (const status of ["destructive", "success", "warning"]) {
    const fill = cssVar(block, status);
    const fg = cssVar(block, `${status}-foreground`);
    if (!fill || !fg) {
      fail(
        `index.css ${sel}: --${status} / --${status}-foreground pair missing`,
      );
      continue;
    }
    pair(`status ${status} (${mode})`, fill, fg);
    const hover = cssVar(block, `${status}-hover`);
    if (hover) pair(`status ${status}-hover (${mode})`, hover, fg);
  }
}

if (errors.length) {
  console.error(
    `validate-theme: ${errors.length} failure(s)\n  ${errors.join("\n  ")}`,
  );
  process.exit(1);
}
console.log(
  `validate-theme: ${names.length} schemes OK — structure + AA pairs pass.`,
);
