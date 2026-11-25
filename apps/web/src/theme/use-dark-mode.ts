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

function persistedMode(): Mode | null {
  try {
    const v = localStorage.getItem(MODE_KEY);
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

// Initial state mirrors the resolution the inline script already applied
// pre-paint — then reconcile the class once: another tab can have
// written `mode` in the window between paint and this module's eval,
// leaving the class on the older value.
let mode: Mode = persistedMode() ?? systemMode();
document.documentElement.classList.toggle("dark", mode === "dark");
const listeners = new Set<() => void>();

// `localStorage["mode"]` is the cross-tab source — the `storage` event
// fires in OTHER documents only (this tab's own writes go through
// applyMode), so a theme flip anywhere updates every open workspace
// instead of leaving them on the value resolved at their boot.
window.addEventListener("storage", (e) => {
  // key === null means clear() — re-resolve either way.
  if (e.key !== null && e.key !== MODE_KEY) return;
  const next = persistedMode() ?? systemMode();
  if (next === mode) return;
  document.documentElement.classList.toggle("dark", next === "dark");
  mode = next;
  listeners.forEach((l) => l());
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function applyMode(next: Mode): void {
  document.documentElement.classList.toggle("dark", next === "dark");
  try {
    localStorage.setItem(MODE_KEY, next);
  } catch {
    /* storage unavailable */
  }
  mode = next;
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
