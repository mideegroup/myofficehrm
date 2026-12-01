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
  // The upsert writes the WHOLE address — merge the current row with the
  // edits so untouched lines survive. `line1` is the only required key;
  // a type with no current row and no line1 edit can't be created from a
  // partial edit, but the edit itself carries whatever the user typed.
  const addresses: {
    type: "home" | "mailing";
    body: Record<string, unknown>;
  }[] = [];
  for (const [type, edits] of addressEdits) {
    const current = currentAddresses.find((row) => row.type === type);
    const body: Record<string, unknown> = {
      line1: current?.line1 ?? null,
      line2: current?.line2 ?? null,
      city: current?.city ?? null,
      state: current?.state ?? null,
      postalCode: current?.postalCode ?? null,
      country: current?.country ?? null,
      ...edits,
    };
    if (typeof body["line1"] !== "string" || body["line1"] === "") {
      // The schema requires a non-empty line1 — a clear-everything edit
      // on a type has no valid upsert body; surface it as the edit the
      // user made rather than inventing data.
      body["line1"] = typeof edits["line1"] === "string" ? edits["line1"] : "";
    }
    addresses.push({ type, body });
  }
  return { hostPatch, customFields, addresses };
}
