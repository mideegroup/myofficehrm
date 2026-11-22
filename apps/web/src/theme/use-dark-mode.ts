import { useCallback, useState } from "react";

/**
 * App-side dark mode (spec 17 §6) — the theme package ships no mode helper,
 * so the key/logic lives here and must stay identical to the inline
 * pre-paint script in index.html: localStorage["mode"] = "light" | "dark";
 * no stored value → follow prefers-color-scheme.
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

export function useDarkMode() {
  // Initial state mirrors the resolution the inline script already applied
  // pre-paint — the .dark class on <html> is already correct at mount.
  const [mode, setModeState] = useState<Mode>(
    () => persistedMode() ?? systemMode(),
  );

  const setMode = useCallback((next: Mode) => {
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem(MODE_KEY, next);
    } catch {
      /* storage unavailable */
    }
    setModeState(next);
  }, []);

  const toggle = useCallback(
    () => setMode(mode === "dark" ? "light" : "dark"),
    [mode, setMode],
  );

  return { mode, isDark: mode === "dark", setMode, toggle };
}
