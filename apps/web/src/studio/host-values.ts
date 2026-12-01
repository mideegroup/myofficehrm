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

export function splitChangedValues(
  descriptor: FormDescriptor,
  changed: Record<string, unknown>,
): {
  hostPatch: Record<string, unknown>;
  customFields: Record<string, unknown>;
} {
  const patchable = new Set([
    "firstName",
    "middleName",
    "lastName",
    "preferredName",
    "workEmail",
    "phone",
    "personalEmail",
    "dateOfBirth",
  ]);
  const hostPatch: Record<string, unknown> = {};
  const customFields: Record<string, unknown> = {};
  for (const section of descriptor.sections) {
    for (const field of section.fields) {
      if (!(field.key in changed)) continue;
      if (field.bindingKind === "custom" && field.valueKey !== undefined) {
        customFields[field.valueKey] = changed[field.key] ?? null;
      } else if (patchable.has(field.bindingRef)) {
        hostPatch[field.bindingRef] = changed[field.key] ?? null;
      }
    }
  }
  return { hostPatch, customFields };
}
