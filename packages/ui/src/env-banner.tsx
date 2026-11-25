import { TriangleAlert } from "lucide-react";
import type { HTMLAttributes } from "react";
import { cn } from "./lib/utils";

/**
 * Environment banner — a visible label strip for non-production
 * deployments (dev/staging/demo) so a screen is never mistaken for the
 * live system. Purely presentational: WHAT to say is the caller's
 * config surface (apps/web derives the label from `VITE_APP_ENV`);
 * when the label is undefined the shell renders nothing — production
 * never allocates the strip.
 */
export function EnvBanner({
  label,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { label: string }) {
  return (
    <div
      role="status"
      className={cn(
        // warning-foreground is the vetted on-warning pair — `text-warning`
        // on the /10 tint fails the 4.5:1 small-text bar in light mode
        // (3.32:1); dark mode needs the light warning glyph on the dark
        // tint, so the pair flips per mode.
        "flex h-8 flex-none items-center justify-center gap-2 border-b border-warning/40 bg-warning/10 px-4 text-xs font-medium text-warning-foreground dark:text-warning",
        className,
      )}
      {...props}
    >
      <TriangleAlert size={13} aria-hidden="true" className="shrink-0" />
      <span className="truncate">{label}</span>
    </div>
  );
}
