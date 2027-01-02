import type { ReactNode } from "react";

/** Page header pattern — eyebrow + title + optional description with a
 *  trailing action slot. Every module page opens with this shape so
 *  headings never drift across screens. */
export function PageIntro({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow: string;
  title: string;
  description?: string | undefined;
  action?: ReactNode | undefined;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        <div className="text-[11px] font-bold uppercase tracking-[0.12em] text-accent">
          {eyebrow}
        </div>
        <h1 className="mt-1.5 text-2xl font-semibold tracking-tight sm:text-3xl">
          {title}
        </h1>
        {description && (
          <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {action && (
        <div className="flex flex-wrap items-center gap-2.5">{action}</div>
      )}
    </div>
  );
}
