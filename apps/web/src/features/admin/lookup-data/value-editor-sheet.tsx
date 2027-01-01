import type { LookupDataValue } from "@myofficehrm/contracts";
import {
  Alert,
  Button,
  Field,
  Input,
  Sheet,
  SheetCloseButton,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  Switch,
  toast,
} from "@myofficehrm/ui";
import { useRef, useState } from "react";

import { useRecordEditor } from "../../../hooks/use-record-editor";
import { useUnsavedChangesGuard } from "../../../hooks/use-unsaved-changes-guard";
import { useShell } from "../../../hooks/use-shell";
import { t } from "../../../i18n";
import { fieldErrors, friendlyError } from "../../../lib/api-error";
import { ApiError } from "../../../services/api";
import { lookupDataApi } from "../../../services/lookup-data";
import {
  duplicateValueHolder,
  stateLabel,
  useDirtySheetClose,
  type DuplicateValueHolder,
} from "./lookup-data-shared";

interface ValueFormValues {
  label: string;
  position: string;
}

function parsePosition(position: string): number | undefined {
  if (!/^\d+$/.test(position.trim())) return undefined;
  const parsed = Number.parseInt(position.trim(), 10);
  return parsed >= 1 ? parsed : undefined;
}

/** Create treats an empty position as the server-side append default — the
 *  same wire omission as the untouched suggestion. A typed value is the
 *  insertion rank and must stay inside the whole-list dense bound. */
function parseCreatePosition(
  position: string,
  maximum: number,
): { rank?: number | undefined; error?: string | undefined } {
  if (position.trim() === "") return {};
  const rank = parsePosition(position);
  if (rank === undefined) {
    return { error: t("lookupData.positionInvalid") };
  }
  if (rank > maximum) {
    return {
      error: t("lookupData.positionRange", { min: 1, max: maximum }),
    };
  }
  return { rank };
}

function parseEditPosition(
  position: string,
  maximum: number,
): { rank?: number | undefined; error?: string | undefined } {
  const rank = parsePosition(position);
  if (rank === undefined) {
    return { error: t("lookupData.positionInvalid") };
  }
  if (rank > maximum) {
    return {
      error: t("lookupData.positionRange", { min: 1, max: maximum }),
    };
  }
  return { rank };
}

/** The duplicate-label recovery lane. Activating/restoring the holder is an
 *  explicit substitute for creating a duplicate — never an implicit side
 *  effect of the rejected write. */
