import { colourMap, resetScheme } from "@myofficehrm/theme";

import { applyThemeModeDefault } from "../theme/use-dark-mode";
import type { ThemeDescriptor } from "../types/studio";

const LAST_TENANT_KEY = "moh.theme.lastTenant";
const schemeKey = (tenant: string) => `moh.theme.scheme.${tenant}`;
const tokensKey = (tenant: string) => `moh.theme.tokens.${tenant}`;

const THEME_TOKEN_VARS: Record<string, string> = {
  radius: "--radius",
  fontFamily: "--font-sans",
  baseSize: "--studio-base-size",
  headingScale: "--studio-heading-scale",
  sidebarWidth: "--studio-sidebar-width",
  contentWidth: "--studio-content-width",
  // logoFileObjectId is deliberately NOT a CSS variable — an object id
  // is not a consumable style value. A sidebar render through the file
  // pipeline is the honest consumer; until it lands the token still
  // round-trips in the descriptor/server tree, unwritten here.
};

function clearThemeTokens(el: HTMLElement): void {
  for (const cssVar of Object.values(THEME_TOKEN_VARS)) {
    el.style.removeProperty(cssVar);
  }
}

function writeScheme(scheme: string, tenant: string, el: HTMLElement): void {
  if (!(scheme in colourMap)) {
    console.warn("Unknown theme scheme — default applied", scheme);
    resetScheme(el);
    return;
  }
  if (scheme === "default") el.removeAttribute("data-scheme");
  else el.dataset.scheme = scheme;
  try {
    localStorage.setItem(schemeKey(tenant), scheme);
    localStorage.setItem(LAST_TENANT_KEY, tenant);
  } catch {
    /* storage unavailable */
  }
}

export function applyThemeDescriptor(
  descriptor: ThemeDescriptor,
  tenant: string,
  el: HTMLElement = document.documentElement,
): void {
  if (descriptor.unresolved === true) {
    console.warn(
      "Unresolved theme descriptor — default applied",
      descriptor.reason,
    );
  }
  writeScheme(descriptor.scheme, tenant, el);

  clearThemeTokens(el);
  const cached: Record<string, string> = {};
  for (const [key, cssVar] of Object.entries(THEME_TOKEN_VARS)) {
    const value = descriptor.tokens[key];
    if (typeof value === "string" && value !== "") {
      el.style.setProperty(cssVar, value);
      cached[cssVar] = value;
    }
  }
  try {
    if (Object.keys(cached).length === 0) {
      localStorage.removeItem(tokensKey(tenant));
    } else {
      localStorage.setItem(tokensKey(tenant), JSON.stringify(cached));
    }
    localStorage.setItem(LAST_TENANT_KEY, tenant);
  } catch {
    /* storage unavailable */
  }

  // The theme default applies on every paint of THIS theme — a user who
  // never toggled follows the current theme, while an explicit toggle
  // (the `mode` key) keeps winning (use-dark-mode's resolution order).
  applyThemeModeDefault(
    descriptor.modeDefault === "system" ? null : descriptor.modeDefault,
  );
}

export function cachedTenantTheme(): {
  tenant: string;
  scheme: string | null;
  tokens: Record<string, string>;
} | null {
  try {
    const tenant = localStorage.getItem(LAST_TENANT_KEY);
    if (tenant === null || tenant === "") return null;
    const scheme = localStorage.getItem(schemeKey(tenant));
    const rawTokens = localStorage.getItem(tokensKey(tenant));
    const parsed: unknown = rawTokens === null ? {} : JSON.parse(rawTokens);
    return {
      tenant,
      scheme,
      tokens:
        typeof parsed === "object" && parsed !== null
          ? (parsed as Record<string, string>)
          : {},
    };
  } catch {
    return null;
  }
}

export function applyCachedTenantTheme(
  el: HTMLElement = document.documentElement,
): void {
  const cached = cachedTenantTheme();
  if (cached === null) return;
  if (cached.scheme !== null && cached.scheme in colourMap) {
    if (cached.scheme === "default") el.removeAttribute("data-scheme");
    else el.dataset.scheme = cached.scheme;
  }
  for (const [key, value] of Object.entries(cached.tokens)) {
    if (typeof value === "string") el.style.setProperty(key, value);
  }
}
