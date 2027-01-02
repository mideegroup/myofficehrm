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
  Textarea,
  toast,
} from "@myofficehrm/ui";
import { useEffect, useRef, useState } from "react";

import { useUnsavedChangesGuard } from "../../../hooks/use-unsaved-changes-guard";
import { t } from "../../../i18n";
import { fieldErrors, friendlyErrorWithCode } from "../../../lib/api-error";
import { lookupDataApi } from "../../../services/lookup-data";
import {
  MODULE_SUGGESTIONS,
  moduleLabel,
  useDirtySheetClose,
} from "./lookup-data-shared";

interface FormState {
  code: string;
  name: string;
  description: string;
  module: string;
  active: boolean;
}

const EMPTY: FormState = {
  code: "",
  name: "",
  description: "",
  module: "",
  active: true,
};

/** Create-list sheet. `childCode` is deliberately absent: the D27 central
 *  UI displays the API-managed binding but relationship-configuration UI is
 *  explicitly deferred. */
export function ListCreateSheet({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [form, setForm] = useState<FormState>(EMPTY);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [topError, setTopError] = useState<{
    message: string;
    code?: string;
  }>();
  const [saving, setSaving] = useState(false);
  /* One logical create per sheet opening: an ambiguous network retry
   *  replays the server receipt instead of minting a second list. */
  const idempotencyKey = useRef(crypto.randomUUID());
  const dirty =
    form.code !== EMPTY.code ||
    form.name !== EMPTY.name ||
    form.description !== EMPTY.description ||
    form.module !== EMPTY.module ||
    form.active !== EMPTY.active;
  /* The sheet stays mounted while closed, so mask the app-level report
   *  with `open`; the sheet's own close gets the local dialog below. */
  useUnsavedChangesGuard(open && dirty);
  const closeGuard = useDirtySheetClose(dirty, onClose, saving);

  useEffect(() => {
    if (!open) return;
    setForm(EMPTY);
    setErrors({});
    setTopError(undefined);
    idempotencyKey.current = crypto.randomUUID();
  }, [open]);

  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const save = async () => {
    const local: Record<string, string> = {};
    if (form.code.trim() === "") local["code"] = t("common.required");
    if (form.name.trim() === "") local["name"] = t("common.required");
    setErrors(local);
    if (Object.keys(local).length > 0) return;
    setSaving(true);
    setTopError(undefined);
    try {
      await lookupDataApi.createList(
        {
          code: form.code.trim(),
          name: form.name.trim(),
          description:
            form.description.trim() === "" ? null : form.description.trim(),
          module: form.module.trim() === "" ? null : form.module.trim(),
          active: form.active,
        },
        idempotencyKey.current,
      );
      toast.success(t("lookupData.listCreated"));
      onCreated();
    } catch (error) {
      const fields = fieldErrors(error);
      if (Object.keys(fields).length > 0)
        setErrors((e) => ({ ...e, ...fields }));
      else setTopError(friendlyErrorWithCode(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => !next && closeGuard.requestClose()}
      >
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t("lookupData.createList.title")}</SheetTitle>
            <SheetCloseButton />
          </SheetHeader>
          <SheetDescription>
            {t("lookupData.createList.description")}
          </SheetDescription>
          <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
            {topError !== undefined && (
              <Alert tone="danger" title={t("lookupData.saveFailed")}>
                {topError.message}
                {topError.code !== undefined && (
                  <span className="ml-1 font-mono text-xs">
                    ({topError.code})
                  </span>
                )}
              </Alert>
            )}
            <Field
              label={t("lookupData.form.code")}
              htmlFor="lookup-list-code"
              required
              description={t("lookupData.form.codeHint")}
              error={errors["code"]}
            >
              <Input
                id="lookup-list-code"
                maxLength={100}
                value={form.code}
                onChange={(event) =>
                  set("code", event.target.value.toUpperCase())
                }
                aria-invalid={errors["code"] !== undefined}
              />
            </Field>
            <Field
              label={t("lookupData.form.name")}
              htmlFor="lookup-list-name"
              required
              error={errors["name"]}
            >
              <Input
                id="lookup-list-name"
                maxLength={100}
                value={form.name}
                onChange={(event) => set("name", event.target.value)}
                aria-invalid={errors["name"] !== undefined}
              />
            </Field>
            <Field
              label={t("lookupData.form.description")}
              htmlFor="lookup-list-description"
              error={errors["description"]}
            >
              <Textarea
                id="lookup-list-description"
                maxLength={1000}
                value={form.description}
                onChange={(event) => set("description", event.target.value)}
                aria-invalid={errors["description"] !== undefined}
              />
            </Field>
            <Field
              label={t("lookupData.form.module")}
              htmlFor="lookup-list-module"
              description={t("lookupData.form.moduleHint")}
              error={errors["module"]}
            >
              <Input
                id="lookup-list-module"
                list="lookup-module-suggestions"
                maxLength={64}
                value={form.module}
                onChange={(event) => set("module", event.target.value)}
                aria-invalid={errors["module"] !== undefined}
              />
              <datalist id="lookup-module-suggestions">
                {MODULE_SUGGESTIONS.map((module) => (
                  <option key={module} value={module}>
                    {moduleLabel(module)}
                  </option>
                ))}
              </datalist>
            </Field>
            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2.5">
              <div>
                <div className="text-sm font-medium">
                  {t("lookupData.form.active")}
                </div>
                <div className="text-xs text-muted-foreground">
                  {t("lookupData.form.activeHint")}
                </div>
              </div>
              <Switch
                checked={form.active}
                onCheckedChange={(checked) => set("active", checked)}
                disabled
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
              {saving ? t("common.saving") : t("lookupData.createList.submit")}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      {closeGuard.dialog}
    </>
  );
}
