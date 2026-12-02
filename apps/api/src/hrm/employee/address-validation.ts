import { validationFailed } from "../../shared/auth/errors.js";
import type { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";

/** The four fields P4-T11 hardens for address writes. `line2` stays
 *  legitimately nullable; the other fields are required on the effective
 *  written row while reads continue to tolerate legacy NULLs. */
export interface AddressWriteShape {
  city?: string | null | undefined;
  state?: string | null | undefined;
  postalCode?: string | null | undefined;
  country?: string | null | undefined;
}

/**
 * Validates + normalizes the effective address row against the ISO-3166
 * value catalogs (D-P3-5). Codes are value refs — the lookup happens in
 * application code inside the tenant transaction and no FK is added.
 * The input object is normalized in place so every write path persists
 * the canonical upper-case ISO code shape.
 */
export async function validateAddressWriteShape(
  repo: EmployeeRepository,
  tx: BusinessTx,
  address: AddressWriteShape,
  path = "address",
): Promise<void> {
  const issues: { path: string; message: string }[] = [];
  const required: readonly (keyof AddressWriteShape)[] = [
    "city",
    "state",
    "postalCode",
    "country",
  ];
  for (const field of required) {
    const value = address[field];
    if (typeof value !== "string" || value.trim().length === 0) {
      issues.push({
        path: `${path}.${field}`,
        message: `${field} is required`,
      });
    }
  }
  if (issues.length > 0) throw validationFailed(issues);

  const country = address.country!.trim().toUpperCase();
  const stateInput = address.state!.trim();
  let state = stateInput;
  address.country = country;
  address.city = address.city!.trim();
  address.postalCode = address.postalCode!.trim();

  const countryRow = await repo.findIsoCountryByAlpha2(tx, country);
  if (countryRow === undefined) {
    issues.push({
      path: `${path}.country`,
      message: "country must be an ISO-3166-1 alpha-2 code",
    });
  } else if (await repo.hasIsoSubdivisions(tx, country)) {
    state = stateInput.toUpperCase();
    const subdivision = await repo.findIsoSubdivisionByCode(tx, country, state);
    if (subdivision === undefined) {
      issues.push({
        path: `${path}.state`,
        message: "state must be an ISO-3166-2 code for the selected country",
      });
    }
  }
  address.state = state;
  if (issues.length > 0) throw validationFailed(issues);
}
