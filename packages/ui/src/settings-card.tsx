import { ArrowRight, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { useState } from "react";
import { Button } from "./button";
import { ConfirmDialog } from "./confirm-dialog";
import { Input } from "./input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "./select";
import { Switch } from "./switch";

/** One row of a settings card. `key` is the row's label + identity;
 *  `type` picks the control — `toggle` reads `"on"`/`"off"` values,
 *  `select` needs `choices`, everything else is an `Input` variant. */
export interface SettingsOption {
  key: string;
  description?: string | undefined;
  type?: "text" | "email" | "number" | "select" | "toggle" | undefined;
  choices?: string[] | undefined;
  min?: number | undefined;
}

/** Configuration card: a titled card rendering a list of setting
 *  options (label + description + input/select/switch) with
 *  save/reset. Used by the Organization page and module settings pages
 *  alike.
 *
 *  Adapted from the prototype: the demo `settingsMeta` registry
 *  (descriptions/choices/initial values keyed by label, with fictional
 *  org data baked in) is replaced by explicit `options` + CONTROLLED
 *  `values`/`onValueChange` — the card no longer owns invented org
 *  state or a fake save; `onSave` receives the staged values, `onReset`
 *  fires only after the built-in reset confirmation (the ConfirmDialog
 *  pattern is part of the card, kept internal). */
export function SettingsCard({
  title,
  description,
  options,
  values,
  onValueChange,
  onSave,
  onReset,
  adminOnly = true,
  children,
  saveLabel = "Save changes",
  resetLabel = "Reset",
}: {
  title: string;
  description: string;
  options: SettingsOption[];
  values: Record<string, string>;
  onValueChange: (key: string, value: string) => void;
  onSave?: ((values: Record<string, string>) => void) | undefined;
  onReset?: (() => void) | undefined;
  adminOnly?: boolean | undefined;
  children?: ReactNode | undefined;
  saveLabel?: string | undefined;
  resetLabel?: string | undefined;
}) {
  const [confirmReset, setConfirmReset] = useState(false);
  const setValue = (key: string, val: string) => {
    onValueChange(key, val);
  };

  return (
    <section className="rounded-xl border border-border bg-card shadow-sm">
      <div className="flex items-start justify-between gap-4 border-b border-border p-5">
        <div>
          <span className="text-[11px] font-bold tracking-[0.12em] text-accent">
            CONFIGURATION
          </span>
          <h2 className="mt-1.5 text-xl font-semibold tracking-tight">
            {title}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{description}</p>
        </div>
        {adminOnly && (
          <span className="flex items-center gap-1.5 whitespace-nowrap rounded-md bg-muted px-2.5 py-1.5 text-[11px] font-semibold text-muted-foreground">
            <ShieldCheck size={15} aria-hidden="true" /> Admin only
          </span>
        )}
      </div>

      <div className="px-5">
        {options.map((option, index) => (
          <div
            key={option.key}
            className="flex min-h-[68px] items-center justify-between gap-8 border-b border-border py-3 last:border-0"
          >
            <div className="min-w-0">
              <label
                htmlFor={`${title}-${index}`}
                className="text-sm font-semibold"
              >
                {option.key}
              </label>
              <small className="mt-0.5 block text-xs text-muted-foreground">
                {option.description ??
                  "Configure this preference for your organization."}
              </small>
            </div>
            {option.type === "toggle" ? (
              <Switch
                id={`${title}-${index}`}
                checked={values[option.key] === "on"}
                onCheckedChange={(v) => setValue(option.key, v ? "on" : "off")}
                aria-label={`${option.key} ${values[option.key] === "on" ? "enabled" : "disabled"}`}
              />
            ) : option.type === "select" ? (
              <Select
                value={values[option.key]}
                onValueChange={(v) => setValue(option.key, v)}
              >
                <SelectTrigger id={`${title}-${index}`} className="w-52">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(option.choices ?? []).map((x) => (
                    <SelectItem key={x} value={x}>
                      {x}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <Input
                id={`${title}-${index}`}
                type={
                  option.type === "number"
                    ? "number"
                    : option.type === "email"
                      ? "email"
                      : "text"
                }
                min={option.type === "number" ? (option.min ?? 0) : undefined}
                value={values[option.key] ?? ""}
                onChange={(e) => setValue(option.key, e.target.value)}
                className="h-9 w-52"
              />
            )}
          </div>
        ))}
        {children}
      </div>

      <div className="flex items-center justify-end gap-2.5 border-t border-border p-5">
        {onReset === undefined ? null : (
          <Button variant="secondary" onClick={() => setConfirmReset(true)}>
            {resetLabel}
          </Button>
        )}
        {onSave === undefined ? null : (
          <Button variant="accent" onClick={() => onSave(values)}>
            {saveLabel} <ArrowRight size={15} aria-hidden="true" />
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={`Reset ${title.toLowerCase()}?`}
        description="All values on this page return to their defaults. This can't be undone."
        confirmLabel="Reset"
        onConfirm={() => onReset?.()}
      />
    </section>
  );
}
