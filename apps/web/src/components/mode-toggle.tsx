import { Moon, Sun } from "lucide-react";

import { useDarkMode } from "../theme/use-dark-mode";

/** Light/dark toggle — the prototype index page's icon button carried
 *  onto the app `useDarkMode` mechanism (localStorage["mode"]; the
 *  inline pre-paint script resolves it identically on next load). */
export function ModeToggle() {
  const { isDark, toggle } = useDarkMode();
  return (
    <button
      type="button"
      aria-label={isDark ? "Switch to light mode" : "Switch to dark mode"}
      onClick={toggle}
      className="grid size-9 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
    >
      {isDark ? <Sun size={18} /> : <Moon size={18} />}
    </button>
  );
}