function DuplicateValueNotice({
  error,
  onHandled,
}: {
  error: unknown;
  onHandled: () => void;
}) {
  const permissions = useShell().nav.permissions;
  const [busy, setBusy] = useState(false);
  const [recovered, setRecovered] = useState<{
    conflictKey: string;
    holder: DuplicateValueHolder;
  } | null>(null);
  const recoveryInFlight = useRef(false);
  const recoveredConflictKey = useRef<string | null>(null);
  const conflictHolder: DuplicateValueHolder | undefined =
    duplicateValueHolder(error);
  const conflictKey =
    conflictHolder === undefined
      ? undefined
      : `${conflictHolder.id}:${conflictHolder.rowversion}`;
  /* Recovery does not resolve the duplicate label — the admin still has to
   * choose another one — so keep the notice, but project the holder returned
   * by the successful transition. Its active state naturally removes the
   * lifecycle affordance instead of leaving a stale rowversion clickable. */
  const holder =
    conflictHolder !== undefined &&
    recovered !== null &&
    recovered.conflictKey === conflictKey
      ? recovered.holder
      : conflictHolder;
  if (
    !(error instanceof ApiError) ||
    !error.is("LOOKUP_DATA_VALUE_LABEL_IN_USE")
  ) {
    return null;
  }
  const action =
    holder?.state === "inactive"
      ? ("activate" as const)
      : holder?.state === "archived"
        ? ("restore" as const)
        : undefined;
  const allowed =
    action === "activate"
      ? permissions.has("lookup-data:write")
      : action === "restore"
        ? permissions.has("lookup-data:restore")
        : false;

  const recover = async () => {
    if (
      holder === undefined ||
      action === undefined ||
      conflictKey === undefined ||
      recoveryInFlight.current ||
      recoveredConflictKey.current === conflictKey
    ) {
      return;
    }
    recoveryInFlight.current = true;
    setBusy(true);
    try {
      const updated = await lookupDataApi.transitionValue(
        holder.id,
        action,
        holder.rowversion,
      );
      recoveredConflictKey.current = conflictKey;
      setRecovered({
        conflictKey,
        holder: {
          id: updated.id,
          state: updated.state,
          label: updated.label,
          rowversion: updated.rowversion,
        },
      });
      toast.success(t(`lookupData.value.${action}d`));
      onHandled();
    } catch (failure) {
      toast.error(t("lookupData.recoveryFailed"), {
        description: friendlyError(failure),
      });
    } finally {
      recoveryInFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <Alert tone="warning" title={t("lookupData.duplicateTitle")}>
      {holder === undefined ? (
        <span>{t("lookupData.duplicateDescription")}</span>
      ) : (
        <div className="space-y-2">
          <span>
            {t("lookupData.duplicateHolder", {
              label: holder.label,
              state: stateLabel(holder.state),
            })}
          </span>
          {allowed && action !== undefined && (
            <div>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void recover()}
              >
                {action === "activate"
                  ? t("lookupData.activateExisting")
                  : t("lookupData.restoreExisting")}
              </Button>
            </div>
          )}
        </div>
      )}
    </Alert>
  );
}

function CreateValueSheet({
  listId,
  activeCount,
  onClose,
  onSaved,
  onRecovered,
}: {
  listId: string;
  activeCount: number;
  onClose: () => void;
  onSaved: () => void;
  /** Holder lifecycle recovery is not completion of this create/edit: the
   *  parent refreshes its table but must keep this draft sheet mounted. */
  onRecovered: () => void;
}) {
  const suggestedPosition = activeCount + 1;
  const [form, setForm] = useState<ValueFormValues>({
    label: "",
    position: String(suggestedPosition),
  });
  const [active, setActive] = useState(true);
  const [positionTouched, setPositionTouched] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  /* One key for this mounted create attempt: an ambiguous network retry
   *  replays the same receipt instead of minting a duplicate value. */
  const idempotencyKey = useRef(crypto.randomUUID());
  const dirty =
    form.label !== "" ||
    form.position !== String(suggestedPosition) ||
    active !== true;
  useUnsavedChangesGuard(dirty);
  const closeGuard = useDirtySheetClose(dirty, onClose, saving);

  const save = async () => {
    const local: Record<string, string> = {};
    const parsed = parseCreatePosition(form.position, suggestedPosition);
    if (form.label.trim() === "") local["label"] = t("common.required");
    if (active && parsed.error !== undefined) local["position"] = parsed.error;
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    setSaving(true);
    setError(null);
    try {
      await lookupDataApi.createValue(
        listId,
        {
          label: form.label.trim(),
          /* The prefilled whole-list suggestion is only a suggestion: an
           *  untouched or blank field omits the wire property and lets the
           *  API append at count(active)+1. A typed rank is explicit. */
          ...(active && positionTouched && parsed.rank !== undefined
            ? { position: parsed.rank }
            : {}),
          active,
        },
        idempotencyKey.current,
      );
      toast.success(t("lookupData.valueCreated"));
      onSaved();
    } catch (failure) {
      setError(failure);
      const fields = fieldErrors(failure);
      if (Object.keys(fields).length > 0) {
        setErrors((current) => ({ ...current, ...fields }));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Sheet open onOpenChange={(open) => !open && closeGuard.requestClose()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t("lookupData.createValue.title")}</SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <SheetDescription>
            {t("lookupData.createValue.description")}
          </SheetDescription>
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
            <DuplicateValueNotice error={error} onHandled={onRecovered} />
            {error !== null && duplicateValueHolder(error) === undefined && (
              <Alert tone="danger" title={t("lookupData.saveFailed")}>
                {friendlyError(error)}
              </Alert>
            )}
            <Field
              label={t("lookupData.form.label")}
              htmlFor="lookup-value-label"
              required
              error={errors["label"]}
            >
              <Input
                id="lookup-value-label"
                maxLength={100}
                value={form.label}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    label: event.target.value,
                  }))
                }
                aria-invalid={errors["label"] !== undefined}
              />
            </Field>
            <Field
              label={t("lookupData.form.position")}
              htmlFor="lookup-value-position"
              description={
                active
                  ? t("lookupData.form.positionCreateHint", {
                      max: suggestedPosition,
                    })
                  : t("lookupData.form.positionInactiveHint")
              }
              error={errors["position"]}
            >
              <Input
                id="lookup-value-position"
                type="number"
                inputMode="numeric"
                min={1}
                max={suggestedPosition}
                disabled={!active}
                value={form.position}
                onChange={(event) => {
                  setPositionTouched(true);
                  setForm((current) => ({
                    ...current,
                    position: event.target.value,
                  }));
                }}
                aria-invalid={errors["position"] !== undefined}
              />
            </Field>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2.5">
              <div className="text-sm font-medium">
                {t("lookupData.form.active")}
              </div>
              <Switch
                checked={active}
                onCheckedChange={setActive}
                aria-label={t("lookupData.form.active")}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-border px-5 py-4">
            <Button
              variant="secondary"
              onClick={closeGuard.requestClose}
              disabled={saving}
            >
              {t("common.cancel")}
            </Button>
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? t("common.saving") : t("lookupData.createValue.submit")}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      {closeGuard.dialog}
    </>
  );
}

