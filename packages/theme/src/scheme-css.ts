import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

export const SCHEMES_VIRTUAL_ID = "virtual:schemes.css";
const RESOLVED_ID = "\0" + SCHEMES_VIRTUAL_ID;

type JsonMap = Record<
  string,
  {
    lt: Record<string, string>;
    dk: Record<string, string>;
    neutrals: { lt: Record<string, string>; dk: Record<string, string> };
  }
>;

/**
 * Resolve colourmap.json relative to this file — the single token source
 * lives in the package root, never in a consumer's app tree. When the
 * plugin is loaded unbundled that is `../colourmap.json`; when a bundler
 * inlines the plugin (Vite configs, Storybook main.ts) `import.meta.url`
 * points at the bundle, so fall back to resolving the
 * `@myofficehrm/theme/colourmap.json` package export.
 */
function resolveSchemeJson(): string {
  const local = fileURLToPath(new URL("../colourmap.json", import.meta.url));
  if (existsSync(local)) return local;
  return createRequire(import.meta.url).resolve(
    "@myofficehrm/theme/colourmap.json",
  );
}

// ---------- WCAG contrast helpers (fill ↔ -foreground vetting, spec 17 §4) ----------

const srgb = (hex: string) =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
const lin = (c: number) =>
  c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
const luminance = (hex: string) => {
  const [r, g, b] = srgb(hex).map(lin) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const hi = Math.max(luminance(a), luminance(b));
  const lo = Math.min(luminance(a), luminance(b));
  return (hi + 0.05) / (lo + 0.05);
};

/** -foreground candidates: the scheme's own step-10 first, then the
 *  near-white / near-black constants shared with the status ramps. */
function pickForeground(fills: string[], step10: string): string {
  let best = step10;
  let bestMin = Math.min(...fills.map((f) => ratio(f, step10)));
  for (const c of ["#FFFFFF", "#10181A"]) {
    const m = Math.min(...fills.map((f) => ratio(f, c)));
    if (m > bestMin) {
      best = c;
      bestMin = m;
    }
  }
  return best;
}

/**
 * Emits scheme CSS from colourmap.json — the single source (spec 17 §7).
 * `default` → :root / .dark; every other scheme → [data-scheme] blocks.
 * Each block carries the accent scale, the scheme's neutral ramp, and the
 * vetted `-foreground` pairs (spec 17 §3–4): `--accent-foreground` covers
 * the step-50 fill and its step-70 hover; `--primary-foreground` covers
 * step-90 and the same hover. The candidate maximising the minimum
 * contrast across those fills wins — AA by construction, never by habit.
 * The JSON is re-read on each load so edits hot-apply in dev.
 */
function emitSchemeCss(): string {
  const map = JSON.parse(readFileSync(resolveSchemeJson(), "utf8")) as JsonMap;
  const block = (
    sel: string,
    scale: Record<string, string>,
    neutrals: Record<string, string>,
  ) =>
    `${sel} {\n${Object.entries(scale)
      .map(([step, v]) => `  --accent-${step}: ${v};`)
      .concat(
        Object.entries(neutrals).map(([token, v]) => `  --${token}: ${v};`),
      )
      .concat([
        `  --accent-foreground: ${pickForeground([scale["50"]!, scale["70"]!], scale["10"]!)};`,
        `  --primary-foreground: ${pickForeground([scale["90"]!, scale["70"]!], scale["10"]!)};`,
      ])
      .join("\n")}\n}`;
  const parts = [
    "/* GENERATED from @myofficehrm/theme/colourmap.json — do not edit by hand. */",
  ];
  for (const [name, scheme] of Object.entries(map)) {
    if (name === "default")
      parts.push(
        block(":root", scheme.lt, scheme.neutrals.lt),
        block(".dark", scheme.dk, scheme.neutrals.dk),
      );
    else
      parts.push(
        block(`[data-scheme="${name}"]`, scheme.lt, scheme.neutrals.lt),
        block(`[data-scheme="${name}"].dark`, scheme.dk, scheme.neutrals.dk),
      );
  }
  return parts.join("\n\n") + "\n";
}

export function schemeCss(): Plugin {
  return {
    name: "scheme-css",
    resolveId: (id) => (id === SCHEMES_VIRTUAL_ID ? RESOLVED_ID : undefined),
    load: (id) => (id === RESOLVED_ID ? emitSchemeCss() : undefined),
    configureServer: (server) => {
      server.watcher.add(resolveSchemeJson());
    },
    handleHotUpdate: ({ file, server }) => {
      if (!file.replace(/\\/g, "/").endsWith("/colourmap.json")) return;
      const mod = server.moduleGraph.getModuleById(RESOLVED_ID);
      if (mod) {
        server.moduleGraph.invalidateModule(mod);
        return [mod];
      }
    },
  };
}

export default schemeCss;
