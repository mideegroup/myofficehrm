import {
  Button,
  Card,
  Checkbox,
  DatePicker,
  EmptyState,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Skeleton,
  StatusPill,
  Textarea,
  cn,
} from "@myofficehrm/ui";
import { CalendarPlus, GitBranch, ShieldOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { formatBizDate, t } from "../../i18n";
import { fieldErrors, friendlyErrorWithCode } from "../../lib/api-error";
import {
  bizDateFromPicker,
  pickerDateFromBiz,
  todayBiz,
} from "../../lib/business-dates";
import { leaveApi } from "../../services/leave";
import { orgApi } from "../../services/org";
import {
  LEAVE_ACCRUAL_FREQUENCIES,
  LEAVE_PRORATION_RULES,
  type LegalEntityDto,
  type LeavePolicyDto,
  type LeaveTypeDto,
} from "../../types/leave";
import { LeaveTypeChip } from "./components";

/** §3.1's window classes — derived from business dates, never from a
 *  server flag (the wire carries only `[from, to)`). */
type WindowClass = "live" | "future" | "closed";

function windowClass(p: LeavePolicyDto, today: string): WindowClass {
  if (p.effectiveTo !== null && p.effectiveTo <= today) return "closed";
  if (p.effectiveFrom > today) return "future";
  return "live";
}

/** Server `VALIDATION_FAILED` paths → the form's field keys. */
const POLICY_PATHS: Record<string, string> = {
  leaveTypeId: "leaveTypeId",
  name: "name",
  accrualRate: "accrualRate",
  accrualFrequency: "accrualFrequency",
  prorationRule: "prorationRule",
  carryoverCap: "carryoverCap",
  carryoverExpiryMonths: "carryoverExpiryMonths",
  "eligibility.legalEntityIds": "legalEntityIds",
  "eligibility.minTenureDays": "minTenureDays",
  "eligibility.employmentTypes": "employmentTypes",
  effectiveFrom: "effectiveFrom",
  effectiveTo: "effectiveTo",
};

interface PolicyFormState {
  name: string;
  effectiveFrom: string;
  effectiveTo: string;
  accrualFrequency: string;
  accrualRate: string;
  prorationRule: string;
  carryoverCap: string;
  carryoverExpiryMonths: string;
  legalEntityIds: string[];
  minTenureDays: string;
  employmentTypes: string;
}

const EMPTY_POLICY: PolicyFormState = {
  name: "",
  effectiveFrom: "",
  effectiveTo: "",
  accrualFrequency: "none",
  accrualRate: "",
  prorationRule: "none",
  carryoverCap: "",
  carryoverExpiryMonths: "",
  legalEntityIds: [],
  minTenureDays: "",
  employmentTypes: "",
};

const num = (s: string): number | undefined =>
  s.trim() === "" ? undefined : Number(s);

/** The §3.1 succession write — a window create. The form state is
 *  ALL of §3.3's grammar: accrual pair (the schema biconditional —
 *  rate ⟺ frequency ≠ none, mirrored client-side AND surfaced via
 *  server path-map when the server still vetoes), proration, the
 *  carryover pair, the eligibility triple, and the `[from, to)` edge.
 *  The server's own overlap check auto-closes an open-ended
 *  predecessor at `effectiveFrom` — the "new version" flow. */
function PolicySheet({
  open,
  leaveTypeId,
  legalEntities,
  entitiesError,
  onClose,
  onSaved,
}: {
  open: boolean;
  leaveTypeId: string;
  legalEntities: LegalEntityDto[] | null;
  entitiesError: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<PolicyFormState>(EMPTY_POLICY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [topError, setTopError] = useState<{
    message: string;
    code?: string;
  }>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setTopError(undefined);
    setForm({ ...EMPTY_POLICY, effectiveFrom: todayBiz() });
  }, [open]);

  const set = <K extends keyof PolicyFormState>(
    key: K,
    value: PolicyFormState[K],
  ) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => {
      const next = { ...e };
      delete next[key];
      return next;
    });
  };

  const save = async () => {
    const next: Record<string, string> = {};
    if (form.name.trim() === "") next.name = t("common.required");
    if (form.effectiveFrom === "") next.effectiveFrom = t("common.required");
    const rate = num(form.accrualRate);
    if (form.accrualFrequency !== "none" && rate === undefined) {
      next.accrualRate = t("admin.leave.policies.form.error.rateRequired");
    }
    if (form.accrualFrequency === "none" && form.accrualRate.trim() !== "") {
      next.accrualRate = t("admin.leave.policies.form.error.rateWithNone");
    }
    if (
      form.effectiveTo !== "" &&
      form.effectiveFrom !== "" &&
      form.effectiveTo <= form.effectiveFrom
    ) {
      next.effectiveTo = t("leave.form.error.endBeforeStart");
    }
    const tenure = num(form.minTenureDays);
    if (
      form.minTenureDays.trim() !== "" &&
      (tenure === undefined || !Number.isInteger(tenure) || tenure < 0)
    ) {
      next.minTenureDays = t("admin.leave.policies.form.error.tenure");
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;

    const employmentTypes = form.employmentTypes
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s !== "");
    const eligibility =
      form.legalEntityIds.length === 0 &&
      tenure === undefined &&
      employmentTypes.length === 0
        ? null
        : {
            ...(form.legalEntityIds.length > 0
              ? { legalEntityIds: form.legalEntityIds }
              : {}),
            ...(tenure === undefined ? {} : { minTenureDays: tenure }),
            ...(employmentTypes.length > 0 ? { employmentTypes } : {}),
          };

    setSaving(true);
    setTopError(undefined);
    try {
      await leaveApi.createPolicy({
        leaveTypeId,
        name: form.name.trim(),
        effectiveFrom: form.effectiveFrom,
        ...(form.effectiveTo === "" ? {} : { effectiveTo: form.effectiveTo }),
        accrualFrequency: form.accrualFrequency as
          "none" | "monthly" | "yearly" | "perPeriod",
        ...(rate === undefined ? {} : { accrualRate: rate }),
        prorationRule: form.prorationRule as
          "none" | "daily" | "completed-months",
        carryoverCap: num(form.carryoverCap) ?? null,
        carryoverExpiryMonths: num(form.carryoverExpiryMonths) ?? null,
        eligibility,
      });
      onSaved();
    } catch (e) {
      const fields = fieldErrors(e, POLICY_PATHS);
      if (Object.keys(fields).length > 0) {
        setErrors((prev) => ({ ...prev, ...fields }));
      } else {
        setTopError(friendlyErrorWithCode(e));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{t("admin.leave.policies.form.title")}</SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>
          {t("admin.leave.policies.form.description")}
        </SheetDescription>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <Field
            label={t("admin.leave.policies.form.name")}
            htmlFor="policy-name"
            required
            error={errors["name"]}
          >
            <Input
              id="policy-name"
              maxLength={200}
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              aria-invalid={errors["name"] !== undefined}
            />
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("admin.leave.policies.form.effectiveFrom")}
              required
              description={t("admin.leave.policies.form.effectiveFrom.hint")}
              error={errors["effectiveFrom"]}
            >
              <DatePicker
                value={
                  form.effectiveFrom
                    ? pickerDateFromBiz(form.effectiveFrom)
                    : undefined
                }
                onChange={(d) =>
                  set("effectiveFrom", d ? bizDateFromPicker(d) : "")
                }
              />
            </Field>
            <Field
              label={t("admin.leave.policies.form.effectiveTo")}
              description={t("admin.leave.policies.form.effectiveTo.hint")}
              error={errors["effectiveTo"]}
            >
              <div className="space-y-2">
                <DatePicker
                  value={
                    form.effectiveTo
                      ? pickerDateFromBiz(form.effectiveTo)
                      : undefined
                  }
                  onChange={(d) =>
                    set("effectiveTo", d ? bizDateFromPicker(d) : "")
                  }
                />
                {/* The picker only emits dates — this toggle is the way
                    BACK to open-ended once a date is picked (checking it
                    clears; picking a date un-checks it automatically). */}
                <label className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={form.effectiveTo === ""}
                    onCheckedChange={(v) => {
                      if (v === true) set("effectiveTo", "");
                    }}
                  />
                  {t("admin.leave.policies.form.openEnded")}
                </label>
              </div>
            </Field>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("admin.leave.policies.form.accrualFrequency")}
              error={errors["accrualFrequency"]}
            >
              <Select
                value={form.accrualFrequency}
                onValueChange={(v) => {
                  set("accrualFrequency", v);
                  // "None" disables the rate field — clear a retained
                  // value so the disabled state can't carry a rate the
                  // save gate then rejects (rateWithNone).
                  if (v === "none") set("accrualRate", "");
                }}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LEAVE_ACCRUAL_FREQUENCIES.map((f) => (
                    <SelectItem key={f} value={f}>
                      {t(`admin.leave.policies.accrualFrequency.${f}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field
              label={t("admin.leave.policies.form.accrualRate")}
              htmlFor="accrual-rate"
              required={form.accrualFrequency !== "none"}
              description={t("admin.leave.policies.form.accrualRate.hint")}
              error={errors["accrualRate"]}
            >
              <Input
                id="accrual-rate"
                type="number"
                min={0.01}
                step={0.01}
                disabled={form.accrualFrequency === "none"}
                value={form.accrualRate}
                onChange={(e) => set("accrualRate", e.target.value)}
                aria-invalid={errors["accrualRate"] !== undefined}
              />
            </Field>
          </div>

          <Field
            label={t("admin.leave.policies.form.prorationRule")}
            error={errors["prorationRule"]}
          >
            <Select
              value={form.prorationRule}
              onValueChange={(v) => set("prorationRule", v)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LEAVE_PRORATION_RULES.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(`admin.leave.policies.prorationRule.${r}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={t("admin.leave.policies.form.carryoverCap")}
              htmlFor="carryover-cap"
              description={t("admin.leave.policies.form.carryoverCap.hint")}
              error={errors["carryoverCap"]}
            >
              <Input
                id="carryover-cap"
                type="number"
                min={0.01}
                step={0.01}
                value={form.carryoverCap}
                onChange={(e) => set("carryoverCap", e.target.value)}
                aria-invalid={errors["carryoverCap"] !== undefined}
              />
            </Field>
            <Field
              label={t("admin.leave.policies.form.carryoverExpiryMonths")}
              htmlFor="carryover-expiry"
              description={t(
                "admin.leave.policies.form.carryoverExpiryMonths.hint",
              )}
              error={errors["carryoverExpiryMonths"]}
            >
              <Input
                id="carryover-expiry"
                type="number"
                min={1}
                step={1}
                value={form.carryoverExpiryMonths}
                onChange={(e) => set("carryoverExpiryMonths", e.target.value)}
                aria-invalid={errors["carryoverExpiryMonths"] !== undefined}
              />
            </Field>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-border p-3.5">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">
              {t("admin.leave.policies.form.eligibility")}
            </legend>
            <p className="text-xs text-muted-foreground">
              {t("admin.leave.policies.form.eligibility.hint")}
            </p>

            {entitiesError ? (
              <Field
                label={t("admin.leave.policies.form.legalEntityIds")}
                error={errors["legalEntityIds"]}
              >
                <Textarea
                  rows={2}
                  placeholder={t(
                    "admin.leave.policies.form.legalEntityIds.manual",
                  )}
                  value={form.legalEntityIds.join(",")}
                  onChange={(e) =>
                    set(
                      "legalEntityIds",
                      e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter((s) => s !== ""),
                    )
                  }
                />
              </Field>
            ) : legalEntities === null ? (
              <Skeleton className="h-16 w-full" />
            ) : legalEntities.length === 0 ? null : (
              <Field
                label={t("admin.leave.policies.form.legalEntityIds")}
                error={errors["legalEntityIds"]}
              >
                <div className="grid gap-2 rounded-lg border border-border p-3">
                  {legalEntities.map((le) => (
                    <label
                      key={le.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={form.legalEntityIds.includes(le.id)}
                        onCheckedChange={(v) =>
                          set(
                            "legalEntityIds",
                            v === true
                              ? [...form.legalEntityIds, le.id]
                              : form.legalEntityIds.filter((x) => x !== le.id),
                          )
                        }
                      />
                      {le.name}
                      <span className="text-xs text-muted-foreground">
                        {le.code}
                      </span>
                    </label>
                  ))}
                </div>
              </Field>
            )}

            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t("admin.leave.policies.form.minTenureDays")}
                htmlFor="min-tenure"
                error={errors["minTenureDays"]}
              >
                <Input
                  id="min-tenure"
                  type="number"
                  min={0}
                  step={1}
                  value={form.minTenureDays}
                  onChange={(e) => set("minTenureDays", e.target.value)}
                  aria-invalid={errors["minTenureDays"] !== undefined}
                />
              </Field>
              <Field
                label={t("admin.leave.policies.form.employmentTypes")}
                htmlFor="employment-types"
                description={t(
                  "admin.leave.policies.form.employmentTypes.hint",
                )}
                error={errors["employmentTypes"]}
              >
                <Input
                  id="employment-types"
                  value={form.employmentTypes}
                  onChange={(e) => set("employmentTypes", e.target.value)}
                  placeholder={t(
                    "admin.leave.policies.form.employmentTypes.placeholder",
                  )}
                  aria-invalid={errors["employmentTypes"] !== undefined}
                />
              </Field>
            </div>
          </fieldset>

          {topError && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {topError.message}
              {topError.code && (
                <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                  {topError.code}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3.5">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The PATCH surface — `effectiveTo` ONLY (§3.1's physical grant:
 *  criteria/rate keys are not writable columns on ANY window class;
 *  reshaping them is a POST supersession). Live → early-close only;
 *  future → free reshape incl. clearing to open-ended; closed → the
 *  card never offers this sheet. */
function WindowEndSheet({
  open,
  policy,
  windowClassName,
  onClose,
  onSaved,
}: {
  open: boolean;
  policy: LeavePolicyDto | null;
  windowClassName: WindowClass;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [effectiveTo, setEffectiveTo] = useState("");
  const [openEnded, setOpenEnded] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [topError, setTopError] = useState<{
    message: string;
    code?: string;
  }>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open || policy === null) return;
    setErrors({});
    setTopError(undefined);
    setEffectiveTo(policy.effectiveTo ?? "");
    // Open-ended is a FUTURE-window posture only — the live window's
    // sheet exists to close it, so the date field always shows and the
    // save gate requires a valid end (a hidden checked toggle would
    // send null and the close would silently no-op).
    setOpenEnded(windowClassName === "future" && policy.effectiveTo === null);
  }, [open, policy, windowClassName]);

  const save = async () => {
    if (policy === null) return;
    const next: Record<string, string> = {};
    if (!openEnded && effectiveTo === "") {
      next.effectiveTo = t("common.required");
    }
    if (
      !openEnded &&
      effectiveTo !== "" &&
      effectiveTo <= policy.effectiveFrom
    ) {
      next.effectiveTo = t("admin.leave.policies.edit.error.afterFrom");
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setSaving(true);
    setTopError(undefined);
    try {
      await leaveApi.patchPolicy(policy.id, {
        effectiveTo: openEnded ? null : effectiveTo,
      });
      onSaved();
    } catch (e) {
      const fields = fieldErrors(e, POLICY_PATHS);
      if (Object.keys(fields).length > 0) {
        setErrors((prev) => ({ ...prev, ...fields }));
      } else {
        setTopError(friendlyErrorWithCode(e));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>
            {windowClassName === "live"
              ? t("admin.leave.policies.edit.title.live")
              : t("admin.leave.policies.edit.title.future")}
          </SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>
          {t("admin.leave.policies.edit.description")}
        </SheetDescription>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <p className="text-xs text-muted-foreground">
            {windowClassName === "live"
              ? t("admin.leave.policies.edit.liveHint")
              : t("admin.leave.policies.edit.futureHint")}
          </p>
          {windowClassName === "future" && (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={openEnded}
                onCheckedChange={(v) => setOpenEnded(v === true)}
              />
              {t("admin.leave.policies.edit.openEnded")}
            </label>
          )}
          {!openEnded && (
            <Field
              label={t("admin.leave.policies.form.effectiveTo")}
              required
              error={errors["effectiveTo"]}
            >
              <DatePicker
                value={effectiveTo ? pickerDateFromBiz(effectiveTo) : undefined}
                onChange={(d) => setEffectiveTo(d ? bizDateFromPicker(d) : "")}
              />
            </Field>
          )}
          {topError && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {topError.message}
              {topError.code && (
                <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
                  {topError.code}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-border px-5 py-3.5">
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            onClick={() => void save()}
            disabled={saving}
          >
            {saving ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** One window in the chain — header carries the window edge + the
 *  class pill; the body renders §3.3's criteria read-only (they are
 *  immutable columns — no affordance even pretends otherwise). */
function PolicyCard({
  policy,
  cls,
  onEditEnd,
}: {
  policy: LeavePolicyDto;
  cls: WindowClass;
  onEditEnd: () => void;
}) {
  const tones: Record<WindowClass, "success" | "info" | "neutral"> = {
    live: "success",
    future: "info",
    closed: "neutral",
  };
  const facts: { label: string; value: string }[] = [
    {
      label: t("admin.leave.policies.fact.accrual"),
      value:
        policy.accrualFrequency === "none" || policy.accrualRate === null
          ? t(
              `admin.leave.policies.accrualFrequency.${policy.accrualFrequency}`,
            )
          : `${policy.accrualRate} · ${t(`admin.leave.policies.accrualFrequency.${policy.accrualFrequency}`)}`,
    },
    {
      label: t("admin.leave.policies.fact.proration"),
      value: t(`admin.leave.policies.prorationRule.${policy.prorationRule}`),
    },
    {
      label: t("admin.leave.policies.fact.carryover"),
      value:
        policy.carryoverCap === null
          ? t("admin.leave.policies.fact.carryover.none")
          : t("admin.leave.policies.fact.carryover.cap", {
              cap: policy.carryoverCap,
              expiry:
                policy.carryoverExpiryMonths === null
                  ? t("admin.leave.policies.fact.carryover.noExpiry")
                  : t("admin.leave.policies.fact.carryover.expiry", {
                      months: policy.carryoverExpiryMonths,
                    }),
            }),
    },
    {
      label: t("admin.leave.policies.fact.eligibility"),
      value:
        policy.eligibility === null ||
        Object.keys(policy.eligibility).length === 0
          ? t("admin.leave.policies.fact.eligibility.everyone")
          : [
              policy.eligibility.minTenureDays !== undefined
                ? t("admin.leave.policies.fact.eligibility.tenure", {
                    days: policy.eligibility.minTenureDays,
                  })
                : "",
              policy.eligibility.employmentTypes !== undefined &&
              policy.eligibility.employmentTypes.length > 0
                ? t("admin.leave.policies.fact.eligibility.types", {
                    types: policy.eligibility.employmentTypes.join(", "),
                  })
                : "",
              policy.eligibility.legalEntityIds !== undefined &&
              policy.eligibility.legalEntityIds.length > 0
                ? t("admin.leave.policies.fact.eligibility.entities", {
                    count: policy.eligibility.legalEntityIds.length,
                  })
                : "",
            ]
              .filter((s) => s !== "")
              .join(" · "),
    },
  ];

  return (
    <Card className={cn(cls === "closed" && "opacity-80")}>
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <b className="text-sm font-semibold">{policy.name}</b>
          <StatusPill
            status={t(`admin.leave.policies.window.${cls}`)}
            tone={tones[cls]}
          />
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatBizDate(policy.effectiveFrom)} →{" "}
          {policy.effectiveTo === null
            ? t("admin.leave.policies.window.openEnded")
            : formatBizDate(policy.effectiveTo)}
        </span>
      </header>
      <div className="grid gap-4 px-4 py-3.5 sm:grid-cols-2 lg:grid-cols-4">
        {facts.map((f) => (
          <div key={f.label}>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
              {f.label}
            </dt>
            <dd className="mt-0.5 text-[13px]">{f.value}</dd>
          </div>
        ))}
      </div>
      {cls !== "closed" && (
        <footer className="flex justify-end border-t border-border px-4 py-2.5">
          <Button variant="secondary" size="sm" onClick={onEditEnd}>
            {cls === "live"
              ? t("admin.leave.policies.action.editEnd")
              : t("admin.leave.policies.action.reshape")}
          </Button>
        </footer>
      )}
    </Card>
  );
}

/** The policies tab — the type picker heads it (the list read is
 *  leaveTypeId-anchored), then the §3.1 chain newest-first: the LIVE
 *  window marked, future windows reshapable, closed windows frozen. */
export function AdminPoliciesTab({
  selectedTypeId,
  onSelectType,
}: {
  selectedTypeId: string | null;
  onSelectType: (id: string | null) => void;
}) {
  const [types, setTypes] = useState<LeaveTypeDto[] | null>(null);
  const [typesError, setTypesError] = useState<unknown>(null);
  const [policies, setPolicies] = useState<LeavePolicyDto[] | null>(null);
  const [policiesError, setPoliciesError] = useState<unknown>(null);
  const [entities, setEntities] = useState<LegalEntityDto[] | null>(null);
  const [entitiesError, setEntitiesError] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [editEnd, setEditEnd] = useState<{
    policy: LeavePolicyDto;
    cls: WindowClass;
  } | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    leaveApi
      .listTypes({ limit: 500 })
      .then((p) => {
        setTypes(p.items);
        if (selectedTypeId === null && p.items.length > 0) {
          onSelectType(p.items[0]!.id);
        }
      })
      .catch(setTypesError);
    // One-shot on mount — the selected type stays lifted to the page.
  }, []);

  useEffect(() => {
    orgApi
      .listLegalEntities()
      .then((p) => setEntities(p.items.filter((e) => e.active)))
      .catch(() => setEntitiesError(true));
  }, []);

  const load = useCallback(() => {
    if (selectedTypeId === null) {
      setPolicies([]);
      return;
    }
    setPoliciesError(null);
    leaveApi
      .listPolicies({ leaveTypeId: selectedTypeId, limit: 500 })
      .then((p) =>
        setPolicies(
          [...p.items].sort((a, b) =>
            a.effectiveFrom < b.effectiveFrom ? -1 : 1,
          ),
        ),
      )
      .catch(setPoliciesError);
  }, [selectedTypeId]);

  useEffect(load, [load, reload]);

  const today = todayBiz();
  const selectedType = types?.find((x) => x.id === selectedTypeId) ?? null;
  const chain = useMemo(() => {
    const rows = policies ?? [];
    return [...rows].sort((a, b) =>
      a.effectiveFrom > b.effectiveFrom ? -1 : 1,
    );
  }, [policies]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label={t("admin.leave.policies.pickType")} className="w-72">
          <Select
            value={selectedTypeId ?? ""}
            onValueChange={(v) => onSelectType(v)}
          >
            <SelectTrigger>
              <SelectValue
                placeholder={t("admin.leave.policies.pickType.placeholder")}
              />
            </SelectTrigger>
            <SelectContent>
              {(types ?? []).map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name} · {type.code}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {selectedType !== null && (
          <div className="flex items-center gap-3 pb-1">
            <LeaveTypeChip
              color={selectedType.color}
              label={selectedType.name}
              className="text-xs text-muted-foreground"
            />
            <Button
              variant="primary"
              size="sm"
              onClick={() => setCreateOpen(true)}
            >
              <CalendarPlus size={14} aria-hidden="true" />
              {t("admin.leave.policies.new")}
            </Button>
          </div>
        )}
      </div>

      {typesError !== null ? (
        <Card>
          <EmptyState
            icon={GitBranch}
            title={friendlyErrorWithCode(typesError).message}
            description={friendlyErrorWithCode(typesError).code}
          />
        </Card>
      ) : types === null ? (
        <Skeleton className="h-32 w-full" />
      ) : policiesError !== null ? (
        <Card>
          <EmptyState
            icon={GitBranch}
            title={friendlyErrorWithCode(policiesError).message}
            description={friendlyErrorWithCode(policiesError).code}
            action={
              <Button variant="secondary" size="sm" onClick={load}>
                {t("common.retry")}
              </Button>
            }
          />
        </Card>
      ) : policies === null ? (
        <div className="space-y-4">
          <Skeleton className="h-36 w-full" />
          <Skeleton className="h-36 w-full" />
        </div>
      ) : chain.length === 0 ? (
        <Card>
          <EmptyState
            icon={ShieldOff}
            title={t("admin.leave.policies.empty.title")}
            description={t("admin.leave.policies.empty.description")}
          />
        </Card>
      ) : (
        <div className="space-y-4">
          {chain.map((policy) => {
            const cls = windowClass(policy, today);
            return (
              <PolicyCard
                key={policy.id}
                policy={policy}
                cls={cls}
                onEditEnd={() => setEditEnd({ policy, cls })}
              />
            );
          })}
        </div>
      )}

      {selectedTypeId !== null && (
        <PolicySheet
          open={createOpen}
          leaveTypeId={selectedTypeId}
          legalEntities={entities}
          entitiesError={entitiesError}
          onClose={() => setCreateOpen(false)}
          onSaved={() => {
            setCreateOpen(false);
            setReload((n) => n + 1);
          }}
        />
      )}
      <WindowEndSheet
        open={editEnd !== null}
        policy={editEnd?.policy ?? null}
        windowClassName={editEnd?.cls ?? "future"}
        onClose={() => setEditEnd(null)}
        onSaved={() => {
          setEditEnd(null);
          setReload((n) => n + 1);
        }}
      />
    </div>
  );
}
