import { Label, Switch } from "@myofficehrm/ui";
import { useDarkMode } from "../theme/use-dark-mode";

/** Light/dark toggle — persists to localStorage["mode"]; the inline
 *  pre-paint script resolves it identically on next load. */
export function ModeToggle() {
  const { isDark, setMode } = useDarkMode();
  return (
    <div className="flex items-center gap-2">
      <Switch
        id="mode-toggle"
        checked={isDark}
        onCheckedChange={(checked) => setMode(checked ? "dark" : "light")}
        aria-label="Dark mode"
      />
      <Label htmlFor="mode-toggle" className="text-muted-foreground">
        Dark
      </Label>
    </div>
  );
}
