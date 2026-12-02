import { Skeleton } from "@myofficehrm/ui";
import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router";

import { t } from "../../i18n";
import { ApiError } from "../../services/api";
import {
  employeesApi,
  type AddressDto,
  type EmployeeDto,
  type EmploymentDto,
} from "../../services/employees";
import { studioApi } from "../../services/studio";
import { studioFieldErrors } from "../../studio/error-map";
import {
  hostValuesFor,
  isSavableBuiltin,
  splitChangedValues,
  writeOwnership,
} from "../../studio/host-values";
import { ResolvedForm } from "../../studio/resolved-form";
import type { FormDescriptor } from "../../types/studio";

/** Employment mirrors and lifecycle-managed assignment refs have no
 *  direct write endpoint (§3.2 moves them through dated lifecycle
 *  events — a form-field edit is not an event). Rendering them editable
 *  was a silent-drop: the page reported success while the edit vanished.
 *  The host forces those bindings read-only until a lifecycle-event
 *  write surface lands (backlog deferral, see phase-4-backlog P4-T9
 *  evidence). */
function savableDescriptor(descriptor: FormDescriptor): FormDescriptor {
  return {
    ...descriptor,
    sections: descriptor.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) =>
        field.bindingKind === "builtin" && !isSavableBuiltin(field.bindingRef)
          ? { ...field, readOnly: true }
          : field,
      ),
    })),
  };
}

export function EmployeeDetailPage() {
  const { id = "" } = useParams();
  const [descriptor, setDescriptor] = useState<FormDescriptor | null>(null);
  const [employee, setEmployee] = useState<EmployeeDto | null>(null);
  const [employment, setEmployment] = useState<EmploymentDto | undefined>();
  const [addresses, setAddresses] = useState<AddressDto[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [draftOverrides, setDraftOverrides] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);

  const lastIdRef = useRef(id);
  useEffect(() => {
    let mounted = true;
    if (lastIdRef.current !== id) {
      lastIdRef.current = id;
      setErrors({});
      setDraftOverrides(null);
    }
    Promise.all([
      studioApi.resolveForm("employee", "admin"),
      employeesApi.get(id),
      employeesApi.listEmployments(id),
      employeesApi.listAddresses(id),
    ]).then(
      ([form, employeeRow, employments, addressRows]) => {
        if (!mounted) return;
        setDescriptor(form);
        setEmployee(employeeRow);
        setEmployment(
          employments.items.find((row) => row.endDate === null) ??
            employments.items[0],
        );
        setAddresses(addressRows.items);
        setFailed(null);
      },
      (error) => {
        if (mounted)
          setFailed(
            error instanceof ApiError
              ? error.message
              : t("errors.NETWORK_ERROR"),
          );
      },
    );
    return () => {
      mounted = false;
    };
  }, [id, reload]);

  if (failed !== null) {
    return (
      <div role="alert" className="text-sm text-destructive">
        {failed}
      </div>
    );
  }
  if (descriptor === null || employee === null) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-72 w-full" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-foreground">
          {employee.preferredName ??
            `${employee.firstName} ${employee.lastName}`}
        </h1>
        <p className="text-sm text-muted-foreground">
          {employee.employeeNumber} · {employee.status}
        </p>
      </div>
      {saved ? (
        <p role="status" className="text-sm text-green-700 dark:text-green-300">
          {t("employees.saved")}
        </p>
      ) : null}
      <ResolvedForm
        descriptor={savableDescriptor(descriptor)}
        initialValues={hostValuesFor(
          descriptor,
          employee,
          employment,
          addresses,
        )}
        errors={errors}
        submitting={submitting}
        draftOverrides={draftOverrides ?? undefined}
        onSubmit={(changed) => {
          setSaved(false);
          const split = splitChangedValues(descriptor, changed, addresses);
          const ownership = writeOwnership(descriptor, Object.keys(changed));
          const body: Record<string, unknown> = { ...split.hostPatch };
          if (Object.keys(split.customFields).length > 0)
            body["customFields"] = split.customFields;
          setSubmitting(true);
          setErrors({});
          // Partial-failure reporting: the employee patch and each
          // address upsert are independent writes — every failure is
          // collected and surfaced; success is only reported when every
          // write the edit implied actually landed. On a partial save the
          // reload reconciles successful writes into the form baseline,
          // while the FAILED writes' keys are re-seeded as draft
          // overrides — the keyed remount must never discard the edits
          // the server rejected.
          const failures: {
            keys: string[];
            errors: Record<string, string>;
          }[] = [];
          const writes: Promise<unknown>[] = [];
          if (Object.keys(body).length > 0) {
            writes.push(
              employeesApi.patch(id, body).then(undefined, (error: unknown) => {
                failures.push({
                  keys: ownership.employee,
                  errors: studioFieldErrors(error, descriptor),
                });
              }),
            );
          }
          for (const address of split.addresses) {
            writes.push(
              employeesApi
                .upsertAddress(id, address.type, address.body)
                .then(undefined, (error: unknown) => {
                  failures.push({
                    keys: ownership[address.type],
                    errors:
                      error instanceof ApiError
                        ? {
                            __form: `${address.type} address: ${error.message}`,
                          }
                        : { __form: `${address.type} address: save failed` },
                  });
                }),
            );
          }
          Promise.all(writes).then(() => {
            setSubmitting(false);
            if (failures.length > 0) {
              setErrors(
                Object.assign({}, ...failures.map((failure) => failure.errors)),
              );
              const overrides: Record<string, unknown> = {};
              for (const failure of failures) {
                for (const key of failure.keys) {
                  if (key in changed) overrides[key] = changed[key];
                }
              }
              setDraftOverrides(
                Object.keys(overrides).length > 0 ? overrides : null,
              );
              setReload((n) => n + 1);
              return;
            }
            setDraftOverrides(null);
            setSaved(true);
            setReload((n) => n + 1);
          });
        }}
      />
    </div>
  );
}
