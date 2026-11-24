import { z } from "zod";

/**
 * License-upload request body (P1-T6, spec 12 §4): the compact JWS the
 * vendor's issuance produced — bounded so a multi-MB blob never reaches
 * the verifier.
 */
export const licenseBody = z.object({
  token: z.string().min(1).max(16_384),
});

export type LicenseBody = z.output<typeof licenseBody>;
