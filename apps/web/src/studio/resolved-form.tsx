import { Button, Card, Input, Textarea } from "@myofficehrm/ui";
import {
  evaluateCondition,
  evaluateFieldRules,
  type ConditionOrLiteralBoolean,
  type FieldRuleMap,
  type FieldType,
} from "@myofficehrm/studio-schemas";
import { useMemo, useState } from "react";

import { t } from "../i18n";
import type { FormDescriptor, FormFieldDescriptor } from "../types/studio";

export type StudioDraftValues = Record<string, unknown>;

const inputCx =
  "h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-accent-50 disabled:cursor-not-allowed disabled:opacity-60";

function valueEquals(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function fieldOptions(field: FormFieldDescriptor) {
  const configured =
    typeof field.config === "object" && field.config !== null
      ? (field.config as Record<string, unknown>)["options"]
      : undefined;
  const rows = Array.isArray(configured) ? configured : (field.options ?? []);
  return rows
    .map((option) => {
      if (typeof option !== "object" || option === null) return null;
      const row = option as { key?: unknown; value?: unknown; label?: unknown };
      const value = row.key ?? row.value;
      return typeof value === "string"
        ? {
            value,
            label: typeof row.label === "string" ? row.label : value,
          }
        : null;
    })
    .filter(
      (option): option is { value: string; label: string } => option !== null,
    );
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function FieldControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: FormFieldDescriptor & { type: FieldType };
  value: unknown;
  disabled: boolean;
  onChange(value: unknown): void;
}) {
  const id = `studio-field-${field.key}`;
  const text = textValue(value);
  const common = {
    id,
    disabled,
    "aria-label": field.label,
    "data-field-key": field.key,
  } as const;

  switch (field.type) {
    case "textarea":
      return (
        <Textarea
          {...common}
          value={text}
          placeholder={field.placeholder}
          onChange={(event) =>
            onChange(event.target.value === "" ? null : event.target.value)
          }
        />
      );
    case "number":
      return (
        <Input
          {...common}
          type="number"
          // The browser default step of 1 makes native validation reject
          // valid fractional input; the schema bounds magnitude, not
          // fractions (config.integer is server-validated on submit).
          step="any"
          value={text}
          placeholder={field.placeholder}
          onChange={(event) =>
            onChange(
              event.target.value === "" ? null : Number(event.target.value),
            )
          }
        />
      );
    case "currency": {
      // currencyValueSchema is `{amountMinor: decimal-integer-STRING,
      // currencyCode}` — the wire type is a string, and clearing the
      // amount must clear the FIELD (null), not send a null inside the
      // object.
      const row =
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)
          : {};
      const currencyCode =
        typeof row["currencyCode"] === "string" ? row["currencyCode"] : "LKR";
      return (
        <div className="grid grid-cols-[1fr_96px] gap-2">
          <Input
            {...common}
            type="number"
            step="any"
            value={row["amountMinor"] == null ? "" : String(row["amountMinor"])}
            onChange={(event) => {
              if (event.target.value === "") {
                onChange(null);
                return;
              }
              onChange({
                amountMinor: String(event.target.value),
                currencyCode,
              });
            }}
          />
          <Input
            aria-label={`${field.label} currency`}
            disabled={disabled}
            value={currencyCode}
            onChange={(event) => {
              if (row["amountMinor"] == null || row["amountMinor"] === "") {
                return;
              }
              onChange({
                amountMinor: String(row["amountMinor"]),
                currencyCode: event.target.value.toUpperCase(),
              });
            }}
          />
        </div>
      );
    }
    case "date":
      return (
        <Input
          {...common}
          type="date"
          value={text}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );
    case "date-time":
      // datetimeValueSchema demands an offset-bearing ISO instant; the
      // datetime-local input carries no zone. Convert local-input → UTC
      // ISO on change and ISO → local-input for display.
      return (
        <Input
          {...common}
          type="datetime-local"
          value={isoToLocalInput(text)}
          onChange={(event) => {
            if (event.target.value === "") {
              onChange(null);
              return;
            }
            const parsed = new Date(event.target.value);
            onChange(
              Number.isNaN(parsed.getTime()) ? null : parsed.toISOString(),
            );
          }}
        />
      );
    case "boolean":
      return (
        <label className="flex min-h-10 items-center gap-2 text-sm text-foreground">
          <input
            {...common}
            type="checkbox"
            className="size-4 accent-accent"
            checked={value === true}
            onChange={(event) => onChange(event.target.checked)}
          />
          {value === true ? t("common.yes") : t("common.no")}
        </label>
      );
    case "select":
    case "radio": {
      const options = fieldOptions(field);
      return (
        <select
          {...common}
          className={inputCx}
          value={text}
          onChange={(event) =>
            onChange(event.target.value === "" ? null : event.target.value)
          }
        >
          <option value="">{t("common.select")}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    case "multi-select": {
      const options = fieldOptions(field);
      const selected = Array.isArray(value) ? value.map(String) : [];
      return (
        <select
          {...common}
          multiple
          className="min-h-24 w-full rounded-lg border border-input bg-background px-3 py-2 text-sm"
          value={selected}
          onChange={(event) =>
            onChange(
              Array.from(event.target.selectedOptions).map(
                (option) => option.value,
              ),
            )
          }
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    case "email":
      return (
        <Input
          {...common}
          type="email"
          value={text}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );
    case "phone":
      return (
        <Input
          {...common}
          type="tel"
          value={text}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );
    case "url":
      return (
        <Input
          {...common}
          type="url"
          value={text}
          placeholder={field.placeholder}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );
    default:
      return (
        <Input
          {...common}
          value={text}
          placeholder={field.placeholder}
          onChange={(event) =>
            onChange(event.target.value === "" ? null : event.target.value)
          }
        />
      );
  }
}

function fieldTypesOf(
  fields: FormFieldDescriptor[],
): Record<string, FieldType> {
  return Object.fromEntries(
    fields
      .filter((field) => field.type !== undefined)
      .map((field) => [field.key, field.type as FieldType]),
  );
}

/** ISO instant → `datetime-local` input value in the browser's own zone.
 *  Unparseable input passes through unchanged (the control shows blank). */
function isoToLocalInput(iso: string): string {
  if (iso === "") return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso.slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}T${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
}

function rulesFor(fields: FormFieldDescriptor[]): FieldRuleMap {
  const rules: Record<
    string,
    {
      visibility?: ConditionOrLiteralBoolean | undefined;
      readOnly?: ConditionOrLiteralBoolean | undefined;
    }
  > = {};
  for (const field of fields) {
    rules[field.key] = {
      ...(field.visibility === undefined
        ? {}
        : { visibility: field.visibility }),
      ...(field.readOnly === undefined ? {} : { readOnly: field.readOnly }),
    };
  }
  return rules;
}

function ResolvedFormInner({
  descriptor,
  initialValues,
  extraValues = {},
  extraFieldTypes = {},
  draftOverrides,
  errors = {},
  submitting = false,
  onSubmit,
}: {
  descriptor: FormDescriptor;
  initialValues: StudioDraftValues;
  /** Read-only inputs to rule evaluation only — never rendered (they
   *  are not descriptor fields), never submitted (submission iterates
   *  descriptor fields). ESS surfaces use this for builtin values a
   *  visibility/read-only condition may reference. */
  extraValues?: StudioDraftValues;
  /** Rejected edits re-seeded after a partial save: applied to the
   *  DRAFT at mount but never to the baseline, so they still diff as
   *  changed and resubmit. Without this the keyed remount after a
   *  partial-success reload would silently discard the user's rejected
   *  edits along with the failure errors. */
  /** Field types keyed by form key for the evaluation-only extraValues
   *  — same keying as extraValues. Merged UNDER the descriptor's own
   *  types so a rendered field's type always wins. */
  extraFieldTypes?: Record<string, FieldType>;
  draftOverrides?: StudioDraftValues | undefined;
  errors?: Record<string, string>;
  submitting?: boolean;
  onSubmit(changed: StudioDraftValues): void;
}) {
  const fields = useMemo(
    () => descriptor.sections.flatMap((section) => section.fields),
    [descriptor],
  );
  const baseline = () => {
    const base: StudioDraftValues = { ...extraValues };
    for (const field of fields) {
      base[field.key] = initialValues[field.key] ?? field.default ?? null;
    }
    return base;
  };
  const [values, setValues] = useState<StudioDraftValues>(() => {
    const draft = baseline();
    if (draftOverrides !== undefined) {
      for (const field of fields) {
        if (field.key in draftOverrides)
          draft[field.key] = draftOverrides[field.key];
      }
    }
    return draft;
  });
  const [initial] = useState(baseline);
  const fieldTypes = useMemo(
    // extraFieldTypes types the evaluation-only values (extraValues): a
    // condition referencing a builtin input whose row was stripped from
    // the render descriptor still needs the field's TYPE — the evaluator
    // rejects typeless references before it ever reads the value.
    () => ({ ...extraFieldTypes, ...fieldTypesOf(fields) }),
    [fields, extraFieldTypes],
  );

  const evaluation = useMemo(() => {
    try {
      return evaluateFieldRules(rulesFor(fields), values, { fieldTypes });
    } catch (error) {
      console.warn("Studio condition evaluation failed", error);
      return { order: [], visibility: {}, readOnly: {} };
    }
  }, [fields, values, fieldTypes]);

  const setValue = (key: string, value: unknown) => {
    setValues((current) => ({ ...current, [key]: value }));
  };

  const submit = () => {
    const changed: StudioDraftValues = {};
    for (const field of fields) {
      // Submission uses the same visibility/read-only evaluation as
      // rendering: a field a live condition hides (or locks) is not the
      // user's edit to make, and the server correctly rejects it with
      // `hidden-field`/`read-only-field` — an error with no visible
      // control to attach to. Pruned dependents never appear in the
      // descriptor, so they are absent here by construction.
      if (
        evaluation.visibility[field.key] === false ||
        evaluation.readOnly[field.key] === true
      ) {
        continue;
      }
      if (!valueEquals(values[field.key], initial[field.key])) {
        changed[field.key] = values[field.key] ?? null;
      }
    }
    onSubmit(changed);
  };

  if (descriptor.unresolved === true) {
    console.warn("Unresolved form descriptor", descriptor.reason);
  }

  // Form-level error summary: server rejections keyed to a field that is
  // not currently rendered (hidden by a live condition, or unmappable —
  // `__form`) have no control to attach to; surface them here instead of
  // dropping them.
  const visibleKeys = new Set(
    fields
      .filter(
        (field) =>
          field.unresolved !== true &&
          field.type !== undefined &&
          evaluation.visibility[field.key] !== false,
      )
      .map((field) => field.key),
  );
  const formLevelErrors = Object.entries(errors).filter(
    ([key]) => key === "__form" || !visibleKeys.has(key),
  );

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {formLevelErrors.length === 0 ? null : (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
        >
          <p className="font-medium">{t("studio.formErrorSummary")}</p>
          <ul className="mt-1 list-disc pl-5">
            {formLevelErrors.map(([key, message]) => (
              <li key={key}>{message}</li>
            ))}
          </ul>
        </div>
      )}
      {descriptor.sections
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((section) => {
          if (section.unresolved === true) {
            console.warn(
              "Unresolved form section skipped",
              section.key,
              section.reason,
            );
            return null;
          }
          let sectionVisible = true;
          try {
            sectionVisible =
              section.visibility === undefined
                ? true
                : typeof section.visibility === "boolean"
                  ? section.visibility
                  : evaluateCondition(section.visibility, values, {
                      fieldTypes,
                    });
          } catch (error) {
            console.warn("Studio section condition evaluation failed", error);
          }
          if (!sectionVisible) return null;
          const rows = section.fields
            .slice()
            .sort((a, b) => a.position - b.position)
            .map((field) => {
              if (field.unresolved === true || field.type === undefined) {
                console.warn(
                  "Unresolved form field skipped",
                  field.key,
                  field.reason ?? "missing-type",
                );
                return null;
              }
              if (evaluation.visibility[field.key] === false) return null;
              const readOnly = evaluation.readOnly[field.key] === true;
              const typedField = field as FormFieldDescriptor & {
                type: FieldType;
              };
              return (
                <div
                  key={field.key}
                  data-studio-field={field.key}
                  className="space-y-1.5"
                >
                  <label
                    htmlFor={`studio-field-${field.key}`}
                    className="text-sm font-medium text-foreground"
                  >
                    {field.label}
                    {field.required ? (
                      <span className="ml-1 text-destructive">*</span>
                    ) : null}
                  </label>
                  <FieldControl
                    field={typedField}
                    value={values[field.key]}
                    disabled={readOnly || submitting}
                    onChange={(value) => setValue(field.key, value)}
                  />
                  {field.helpText === undefined ? null : (
                    <p className="text-xs text-muted-foreground">
                      {field.helpText}
                    </p>
                  )}
                  {errors[field.key] === undefined ? null : (
                    <p role="alert" className="text-xs text-destructive">
                      {errors[field.key]}
                    </p>
                  )}
                </div>
              );
            })
            .filter(Boolean);
          return (
            <Card key={section.key} className="p-5">
              <h2 className="mb-4 text-base font-semibold text-foreground">
                {section.title}
              </h2>
              <div className="grid gap-4 md:grid-cols-2">{rows}</div>
            </Card>
          );
        })}
      <div className="flex justify-end">
        <Button type="submit" disabled={submitting}>
          {submitting ? t("common.saving") : t("common.save")}
        </Button>
      </div>
    </form>
  );
}
/** Wrapper keyed by the initial-value payload: after a save+refetch, the
 *  server-owned record becomes the new baseline instead of the form silently
 *  keeping the pre-save draft/change set in component state. Keying on the
 *  serialized values (not the object identity) avoids resetting while the
 *  user types merely because a parent re-render rebuilt the same object. */
export function ResolvedForm(props: {
  descriptor: FormDescriptor;
  initialValues: StudioDraftValues;
  extraValues?: StudioDraftValues;
  extraFieldTypes?: Record<string, FieldType>;
  draftOverrides?: StudioDraftValues | undefined;
  errors?: Record<string, string>;
  submitting?: boolean;
  onSubmit(changed: StudioDraftValues): void;
}) {
  return (
    <ResolvedFormInner
      key={JSON.stringify([props.initialValues, props.extraValues ?? {}])}
      {...props}
    />
  );
}
