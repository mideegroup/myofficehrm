import type {
  AddressDto,
  EmployeeDto,
  EmploymentDto,
} from "../services/employees";
import type { FormDescriptor } from "../types/studio";

export function hostValuesFor(
  descriptor: FormDescriptor,
  employee: EmployeeDto,
  employment: EmploymentDto | undefined,
  addresses: AddressDto[],
): Record<string, unknown> {
  const home = addresses.find((address) => address.type === "home");
  const mailing = addresses.find((address) => address.type === "mailing");
  const host: Record<string, unknown> = {
    firstName: employee.firstName,
    middleName: employee.middleName,
    lastName: employee.lastName,
    preferredName: employee.preferredName,
    workEmail: employee.workEmail,
    phone: employee.phone,
    personalEmail: employee.personalEmail,
    dateOfBirth: employee.dateOfBirth,
    employeeNumber: employee.employeeNumber,
    status: employee.status,
    jobTitle: employment?.jobTitle ?? null,
    departmentId: employee.departmentId ?? null,
    locationId: employee.locationId ?? null,
    managerId: employee.managerId ?? null,
    workScheduleId: employee.workScheduleId ?? null,
    gradeId: employment?.gradeId ?? null,
    costCenterId: employment?.costCenterId ?? null,
    employmentType: employment?.employmentType ?? null,
    employmentBasis: employment?.employmentBasis ?? null,
    startDate: employment?.startDate ?? null,
    probationEndDate: employment?.probationEndDate ?? null,
    confirmationDate: employment?.confirmationDate ?? null,
    addressLine1: home?.line1 ?? null,
    addressLine2: home?.line2 ?? null,
    addressCity: home?.city ?? null,
    addressState: home?.state ?? null,
    addressPostalCode: home?.postalCode ?? null,
    addressCountry: home?.country ?? null,
    mailingLine1: mailing?.line1 ?? null,
    mailingLine2: mailing?.line2 ?? null,
    mailingCity: mailing?.city ?? null,
    mailingRegion: mailing?.state ?? null,
    mailingPostalCode: mailing?.postalCode ?? null,
    mailingCountry: mailing?.country ?? null,
  };
  const values: Record<string, unknown> = {};
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      values[field.key] =
        field.bindingKind === "custom" && field.valueKey !== undefined
          ? (employee.customFields?.[field.valueKey] ?? null)
          : field.bindingKind === "builtin"
            ? (host[field.bindingRef] ?? null)
            : null;
    }
  }
  return values;
}

/** Builtin bindingRefs that render editable and write through the
 *  employee PATCH (`employeePatchBody` person + assignment fields). */
const EMPLOYEE_PATCHABLE = new Set([
  "firstName",
  "middleName",
  "lastName",
  "preferredName",
  "workEmail",
  "phone",
  "personalEmail",
  "dateOfBirth",
  "workScheduleId",
  "holidayCalendarId",
]);

/** Builtin bindingRefs that write through the address upsert
 *  (`PUT /employees/:id/addresses/:type`) — one whole-address body per
 *  type, merged from the current row plus the edits. */
const ADDRESS_BINDINGS: Record<
  string,
  {
    type: "home" | "mailing";
    key: "line1" | "line2" | "city" | "state" | "postalCode" | "country";
  }
> = {
  addressLine1: { type: "home", key: "line1" },
  addressLine2: { type: "home", key: "line2" },
  addressCity: { type: "home", key: "city" },
  addressState: { type: "home", key: "state" },
  addressPostalCode: { type: "home", key: "postalCode" },
  addressCountry: { type: "home", key: "country" },
  mailingLine1: { type: "mailing", key: "line1" },
  mailingLine2: { type: "mailing", key: "line2" },
  mailingCity: { type: "mailing", key: "city" },
  mailingRegion: { type: "mailing", key: "state" },
  mailingPostalCode: { type: "mailing", key: "postalCode" },
  mailingCountry: { type: "mailing", key: "country" },
};

/** Everything else — employment mirrors (jobTitle, gradeId, the dates…)
 *  and the lifecycle-managed assignment refs (departmentId, managerId…)
 *  — has NO direct write endpoint: §3.2 moves them through dated
 *  lifecycle events, and a form-field edit is not an event. The host
 *  renders these read-only instead of silently dropping the edit. */
export function isSavableBuiltin(bindingRef: string): boolean {
  return EMPLOYEE_PATCHABLE.has(bindingRef) || bindingRef in ADDRESS_BINDINGS;
}

/** Maps the form keys a submission touched onto the independent writes
 *  that carry them — the employee PATCH (person fields + customFields in
 *  one body) and one address upsert per type. Partial-failure handling
 *  uses this to re-seed ONLY the failed writes' keys as draft overrides:
 *  a successful write's values reconcile into the reload baseline while
 *  the rejected edits stay in the form. */
export function writeOwnership(
  descriptor: FormDescriptor,
  keys: string[],
): { employee: string[]; home: string[]; mailing: string[] } {
  const owned = {
    employee: [] as string[],
    home: [] as string[],
    mailing: [] as string[],
  };
  const wanted = new Set(keys);
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      if (!wanted.has(field.key)) continue;
      if (field.bindingKind === "custom" && field.valueKey !== undefined) {
        owned.employee.push(field.key);
      } else if (EMPLOYEE_PATCHABLE.has(field.bindingRef)) {
        owned.employee.push(field.key);
      } else if (field.bindingRef in ADDRESS_BINDINGS) {
        owned[ADDRESS_BINDINGS[field.bindingRef]!.type].push(field.key);
      }
    }
  }
  return owned;
}

export function splitChangedValues(
  descriptor: FormDescriptor,
  changed: Record<string, unknown>,
  currentAddresses: AddressDto[] = [],
): {
  hostPatch: Record<string, unknown>;
  customFields: Record<string, unknown>;
  addresses: { type: "home" | "mailing"; body: Record<string, unknown> }[];
} {
  const hostPatch: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  const addressEdits = new Map<"home" | "mailing", Record<string, unknown>>();
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      if (!(field.key in changed)) continue;
      if (field.bindingKind === "custom" && field.valueKey !== undefined) {
        customFields[field.valueKey] = changed[field.key] ?? null;
      } else if (EMPLOYEE_PATCHABLE.has(field.bindingRef)) {
        hostPatch[field.bindingRef] = changed[field.key] ?? null;
      } else if (field.bindingRef in ADDRESS_BINDINGS) {
        const binding = ADDRESS_BINDINGS[field.bindingRef]!;
        const edits = addressEdits.get(binding.type) ?? {};
        edits[binding.key] = changed[field.key] ?? null;
        addressEdits.set(binding.type, edits);
      }
    }
  }
  // Sparse upsert bodies: the server merges only supplied keys, so the
  // edit carries ONLY the keys the user touched — snapshot-filling the
  // untouched fields from the loaded row made a stale form silently undo
  // a concurrent admin's save of those fields. `line1` rides along only
  // when it is itself the edit or the row is being created (the insert
  // path requires it; a create with no line1 edit fails honestly).
  const addresses: {
    type: "home" | "mailing";
    body: Record<string, unknown>;
  }[] = [];
  for (const [type, edits] of addressEdits) {
    const current = currentAddresses.find((row) => row.type === type);
    const body: Record<string, unknown> = { ...edits };
    if (current === undefined && !("line1" in edits)) {
      // Insert path — line1 is required. Carry the snapshot value when
      // one exists; otherwise the empty string surfaces the server's own
      // 422 rather than inventing data.
      body["line1"] = "";
    }
    addresses.push({ type, body });
  }
  return { hostPatch, customFields, addresses };
}