function EditValueSheet({
  valueId,
  activeCount,
  onClose,
  onSaved,
  onRecovered,
}: {
  valueId: string;
  activeCount: number;
  onClose: () => void;
  onSaved: () => void;
  onRecovered: () => void;
}) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const editor = useRecordEditor<LookupDataValue, ValueFormValues>({
    load: () => lookupDataApi.value(valueId),
    toValues: (record) => ({
      label: record.label,
      position: record.position === null ? "" : String(record.position),
    }),
    save: ({ changed, expectedRowversion }) => {
      const body: Parameters<typeof lookupDataApi.patchValue>[1] = {
        expectedRowversion,
      };
      if (changed.label !== undefined) body.label = changed.label.trim();
      if (changed.position !== undefined) {
        const parsed = parsePosition(changed.position);
        if (parsed !== undefined) body.position = parsed;
      }
      return lookupDataApi.patchValue(valueId, body);
    },
    onSaved,
    fieldLabel: (field) => t(`lookupData.fields.${field}`),
  });
  useUnsavedChangesGuard(editor.dirty);
  const closeGuard = useDirtySheetClose(
    editor.dirty,
    onClose,
    editor.status === "saving",
  );
  const values = editor.values;
  const positionEditable = editor.record?.state === "active";

  const save = async () => {
    if (values === undefined) return;
    const local: Record<string, string> = {};
    if (values.label.trim() === "") local["label"] = t("common.required");
    if (positionEditable) {
      const parsed = parseEditPosition(values.position, activeCount);
      if (parsed.error !== undefined) local["position"] = parsed.error;
    }
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    /* `useRecordEditor` reports a direct save and the conflict dialog's
     *  keep-mine retry through the same `onSaved`; doing it here too would
     *  close/refresh twice. */
    await editor.save();
  };

  return (
    <>
      <Sheet open onOpenChange={(open) => !open && closeGuard.requestClose()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t("lookupData.editValue.title")}</SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <SheetDescription>
            {t("lookupData.editValue.description")}
          </SheetDescription>
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
            <DuplicateValueNotice
              error={editor.error}
              onHandled={onRecovered}
            />
            {editor.error !== undefined &&
              duplicateValueHolder(editor.error) === undefined && (
                <Alert tone="danger" title={t("lookupData.saveFailed")}>
                  {friendlyError(editor.error)}
                </Alert>
              )}
            {values === undefined ? (
              <div className="text-sm text-muted-foreground">
                {t("lookupData.loadingValue")}
              </div>
            ) : (
              <>
                <Field
                  label={t("lookupData.form.label")}
                  htmlFor="lookup-edit-value-label"
                  required
                  error={errors["label"]}
                >
                  <Input
                    id="lookup-edit-value-label"
                    maxLength={100}
                    value={values.label}
                    onChange={(event) =>
                      editor.setValues({ label: event.target.value })
                    }
                    aria-invalid={errors["label"] !== undefined}
                  />
                </Field>
                {positionEditable ? (
                  <Field
                    label={t("lookupData.form.position")}
                    htmlFor="lookup-edit-value-position"
                    required
                    description={t("lookupData.form.positionEditHint", {
                      max: activeCount,
                    })}
                    error={errors["position"]}
                  >
                    <Input
                      id="lookup-edit-value-position"
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={activeCount}
                      value={values.position}
                      onChange={(event) =>
                        editor.setValues({ position: event.target.value })
                      }
                      aria-invalid={errors["position"] !== undefined}
                    />
                  </Field>
                ) : (
                  <div className="rounded-lg border border-border px-3 py-2.5 text-sm text-muted-foreground">
                    {t("lookupData.form.positionInactiveEdit")}
                  </div>
                )}
              </>
            )}
          </div>
          <div className="flex justify-end gap-2 border-t border-border px-5 py-4">
            <Button
              variant="secondary"
              onClick={closeGuard.requestClose}
              disabled={editor.status === "saving"}
            >
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => void save()}
              disabled={
                values === undefined ||
                !editor.dirty ||
                editor.status === "saving"
              }
            >
              {editor.status === "saving"
                ? t("common.saving")
                : t("lookupData.saveValue")}
            </Button>
          </div>
          {editor.dialogs}
        </SheetContent>
      </Sheet>
      {closeGuard.dialog}
    </>
  );
}

