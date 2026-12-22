import {
  AlertTriangle,
  CheckCircle2,
  Info,
  type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./lib/utils";

export type AlertTone = "info" | "success" | "warning" | "danger";

export interface AlertProps {
  tone?: AlertTone | undefined;
  title?: string | undefined;
  items?: readonly string[] | undefined;
  children?: ReactNode | undefined;
  className?: string | undefined;
}

const TONES: Record<
  AlertTone,
  { icon: LucideIcon; banner: string; iconClassName: string }
> = {
  info: {
    icon: Info,
    banner: "border-accent-30 bg-accent-10 text-foreground",
    iconClassName: "text-accent",
  },
  success: {
    icon: CheckCircle2,
    banner: "border-success/40 bg-success/10 text-foreground",
    iconClassName: "text-success",
  },
  warning: {
    icon: AlertTriangle,
    banner: "border-warning/40 bg-warning/10 text-foreground",
    iconClassName: "text-warning",
  },
  danger: {
    icon: AlertTriangle,
    banner: "border-destructive/40 bg-destructive/10 text-foreground",
    iconClassName: "text-destructive",
  },
};

/** Persistent inline banner for conditions the operator must keep seeing
 *  until they resolve — validation summaries, load/save failures, warnings
 *  and contextual blockers. It is intentionally non-dismissible: transient
 *  mutation feedback belongs in a toast. `items` is the bulleted summary
 *  lane; `children` carries free-form body content. */
export function Alert({
  tone = "info",
  title,
  items,
  children,
  className,
}: AlertProps) {
  const { icon: Icon, banner, iconClassName } = TONES[tone];
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex items-start gap-3 rounded-lg border px-4 py-3",
        banner,
        className,
      )}
    >
      <Icon
        size={17}
        aria-hidden="true"
        className={cn("mt-0.5 shrink-0", iconClassName)}
      />
      <div className="min-w-0 text-[13px] leading-relaxed">
        {title && <b className="font-semibold">{title}</b>}
        {items && items.length > 0 && (
          <ul className={cn("list-disc pl-4", title && "mt-1")}>
            {items.map((item, index) => (
              <li key={`${index}-${item}`}>{item}</li>
            ))}
          </ul>
        )}
        {children && (
          <div className={cn(title || items?.length ? "mt-1" : undefined)}>
            {children}
          </div>
        )}
      </div>
    </div>
  );
}
