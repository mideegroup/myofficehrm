import { useCallback, useSyncExternalStore } from "react";

/**
 * App-side dark mode (spec 17 §6) — the theme package ships no mode helper,
 * so the key/logic lives here and must stay identical to the inline
 * pre-paint script in index.html: localStorage["mode"] = "light" | "dark";
 * no stored value → follow prefers-color-scheme.
 *
 * The effective mode is ONE module-level store every consumer subscribes
 * to — the header `ModeToggle` and any other surface (the dashboard's
 * SettingsCard check) can never hold divergent copies and write a stale
 * preference back over a newer one.
 */
export type Mode = "light" | "dark";

const MODE_KEY = "mode";
/* The theme-applied default is a SEPARATE key: writing it into the user-
 * preference key made the first theme default stick forever (the user
 * key never read null again, so later theme defaults never applied).
 * Resolution: user-explicit toggle > theme default > system. */
const THEME_MODE_KEY = "moh.theme.modeDefault";

function persistedMode(): Mode | null {
  try {
    const v = localStorage.getItem(MODE_KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function persistedThemeDefault(): Mode | null {
  try {
    const v = localStorage.getItem(THEME_MODE_KEY);
    return v === "light" || v === "dark" ? v : null;
  } catch {
    return null;
  }
}

function systemMode(): Mode {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function resolveMode(): Mode {
  return persistedMode() ?? persistedThemeDefault() ?? systemMode();
}

// Initial state mirrors the resolution the inline script already applied
// pre-paint — then reconcile the class once: another tab can have
// written `mode` in the window between paint and this module's eval,
// leaving the class on the older value.
let mode: Mode = resolveMode();
const listeners = new Set<() => void>();

// The `.dark` class renders `pinned ? light : mode`. While an auth /
// recovery surface pins the scheme, the preference keeps tracking
// user/system writes (cross-tab included) — the pin only holds back
// the CLASS, and releasing it re-syncs from the live preference
// instead of a mount-time snapshot that a cross-tab write may have
// already invalidated.
let pinned = false;

function syncClass(): void {
  document.documentElement.classList.toggle("dark", !pinned && mode === "dark");
}
syncClass();

/**
 * Pin the rendered scheme to light until the returned release runs.
 * The store + localStorage keep tracking the real preference under
 * the pin; on release the class re-syncs from the LIVE mode.
 */
export function pinLight(): () => void {
  pinned = true;
  syncClass();
  return () => {
    pinned = false;
    syncClass();
  };
}

// `localStorage["mode"]` is the cross-tab source — the `storage` event
// fires in OTHER documents only (this tab's own writes go through
// applyMode), so a theme flip anywhere updates every open workspace
// instead of leaving them on the value resolved at their boot.
window.addEventListener("storage", (e) => {
  // key === null means clear() — re-resolve either way.
  if (e.key !== null && e.key !== MODE_KEY && e.key !== THEME_MODE_KEY) return;
  const next = resolveMode();
  if (next === mode) return;
  mode = next;
  syncClass();
  listeners.forEach((l) => l());
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyModePreference(next: Mode): void {
  applyMode(next);
}

/** The active theme's modeDefault — a tenant-level input, not a user
 *  choice: stored under its own key so an explicit user toggle (the
 *  MODE_KEY write) wins once set, while a NEW theme's default still
 *  applies to users who never toggled. `null` clears (theme follows
 *  system). */
export function applyThemeModeDefault(next: Mode | null): void {
  try {
    if (next === null) localStorage.removeItem(THEME_MODE_KEY);
    else localStorage.setItem(THEME_MODE_KEY, next);
  } catch {
    /* storage unavailable */
  }
  const resolved = resolveMode();
  if (resolved === mode) return;
  mode = resolved;
  syncClass();
  listeners.forEach((l) => l());
}

function applyMode(next: Mode): void {
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch {
    /* storage unavailable */
  }
  mode = next;
  syncClass();
  listeners.forEach((l) => l());
}

export function useDarkMode() {
  const current = useSyncExternalStore(subscribe, () => mode);

  const setMode = useCallback((next: Mode) => {
    applyMode(next);
  }, []);

  const toggle = useCallback(
    () => setMode(current === "dark" ? "light" : "dark"),
    [current, setMode],
  );

  return { mode: current, isDark: current === "dark", setMode, toggle };
}