/** Create/edit sheet for one value. The edit half is a real `useRecordEditor`
 *  consumer, so a 409 carries the server projection into the standard merge
 *  dialog instead of becoming a dead-end toast. */
export function ValueEditorSheet({
  listId,
  valueId,
  activeCount,
  onClose,
  onSaved,
  onRecovered,
}: {
  listId: string;
  /** null = create. */
  valueId: string | null;
  /** Whole-list count(active); null only while its bounded count read is in
   *  flight. Never derive this from the visible filtered/paginated slice. */
  activeCount: number | null;
  onClose: () => void;
  onSaved: () => void;
  onRecovered: () => void;
}) {
  if (activeCount === null) {
    return (
      <Sheet open onOpenChange={(open) => !open && onClose()}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>
              {valueId === null
                ? t("lookupData.createValue.title")
                : t("lookupData.editValue.title")}
            </SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <div className="px-5 py-5 text-sm text-muted-foreground">
            {t("lookupData.loadingPositionBounds")}
          </div>
        </SheetContent>
      </Sheet>
    );
  }
  if (valueId === null) {
    return (
      <CreateValueSheet
        key={`create-${listId}`}
        listId={listId}
        activeCount={activeCount}
        onClose={onClose}
        onSaved={onSaved}
        onRecovered={onRecovered}
      />
    );
  }
  return (
    <EditValueSheet
      key={valueId}
      valueId={valueId}
      activeCount={activeCount}
      onClose={onClose}
      onSaved={onSaved}
      onRecovered={onRecovered}
    />
  );
}
