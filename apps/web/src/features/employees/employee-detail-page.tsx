import { Button, cn, Skeleton } from "@myofficehrm/ui";
import { useRef, useState } from "react";
import { useParams } from "react-router";

import { formatRecordValue } from "../../components/app/conflict-modal";
import { useRecordEditor } from "../../hooks/use-record-editor";
import { useShell } from "../../hooks/use-shell";
import { t } from "../../i18n";
import { ApiError } from "../../services/api";
import {
  EMPLOYEE_RECORD_TYPE,
  employeesApi,
  type EmployeeDetail,
  type EmploymentDto,
} from "../../services/employees";
import { studioApi } from "../../services/studio";
import { isSavableBuiltin } from "../../studio/host-values";
import { ResolvedForm } from "../../studio/resolved-form";
import type { FormDescriptor } from "../../types/studio";
import {
  employeeFieldLabel,
  employeeFormErrors,
  employeeFormValues,
  employeeOptionLabel,
  employeePatch,
  type EmployeeFormValues,
} from "./employee-form";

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

/** What the form needs beside the employee record. Neither part is in a
 *  409's `current`; both are read-only here, so the loaded ones stay valid
 *  across a merge. */
interface FormContext {
  descriptor: FormDescriptor;
  employment: EmploymentDto | undefined;
}

export function EmployeeDetailPage() {
  const { id = "" } = useParams();
  return <EmployeeEditor key={id} id={id} />;
}

function EmployeeEditor({ id }: { id: string }) {
  const context = useRef<FormContext | null>(null);
  const [saved, setSaved] = useState(false);
  const canEdit = useShell().nav.permissions.has("employee:write");
  const loadedContext = (): FormContext => {
    if (context.current === null) throw new Error("employee form not loaded");
    return context.current;
  };

  const editor = useRecordEditor<EmployeeDetail, EmployeeFormValues>({
    load: async () => {
      const [form, employee, employments] = await Promise.all([
        studioApi.resolveForm("employee", "admin"),
        employeesApi.get(id),
        employeesApi.listEmployments(id),
      ]);
      context.current = {
        descriptor: savableDescriptor(form),
        employment:
          employments.items.find((row) => row.endDate === null) ??
          employments.items[0],
      };
      return employee;
    },
    toValues: (employee) => {
      const { descriptor, employment } = loadedContext();
      return employeeFormValues(descriptor, employee, employment);
    },
    save: ({ changed, record, expectedRowversion }) =>
      employeesApi.patch(id, {
        ...employeePatch(loadedContext().descriptor, changed, record),
        expectedRowversion,
      }),
    onSaved: () => setSaved(true),
    fieldLabel: (field) =>
      employeeFieldLabel(loadedContext().descriptor, field),
    formatValue: (field, value) =>
      employeeOptionLabel(loadedContext().descriptor, field, value) ??
      formatRecordValue(value),
    lock: { recordType: EMPLOYEE_RECORD_TYPE, recordId: id },
  });

  const { record: employee, savedValues, error } = editor;
  if (employee === undefined || savedValues === undefined) {
    return error === undefined ? (
      <div className="space-y-3">
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-72 w-full" />
      </div>
    ) : (
      <div role="alert" className="text-sm text-destructive">
        {error instanceof ApiError ? error.message : t("errors.NETWORK_ERROR")}
      </div>
    );
  }

  const { descriptor } = loadedContext();
  return (
    <div className="space-y-5">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-foreground">
            {employee.preferredName ??
              `${employee.firstName} ${employee.lastName}`}
          </h1>
          <p className="text-sm text-muted-foreground">
            {employee.employeeNumber} · {employee.status}
          </p>
        </div>
        {!canEdit ? null : editor.editing ? (
          <Button
            variant="secondary"
            disabled={editor.status === "saving"}
            onClick={editor.cancelEditing}
          >
            {t("common.cancel")}
          </Button>
        ) : (
          <Button
            variant="secondary"
            disabled={editor.startingEdit}
            onClick={() => {
              setSaved(false);
              void editor.startEditing();
            }}
          >
            {t("common.edit")}
          </Button>
        )}
      </div>
      {saved ? (
        <p role="status" className="text-sm text-green-700 dark:text-green-300">
          {t("employees.saved")}
        </p>
      ) : null}
      {/* The form has no read-only mode and brings its own Save. */}
      <fieldset
        disabled={!editor.editing}
        className={cn(
          "min-w-0",
          !editor.editing && "[&_button[type=submit]]:hidden",
        )}
      >
        <ResolvedForm
          key={editor.revision}
          descriptor={descriptor}
          initialValues={savedValues}
          errors={
            error === undefined ? {} : employeeFormErrors(error, descriptor)
          }
          submitting={editor.status === "saving"}
          draftOverrides={editor.changed}
          onSubmit={(changed) => {
            setSaved(false);
            void editor.save(changed);
          }}
        />
      </fieldset>
      {editor.dialogs}
    </div>
  );
}
