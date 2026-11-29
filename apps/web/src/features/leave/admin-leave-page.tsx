import { colourMap, type ColorScheme } from "@myofficehrm/theme";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  PageIntro,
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
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableSkeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from "@myofficehrm/ui";
import { Archive, ArchiveRestore, Pencil, Plus, Settings2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { t } from "../../i18n";
import { fieldErrors, friendlyErrorWithCode } from "../../lib/api-error";
import { leaveApi } from "../../services/leave";
import type { LeaveTypeDto } from "../../types/leave";
import { LeaveTypeChip } from "./components";
import { AdminPoliciesTab } from "./admin-leave-policies";

/**
 * The colour picker palette — `packages/theme`'s colourmap is the
 * canon registry (17 §7); each scheme's light `50` step is a vetted
 * accent value, so the picker is a TOKEN palette, never free hex.
 * The type's stored `#RRGGBB` is data — the swatch renders it inline
 * (the same data-colour rule the chip already uses).
 */
const COLOR_CHOICES: { name: string; hex: string }[] = Object.keys(colourMap)
  .map((scheme) => ({
    name: scheme,
    hex: colourMap[scheme as ColorScheme].lt[50],
  }))
  .filter((c) => /^#[0-9a-fA-F]{6}$/.test(c.hex));

interface TypeFormState {
  code: string;
  name: string;
  unit: "day" | "hour";
  color: string | null;
  paid: boolean;
  requiresAttachment: boolean;
  allowHalfDay: boolean;
  allowNegativeBalance: boolean;
  active: boolean;
}

const EMPTY_TYPE: TypeFormState = {
  code: "",
  name: "",
  unit: "day",
  color: null,
  paid: true,
  requiresAttachment: false,
  allowHalfDay: false,
  allowNegativeBalance: false,
  active: true,
};

/** The create/edit Sheet — `code` is immutable after create (§10's
 *  reserved-forever posture; the form doesn't even render it as
 *  editable). `unit` stays editable — the service's frozen-axes check
 *  rejects a referenced-unit flip with its own code. */
function TypeSheet({
  open,
  existing,
  onClose,
  onSaved,
}: {
  open: boolean;
  existing: LeaveTypeDto | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form, setForm] = useState<TypeFormState>(EMPTY_TYPE);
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
    setForm(
      existing === null
        ? EMPTY_TYPE
        : {
            code: existing.code,
            name: existing.name,
            unit: existing.unit === "hour" ? "hour" : "day",
            color: existing.color,
            paid: existing.paid,
            requiresAttachment: existing.requiresAttachment,
            allowHalfDay: existing.allowHalfDay,
            allowNegativeBalance: existing.allowNegativeBalance,
            active: existing.active,
          },
    );
  }, [open, existing]);

  const set = <K extends keyof TypeFormState>(
    key: K,
    value: TypeFormState[K],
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
    if (form.code.trim() === "") next.code = t("common.required");
    if (form.name.trim() === "") next.name = t("common.required");
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setSaving(true);
    setTopError(undefined);
    try {
      if (existing === null) {
        await leaveApi.createType({
          code: form.code.trim(),
          name: form.name.trim(),
          unit: form.unit,
          color: form.color,
          paid: form.paid,
          requiresAttachment: form.requiresAttachment,
          allowHalfDay: form.allowHalfDay,
          allowNegativeBalance: form.allowNegativeBalance,
          active: form.active,
        });
      } else {
        await leaveApi.updateType(existing.id, {
          name: form.name.trim(),
          unit: form.unit,
          color: form.color,
          paid: form.paid,
          requiresAttachment: form.requiresAttachment,
          allowHalfDay: form.allowHalfDay,
          allowNegativeBalance: form.allowNegativeBalance,
          active: form.active,
        });
      }
      onSaved();
    } catch (e) {
      const fields = fieldErrors(e);
      if (Object.keys(fields).length > 0) {
        setErrors((prev) => ({ ...prev, ...fields }));
      } else {
        setTopError(friendlyErrorWithCode(e));
      }
    } finally {
      setSaving(false);
    }
  };

  const switches: { key: keyof TypeFormState; label: string }[] = [
    { key: "paid", label: t("admin.leave.types.form.paid") },
    {
      key: "requiresAttachment",
      label: t("admin.leave.types.form.requiresAttachment"),
    },
    { key: "allowHalfDay", label: t("admin.leave.types.form.allowHalfDay") },
    {
      key: "allowNegativeBalance",
      label: t("admin.leave.types.form.allowNegativeBalance"),
    },
    { key: "active", label: t("admin.leave.types.form.active") },
  ];

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>
            {existing === null
              ? t("admin.leave.types.form.title.new")
              : t("admin.leave.types.form.title.edit", { name: existing.name })}
          </SheetTitle>
          <SheetCloseButton />
        </SheetHeader>
        <SheetDescription>
          {t("admin.leave.types.form.description")}
        </SheetDescription>
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
          {existing === null && (
            <Field
              label={t("admin.leave.types.form.code")}
              htmlFor="type-code"
              required
              description={t("admin.leave.types.form.code.hint")}
              error={errors["code"]}
            >
              <Input
                id="type-code"
                maxLength={64}
                value={form.code}
                onChange={(e) => set("code", e.target.value)}
                aria-invalid={errors["code"] !== undefined}
              />
            </Field>
          )}

          <Field
            label={t("admin.leave.types.form.name")}
            htmlFor="type-name"
            required
            error={errors["name"]}
          >
            <Input
              id="type-name"
              maxLength={200}
              value={form.name}
              onChange={(e) => set("name", e.target.value)}
              aria-invalid={errors["name"] !== undefined}
            />
          </Field>

          <Field
            label={t("admin.leave.types.form.unit")}
            error={errors["unit"]}
            description={
              existing === null
                ? t("admin.leave.types.form.unit.hint")
                : t("admin.leave.types.form.unit.frozenHint")
            }
          >
            <Select
              value={form.unit}
              onValueChange={(v) => set("unit", v as "day" | "hour")}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">
                  {t("admin.leave.types.form.unit.day")}
                </SelectItem>
                <SelectItem value="hour">
                  {t("admin.leave.types.form.unit.hour")}
                </SelectItem>
              </SelectContent>
            </Select>
          </Field>

          <Field
            label={t("admin.leave.types.form.color")}
            description={t("admin.leave.types.form.color.hint")}
            error={errors["color"]}
          >
            <div
              role="radiogroup"
              aria-label={t("admin.leave.types.form.color")}
              className="flex flex-wrap items-center gap-1.5"
            >
              <button
                type="button"
                role="radio"
                aria-checked={form.color === null}
                onClick={() => set("color", null)}
                title={t("admin.leave.types.form.color.none")}
                className={cn(
                  "grid size-7 place-items-center rounded-md border text-[10px] font-bold",
                  form.color === null
                    ? "border-accent bg-accent-10 text-accent"
                    : "border-border text-muted-foreground hover:bg-muted",
                )}
              >
                Ø
              </button>
              {COLOR_CHOICES.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  role="radio"
                  aria-checked={form.color === c.hex}
                  onClick={() => set("color", c.hex)}
                  title={t(`admin.leave.types.form.color.${c.name}`)}
                  className={cn(
                    "size-7 rounded-md border transition-transform",
                    form.color === c.hex
                      ? "border-foreground ring-2 ring-ring"
                      : "border-border hover:scale-105",
                  )}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </Field>

          <div className="space-y-3.5 rounded-lg border border-border p-3.5">
            {switches.map((s) => (
              <label
                key={s.key}
                className="flex items-center justify-between gap-3 text-sm"
              >
                {s.label}
                <Switch
                  checked={form[s.key] === true}
                  onCheckedChange={(v) => set(s.key, v === true)}
                />
              </label>
            ))}
          </div>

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

/** A compact flag summary — the boolean axes render as muted chips
 *  (only the enabled ones — a bare "-" reads cleaner than five "No"s). */
function TypeFlags({ type }: { type: LeaveTypeDto }) {
  const flags: string[] = [
    type.paid ? t("admin.leave.types.flag.paid") : "",
    type.requiresAttachment ? t("admin.leave.types.flag.attachment") : "",
    type.allowHalfDay ? t("admin.leave.types.flag.halfDay") : "",
    type.allowNegativeBalance ? t("admin.leave.types.flag.negative") : "",
  ].filter((f) => f !== "");
  return (
    <span className="flex flex-wrap gap-1">
      {flags.length === 0 ? (
        <span className="text-muted-foreground">
          {t("common.notApplicable")}
        </span>
      ) : (
        flags.map((f) => (
          <span
            key={f}
            className="rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground"
          >
            {f}
          </span>
        ))
      )}
    </span>
  );
}

function TypesTab({
  onManagePolicies,
}: {
  onManagePolicies: (typeId: string) => void;
}) {
  const [view, setView] = useState<"list" | "archived">("list");
  const [page, setPage] = useState<{
    items: LeaveTypeDto[];
    nextCursor: string | null;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sheet, setSheet] = useState<{
    open: boolean;
    type: LeaveTypeDto | null;
  }>({
    open: false,
    type: null,
  });
  const [confirm, setConfirm] = useState<{
    kind: "archive" | "restore";
    type: LeaveTypeDto;
  } | null>(null);
  const [actionError, setActionError] = useState<{
    message: string;
    code?: string;
  }>();
  const [reload, setReload] = useState(0);

  const load = useCallback(
    (cursor?: string) => {
      setError(null);
      if (cursor !== undefined) setLoadingMore(true);
      leaveApi
        .listTypes({
          view,
          limit: 50,
          ...(cursor === undefined ? {} : { cursor }),
        })
        .then((p) =>
          setPage((prev) =>
            cursor === undefined || prev === null
              ? p
              : {
                  items: [...prev.items, ...p.items],
                  nextCursor: p.nextCursor,
                },
          ),
        )
        .catch(setError)
        .finally(() => setLoadingMore(false));
    },
    [view],
  );

  useEffect(() => {
    setPage(null);
    load();
  }, [load, reload]);

  const act = async () => {
    if (confirm === null) return;
    setActionError(undefined);
    try {
      if (confirm.kind === "archive") {
        await leaveApi.archiveType(confirm.type.id);
      } else {
        await leaveApi.restoreType(confirm.type.id);
      }
      setConfirm(null);
      setReload((n) => n + 1);
    } catch (e) {
      setActionError(friendlyErrorWithCode(e));
      setConfirm(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label={t("admin.leave.types.view.label")}
          className="flex gap-1.5"
        >
          {(["list", "archived"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                "rounded-full px-3 py-1 text-[11px] font-semibold transition-colors",
                view === v
                  ? "bg-accent text-accent-foreground"
                  : "bg-muted text-muted-foreground hover:bg-muted-hover hover:text-foreground",
              )}
            >
              {t(`admin.leave.types.view.${v}`)}
            </button>
          ))}
        </div>
        {view === "list" && (
          <Button
            variant="primary"
            size="sm"
            onClick={() => setSheet({ open: true, type: null })}
          >
            <Plus size={15} aria-hidden="true" />
            {t("admin.leave.types.new")}
          </Button>
        )}
      </div>

      {actionError && (
        <p role="alert" className="text-xs font-medium text-destructive">
          {actionError.message}
          {actionError.code && (
            <span className="ml-1.5 font-mono text-[10px] text-muted-foreground">
              {actionError.code}
            </span>
          )}
        </p>
      )}

      <div className="overflow-hidden rounded-xl border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("admin.leave.types.col.name")}</TableHead>
              <TableHead>{t("admin.leave.types.col.code")}</TableHead>
              <TableHead>{t("admin.leave.types.col.unit")}</TableHead>
              <TableHead>{t("admin.leave.types.col.flags")}</TableHead>
              <TableHead>{t("admin.leave.types.col.status")}</TableHead>
              <TableHead className="w-32">
                <span className="sr-only">
                  {t("admin.leave.types.col.actions")}
                </span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {page === null && error === null ? (
              <TableSkeleton
                rows={5}
                cells={[
                  "h-4 w-32",
                  "h-4 w-16",
                  "h-4 w-12",
                  "h-4 w-40",
                  "h-4 w-16",
                  "h-4 w-20",
                ]}
              />
            ) : error !== null ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6}>
                  <EmptyState
                    icon={Settings2}
                    title={friendlyErrorWithCode(error).message}
                    description={friendlyErrorWithCode(error).code}
                    action={
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => load()}
                      >
                        {t("common.retry")}
                      </Button>
                    }
                  />
                </TableCell>
              </TableRow>
            ) : page!.items.length === 0 ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={6}>
                  <EmptyState
                    icon={Settings2}
                    title={
                      view === "list"
                        ? t("admin.leave.types.empty.title")
                        : t("admin.leave.types.emptyArchived.title")
                    }
                    description={
                      view === "list"
                        ? t("admin.leave.types.empty.description")
                        : t("admin.leave.types.emptyArchived.description")
                    }
                  />
                </TableCell>
              </TableRow>
            ) : (
              page!.items.map((type) => (
                <TableRow key={type.id}>
                  <TableCell>
                    <LeaveTypeChip
                      color={type.color}
                      label={type.name}
                      className="font-medium"
                    />
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground">
                    {type.code}
                  </TableCell>
                  <TableCell>
                    {t(
                      `admin.leave.types.unit.${type.unit === "hour" ? "hour" : "day"}`,
                    )}
                  </TableCell>
                  <TableCell>
                    <TypeFlags type={type} />
                  </TableCell>
                  <TableCell>
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide",
                        type.active
                          ? "bg-success/10 text-success"
                          : "bg-muted text-muted-foreground",
                      )}
                    >
                      {type.active
                        ? t("admin.leave.types.status.active")
                        : t("admin.leave.types.status.inactive")}
                    </span>
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      {view === "list" ? (
                        <>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => setSheet({ open: true, type })}
                          >
                            <Pencil size={13} aria-hidden="true" />
                            {t("common.edit")}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => onManagePolicies(type.id)}
                          >
                            {t("admin.leave.types.action.policies")}
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() =>
                              setConfirm({ kind: "archive", type })
                            }
                          >
                            <Archive size={13} aria-hidden="true" />
                            {t("admin.leave.types.action.archive")}
                          </Button>
                        </>
                      ) : (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => setConfirm({ kind: "restore", type })}
                        >
                          <ArchiveRestore size={13} aria-hidden="true" />
                          {t("admin.leave.types.action.restore")}
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {page?.nextCursor != null && (
          <div className="flex justify-center border-t border-border px-4 py-3">
            <Button
              variant="secondary"
              size="sm"
              disabled={loadingMore}
              onClick={() => load(page.nextCursor ?? undefined)}
            >
              {loadingMore ? t("common.loading") : t("common.loadMore")}
            </Button>
          </div>
        )}
      </div>

      <TypeSheet
        open={sheet.open}
        existing={sheet.type}
        onClose={() => setSheet({ open: false, type: null })}
        onSaved={() => {
          setSheet({ open: false, type: null });
          setReload((n) => n + 1);
        }}
      />

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={
          confirm?.kind === "restore"
            ? t("admin.leave.types.confirm.restoreTitle")
            : t("admin.leave.types.confirm.archiveTitle")
        }
        description={
          confirm?.kind === "restore"
            ? t("admin.leave.types.confirm.restoreBody", {
                name: confirm.type.name,
              })
            : t("admin.leave.types.confirm.archiveBody", {
                name: confirm?.type.name ?? "",
              })
        }
        confirmLabel={
          confirm?.kind === "restore"
            ? t("admin.leave.types.action.restore")
            : t("admin.leave.types.action.archive")
        }
        destructive={confirm?.kind !== "restore"}
        onConfirm={() => void act()}
      />
    </div>
  );
}

