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
    legalEntityId: employee.legalEntityId ?? null,
    positionId: employee.positionId ?? null,
    holidayCalendarId: employee.holidayCalendarId ?? null,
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

/** The ESS profile page's evaluation-only builtin inputs (spec 13 §8.3
 *  composite). The server's rule evaluation reads builtin inputs from the
 *  employee row PLUS the home address and active employment rows — the
 *  browser must evaluate the same rules against the same values or a
 *  condition referencing e.g. addressCity or jobTitle mis-evaluates
 *  client-side (a populated city read as null fails `notEmpty` and hides
 *  a field the server would show). The composite response carries all
 *  three sources; this projection selects the rows the server selects
 *  (home address, status-active employment) and reuses the admin host
 *  projection so builtin keys never drift between surfaces. */
export function profileBuiltinInputs(
  descriptor: FormDescriptor,
  profile: {
    employee?: EmployeeDto | undefined;
    employments?: EmploymentDto[] | undefined;
    addresses?: AddressDto[] | undefined;
  },
): Record<string, unknown> {
  if (profile.employee === undefined) return {};
  const employment = (profile.employments ?? []).find(
    (row) => row.status === "active",
  );
  const projected = hostValuesFor(
    descriptor,
    profile.employee,
    employment,
    profile.addresses ?? [],
  );
  const values: Record<string, unknown> = {};
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      if (field.bindingKind === "builtin")
        values[field.key] = projected[field.key] ?? null;
    }
  }
  return values;
}

/** Draft seeding for a (re)mounted form: the baseline is the server's
 *  reconciled state — draft overrides (rejected edits re-seeded after a
 *  partial save) apply ONLY to the draft. This split is the retry
 *  invariant: a successful write's value IS the baseline, so it never
 *  resubmits; a rejected edit sits in the draft only, so it still diffs
 *  as changed and rides the next submission. */
export function seedFormDraft(
  fields: readonly { key: string; default?: unknown }[],
  initialValues: Record<string, unknown>,
  extraValues: Record<string, unknown>,
  draftOverrides?: Record<string, unknown> | undefined,
): { draft: Record<string, unknown>; baseline: Record<string, unknown> } {
  const baseline: Record<string, unknown> = { ...extraValues };
  for (const field of fields) {
    baseline[field.key] = initialValues[field.key] ?? field.default ?? null;
  }
  const draft = { ...baseline };
  if (draftOverrides !== undefined) {
    for (const field of fields) {
      if (field.key in draftOverrides)
        draft[field.key] = draftOverrides[field.key];
    }
  }
  return { draft, baseline };
}

/** The keys a partial save must re-seed as draft overrides: exactly the
 *  changed keys carried by the FAILED writes. Successful writes reconcile
 *  through the reload's server state — re-seeding them too would resend
 *  already-saved edits on the retry (and mask genuine concurrent
 *  conflicts). */
export function partialSaveOverrides(
  changed: Record<string, unknown>,
  failures: readonly { keys: readonly string[] }[],
): Record<string, unknown> {
  const overrides: Record<string, unknown> = {};
  for (const failure of failures) {
    for (const key of failure.keys) {
      if (key in changed) overrides[key] = changed[key];
    }
  }
  return overrides;
}
