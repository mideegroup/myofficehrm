import { Skeleton } from "@myofficehrm/ui";
import { useEffect, useState } from "react";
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
import { hostValuesFor, splitChangedValues } from "../../studio/host-values";
import { ResolvedForm } from "../../studio/resolved-form";
import type { FormDescriptor } from "../../types/studio";

export function EmployeeDetailPage() {
  const { id = "" } = useParams();
  const [descriptor, setDescriptor] = useState<FormDescriptor | null>(null);
  const [employee, setEmployee] = useState<EmployeeDto | null>(null);
  const [employment, setEmployment] = useState<EmploymentDto | undefined>();
  const [addresses, setAddresses] = useState<AddressDto[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let mounted = true;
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
        setErrors({});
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
        descriptor={descriptor}
        initialValues={hostValuesFor(
          descriptor,
          employee,
          employment,
          addresses,
        )}
        errors={errors}
        submitting={submitting}
        onSubmit={(changed) => {
          setSaved(false);
          const split = splitChangedValues(descriptor, changed);
          const body: Record<string, unknown> = { ...split.hostPatch };
          if (Object.keys(split.customFields).length > 0)
            body["customFields"] = split.customFields;
          setSubmitting(true);
          setErrors({});
          employeesApi.patch(id, body).then(
            () => {
              setSubmitting(false);
              setSaved(true);
              setReload((n) => n + 1);
            },
            (error) => {
              setSubmitting(false);
              setErrors(studioFieldErrors(error, descriptor));
            },
          );
        }}
      />
    </div>
  );
}
