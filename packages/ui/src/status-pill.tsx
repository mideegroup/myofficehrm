import { statusTone, type StatusTone } from "./lib/status";
import { cn } from "./lib/utils";

/** Tone → token classes. The status trio's tinted chips pair
 *  `bg-<status>/10` (the 17 §4 enumerated exception — status tokens
 *  carry no step scale) with the CARD foreground: the status tokens'
 *  own `-foreground` is dark in both schemes (fails on dark-mode
 *  tints) and the status colour itself is ~3:1 on a 10% tint (fails
 *  §4's AA floor for 11px text). The solid status colour survives as
 *  the DOT — the glance cue is the hue, the label is neutral text.
 *  `info` follows the same neutral-label rule; `neutral` keeps its
 *  already-vetted muted pairing. */
const TONES: Record<StatusTone, { chip: string; dot: string }> = {
  success: { chip: "bg-success/10 text-foreground", dot: "bg-success" },
  warning: { chip: "bg-warning/10 text-foreground", dot: "bg-warning" },
  info: { chip: "bg-accent-10 text-foreground", dot: "bg-accent" },
  danger: {
    chip: "bg-destructive/10 text-foreground",
    dot: "bg-destructive",
  },
  neutral: {
    chip: "bg-muted text-muted-foreground",
    dot: "bg-muted-foreground",
  },
};

/** Status badge — the canonical way to render any enumerated status.
 *  Tone resolves via `lib/status.ts`; pass `tone` only to override.
 *  The dot carries the solid status colour so the tone reads at a
 *  glance while the label stays AA-legible on the tint. */
export function StatusPill({
  status,
  tone,
  className,
}: {
  status: string;
  tone?: StatusTone | undefined;
  className?: string | undefined;
}) {
  const t = TONES[tone ?? statusTone(status)];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold",
        t.chip,
        className,
      )}
    >
      <i className={cn("size-1.5 rounded-full", t.dot)} aria-hidden="true" />
      {status}
    </span>
  );
}