/**
 * `/admin/leave` — the §10.1 configuration surface (P3-T9): the type
 * catalog (list/archived views, create/edit Sheet, archive↔restore
 * confirms) and the §3.1 policy window chain (own component). Reads
 * carry `leave:read`; mutations `leave:write`/the lifecycle keys —
 * the server enforces, the console mirrors.
 */
export function AdminLeavePage() {
  const [tab, setTab] = useState<"types" | "policies">("types");
  const [policyTypeId, setPolicyTypeId] = useState<string | null>(null);

  return (
    <div className="space-y-6">
      <PageIntro
        eyebrow={t("admin.leave.eyebrow")}
        title={t("admin.leave.title")}
        description={t("admin.leave.description")}
      />

      <Tabs
        value={tab}
        onValueChange={(v) => setTab(v as "types" | "policies")}
      >
        <TabsList>
          <TabsTrigger value="types">{t("admin.leave.tab.types")}</TabsTrigger>
          <TabsTrigger value="policies">
            {t("admin.leave.tab.policies")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="types" className="mt-4">
          <TypesTab
            onManagePolicies={(typeId) => {
              setPolicyTypeId(typeId);
              setTab("policies");
            }}
          />
        </TabsContent>
        <TabsContent value="policies" className="mt-4">
          <AdminPoliciesTab
            selectedTypeId={policyTypeId}
            onSelectType={setPolicyTypeId}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
