import { ApiError } from "../../services/api";
import { fieldIssues, friendlyError } from "../../lib/api-error";
import type {
  AddressDto,
  EmployeeDetail,
  EmployeePatch,
  EmploymentDto,
} from "../../services/employees";
import { studioFieldErrors } from "../../studio/error-map";
import { hostValuesFor, splitChangedValues } from "../../studio/host-values";
import type { FormDescriptor, FormFieldDescriptor } from "../../types/studio";

/** The employee form's values by form key — one entry per custom field and
 *  per address line, which is the granularity edits merge at. */
export type EmployeeFormValues = Record<string, unknown>;

function addressRows(employee: EmployeeDetail): AddressDto[] {
  const { home, mailing } = employee.addresses ?? {};
  return [home, mailing].filter((row) => row != null);
}

export function employeeFormValues(
  descriptor: FormDescriptor,
  employee: EmployeeDetail,
  employment: EmploymentDto | undefined,
): EmployeeFormValues {
  return hostValuesFor(descriptor, employee, employment, addressRows(employee));
}

/** The one PATCH body that carries every changed form field. */
export function employeePatch(
  descriptor: FormDescriptor,
  changed: EmployeeFormValues,
  employee: EmployeeDetail,
): EmployeePatch {
  const { hostPatch, customFields, addresses } = splitChangedValues(
    descriptor,
    changed,
    addressRows(employee),
  );
  return {
    ...hostPatch,
    ...(Object.keys(customFields).length === 0 ? {} : { customFields }),
    ...(addresses.length === 0
      ? {}
      : {
          addresses: Object.fromEntries(
            addresses.map(({ type, body }) => [type, body]),
          ),
        }),
  };
}

/** `addresses.<type>.<line>` in a server error → the form's binding. */
const ADDRESS_BINDING: Record<string, string> = {
  "addresses.home.line1": "addressLine1",
  "addresses.home.line2": "addressLine2",
  "addresses.home.city": "addressCity",
  "addresses.home.state": "addressState",
  "addresses.home.postalCode": "addressPostalCode",
  "addresses.home.country": "addressCountry",
  "addresses.mailing.line1": "mailingLine1",
  "addresses.mailing.line2": "mailingLine2",
  "addresses.mailing.city": "mailingCity",
  "addresses.mailing.state": "mailingRegion",
  "addresses.mailing.postalCode": "mailingPostalCode",
  "addresses.mailing.country": "mailingCountry",
};

/** A failed save as form errors — keyed by field where the server named
 *  one, otherwise a form-level message. */
export function employeeFormErrors(
  error: unknown,
  descriptor: FormDescriptor,
): Record<string, string> {
  if (!(error instanceof ApiError) || fieldIssues(error).length === 0)
    return { __form: friendlyError(error) };
  return studioFieldErrors(
    new ApiError({
      code: error.code,
      message: error.message,
      status: error.status,
      requestId: error.requestId,
      details: fieldIssues(error).map((issue) => ({
        ...issue,
        path: ADDRESS_BINDING[issue.path] ?? issue.path,
      })),
    }),
    descriptor,
  );
}

function fieldOf(
  descriptor: FormDescriptor,
  key: string,
): FormFieldDescriptor | undefined {
  return descriptor.sections
    .flatMap((section) => section.fields)
    .find((field) => field.key === key);
}

const HOME_BINDING = /^address[A-Z]/;
const MAILING_BINDING = /^mailing[A-Z]/;

/** The field's label for the conflict dialog. Address lines carry the same
 *  label in both address sections, so they also name the section. */
export function employeeFieldLabel(
  descriptor: FormDescriptor,
  key: string,
): string {
  const field = fieldOf(descriptor, key);
  if (field === undefined) return key;
  const { bindingRef, label } = field;
  if (!HOME_BINDING.test(bindingRef) && !MAILING_BINDING.test(bindingRef))
    return label;
  const section = descriptor.sections.find((row) => row.fields.includes(field));
  return section === undefined ? label : `${section.title}: ${label}`;
}

/** Select and reference fields store a key — show the option it names. */
export function employeeOptionLabel(
  descriptor: FormDescriptor,
  key: string,
  value: unknown,
): string | undefined {
  const field = fieldOf(descriptor, key);
  const configured = (field?.config as { options?: unknown } | null | undefined)
    ?.options;
  const options = (
    Array.isArray(configured) ? configured : (field?.options ?? [])
  ) as readonly { key?: string; value?: string; label?: string }[];
  const labelOf = (item: unknown) =>
    options.find((option) => (option.key ?? option.value) === item)?.label;
  if (!Array.isArray(value)) return labelOf(value);
  return value.length === 0 || options.length === 0
    ? undefined
    : value.map((item) => labelOf(item) ?? String(item)).join(", ");
}
