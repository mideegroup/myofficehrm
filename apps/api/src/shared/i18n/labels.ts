/**
 * Server-owned label resources for the studio host-form seam
 * (P4-T11/D-P3-5, `02` §8). This is resource machinery, not bespoke
 * entity schema: tenants override locale-keyed label resources through
 * TenantSetting `studio.labels`; only the English resource ships by
 * default. The fallback order is load-bearing and intentionally tiny:
 *
 *   tenant override → exact locale resource → default bundle
 */

import { DEFAULT_FORMS } from "@myofficehrm/studio-schemas";

export type LabelResource = Readonly<Record<string, string>>;
export type TenantLabelOverrides = Readonly<
  Record<string, Readonly<Record<string, string>>>
>;

export const STUDIO_LABELS_SETTING_KEY = "studio.labels" as const;

const ADDRESS_LABEL_KEYS: Readonly<Record<string, string>> = {
  addressLine1: "employee.address.line1",
  addressLine2: "employee.address.line2",
  addressCity: "employee.address.city",
  addressState: "employee.address.state",
  addressPostalCode: "employee.address.postalCode",
  addressCountry: "employee.address.country",
} as const;

/** Stable resource key for a builtin host binding. Address labels use the
 *  hierarchical domain vocabulary D-P3-5 names; other employee bindings use
 *  the flat canonical convention. Custom-field labels stay field-definition
 *  data and deliberately do not enter this bundle. */
export function labelKeyForBinding(bindingRef: string): string {
  return ADDRESS_LABEL_KEYS[bindingRef] ?? `employee.${bindingRef}`;
}

function canonicalEntries(): readonly (readonly [string, string])[] {
  return DEFAULT_FORMS.employee.sections.flatMap((section) =>
    section.fields.map(
      (field) => [labelKeyForBinding(field.bindingRef), field.label] as const,
    ),
  );
}

/** Canonical labels the host owns before localization. Deriving the bundle
 *  from the canonical form keeps new builtin bindings inside the seam instead
 *  of growing a parallel English copy that can drift. */
export const DEFAULT_LABEL_BUNDLE: LabelResource = Object.freeze(
  Object.fromEntries(canonicalEntries()),
);

/** The shipped locale bundle. Additional locale bundles are deliberately
 *  out of scope for P4-T11; the resource chain accepts them without a
 *  shape change when a translation program authors them. */
export const EN_LABEL_RESOURCE: LabelResource = {
  ...DEFAULT_LABEL_BUNDLE,
} as const;

export const LOCALE_LABEL_RESOURCES: Readonly<Record<string, LabelResource>> = {
  en: EN_LABEL_RESOURCE,
} as const;

export type LabelResolutionSource = "tenant" | "locale" | "default";

export interface LabelResolution {
  value: string;
  source: LabelResolutionSource;
}

export function resolveLabel(
  key: string,
  options: {
    locale?: string | undefined;
    tenantOverrides?: TenantLabelOverrides | undefined;
    localeResources?: Readonly<Record<string, LabelResource>> | undefined;
    defaultBundle?: LabelResource | undefined;
  } = {},
): LabelResolution | undefined {
  const locale = options.locale ?? "en";
  const tenant = options.tenantOverrides?.[locale]?.[key];
  if (typeof tenant === "string" && tenant.trim().length > 0) {
    return { value: tenant, source: "tenant" };
  }
  const localeResources = options.localeResources ?? LOCALE_LABEL_RESOURCES;
  const localized = localeResources[locale]?.[key];
  if (typeof localized === "string" && localized.length > 0) {
    return { value: localized, source: "locale" };
  }
  const fallback = (options.defaultBundle ?? DEFAULT_LABEL_BUNDLE)[key];
  return fallback === undefined
    ? undefined
    : { value: fallback, source: "default" };
}

/** Parses the TenantSetting JSON conservatively. Malformed/non-object
 *  values contribute no overrides — a dangling setting degrades to the
 *  resource chain rather than breaking every form render. */
export function parseTenantLabelOverrides(
  value: unknown,
): TenantLabelOverrides {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, Record<string, string>> = {};
  for (const [locale, labels] of Object.entries(value)) {
    if (typeof labels !== "object" || labels === null || Array.isArray(labels))
      continue;
    const localeOut: Record<string, string> = {};
    for (const [key, label] of Object.entries(labels)) {
      if (typeof label === "string" && label.trim().length > 0)
        localeOut[key] = label;
    }
    if (Object.keys(localeOut).length > 0) out[locale] = localeOut;
  }
  return out;
}
