import { Skeleton } from "@myofficehrm/ui";
import { useEffect, useState } from "react";

import { t } from "../../i18n";
import { ApiError } from "../../services/api";
import { essApi, type EssProfileData } from "../../services/ess";
import { studioFieldErrors } from "../../studio/error-map";
import { ResolvedForm } from "../../studio/resolved-form";
import type { FieldType } from "@myofficehrm/studio-schemas";

import type { FormDescriptor } from "../../types/studio";

export function ProfilePage() {
  const [descriptor, setDescriptor] = useState<FormDescriptor | null>(null);
  const [profile, setProfile] = useState<EssProfileData | null>(null);
  const [failed, setFailed] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let mounted = true;
    Promise.all([essApi.form("employee"), essApi.profile()]).then(
      ([form, me]) => {
        if (!mounted) return;
        setDescriptor(form);
        setProfile(me);
        setFailed(false);
      },
      () => {
        if (mounted) setFailed(true);
      },
    );
    return () => {
      mounted = false;
    };
  }, [reload]);

  if (failed)
    return (
      <div role="alert" className="text-sm text-destructive">
        {t("errors.NETWORK_ERROR")}
      </div>
    );
  if (descriptor === null || profile === null) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  const customOnly: FormDescriptor = {
    ...descriptor,
    sections: descriptor.sections
      .map((section) => ({
        ...section,
        fields: section.fields.filter(
          (field) => field.bindingKind === "custom",
        ),
      }))
      .filter((section) => section.fields.length > 0),
  };
  const initialValues: Record<string, unknown> = {};
  for (const section of customOnly.sections) {
    for (const field of section.fields) {
      initialValues[field.key] =
        field.valueKey === undefined
          ? null
          : (profile.employee?.customFields?.[field.valueKey] ?? null);
    }
  }
  // Builtin values are read-only inputs to evaluation: a visibility or
  // read-only condition on a custom field may reference a builtin input
  // (e.g. preferredName) — stripping the builtin rows from the render
  // descriptor must not strip them from the evaluator's record, or the
  // condition evaluates against a missing value.
  const builtinValues: Record<string, unknown> = {};
  const builtinTypes: Record<string, FieldType> = {};
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      if (field.bindingKind !== "builtin") continue;
      builtinValues[field.key] =
        (profile.employee?.[field.bindingRef] as unknown) ?? null;
      // The evaluator rejects a typeless reference before reading the
      // value — stripping builtin rows from the render descriptor must
      // not strip their types, or preferredName conditions still fail.
      if (field.type !== undefined) builtinTypes[field.key] = field.type;
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {t("profile.title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("profile.subtitle")}</p>
      </div>
      {saved ? (
        <p role="status" className="text-sm text-green-700 dark:text-green-300">
          {t("profile.saved")}
        </p>
      ) : null}
      {customOnly.sections.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t("profile.noCustomFields")}
        </p>
      ) : (
        <ResolvedForm
          descriptor={customOnly}
          initialValues={initialValues}
          extraValues={builtinValues}
          extraFieldTypes={builtinTypes}
          errors={errors}
          submitting={submitting}
          onSubmit={(changed) => {
            setSaved(false);
            const customFields: Record<string, unknown> = {};
            for (const section of customOnly.sections) {
              for (const field of section.fields) {
                if (field.key in changed && field.valueKey !== undefined) {
                  customFields[field.valueKey] = changed[field.key] ?? null;
                }
              }
            }
            setSubmitting(true);
            setErrors({});
            essApi.patchProfile({ customFields }).then(
              () => {
                setSubmitting(false);
                setSaved(true);
                setReload((n) => n + 1);
              },
              (error) => {
                setSubmitting(false);
                setErrors(
                  error instanceof ApiError
                    ? studioFieldErrors(error, customOnly)
                    : {},
                );
              },
            );
          }}
        />
      )}
    </div>
  );
}
