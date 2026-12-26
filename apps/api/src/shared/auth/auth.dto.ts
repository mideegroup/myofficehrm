import { z } from "zod";

import { isValidEmailAddress } from "@myofficehrm/contracts";

import { validationFailed } from "./errors.js";

/**
 * Lives in `shared/` because both the catalog Account surface
 * (`catalog/accounts` — login, MFA, reset, select-tenant, invite accept)
 * and the tenant-side surface (`platform/auth` — invite issue, sessions,
 * security policy) validate through it; `catalog/` cannot import
 * `platform/`.
 */

/**
 * Auth request DTOs — zod-validated at the controller edge (the api
 * already ships zod). `parseBody` maps issues to the canon
 * `VALIDATION_FAILED` envelope; handlers only see the typed output.
 */
export const loginBody = z.object({
  email: z.string().min(3).max(320),
  password: z.string().min(1).max(256),
  deviceInfo: z.string().max(200).optional(),
  // Explicit BFF/mobile opt-in (review S4, spec 13 §4): "body" keeps
  // the refresh credential in the response body and no refresh cookie
  // is set. Absent → the cookie flow, which never returns the body
  // credential. A presented `mohr_refresh` cookie always forces the
  // cookie flow — the flag cannot smuggle the credential out on a
  // cookie-carrying request.
  tokenTransport: z.literal("body").optional(),
});

export const refreshBody = z.object({
  // BFF/mobile path — the web path reads the httpOnly cookie when the
  // body field is absent; when the cookie IS present it wins (S4).
  refreshToken: z.string().min(1).optional(),
});

export const logoutBody = z.object({
  refreshToken: z.string().min(1).optional(),
});

export const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: z.string().min(1).max(256),
});

export const passwordResetRequestBody = z.object({
  email: z.string().min(3).max(320),
});

export const passwordResetBody = z.object({
  token: z.string().min(1).max(512),
  newPassword: z.string().min(1).max(256),
});

export const inviteBody = z.object({
  email: z.string().min(3).max(320),
  displayName: z.string().min(1).max(200),
});

/**
 * Invite accept (adr/0008): a signed-in caller (platform bearer) sends
 * only the token — the current Account is linked. A new person also
 * sends the password (+ display name) for the Account the token's
 * verified address creates.
 */
export const inviteAcceptBody = z.object({
  token: z.string().min(1).max(512),
  password: z.string().min(1).max(256).optional(),
  displayName: z.string().min(1).max(200).optional(),
});

export const selectTenantBody = z.object({
  tenantId: z.string().uuid(),
  tenantSessionId: z.string().uuid().optional(),
});

/**
 * Default-tenant pin — compared against membership rows in JavaScript, so
 * the UUID spelling is canonicalized before service validation (unlike
 * select-tenant's SQL value comparison, mixed case would falsely fail).
 */
export const setDefaultTenantBody = z.object({
  tenantId: z
    .string()
    .uuid()
    .transform((v) => v.toLowerCase()),
});

export const mfaStepUpBody = z
  .object({
    challenge: z.string().min(1).max(4096),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().min(1).max(64).optional(),
  })
  .refine((v) => v.code !== undefined || v.recoveryCode !== undefined, {
    message: "code or recoveryCode is required",
  });

export const mfaDisableBody = z.object({
  password: z.string().min(1).max(256),
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  recoveryCode: z.string().min(1).max(64).optional(),
});

export const securityPolicyPatchBody = z
  .object({
    requireMfa: z.boolean(),
    allowedMfaMethods: z.array(z.literal("totp")).max(1),
    sessionIdleMinutes: z
      .number()
      .int()
      .positive()
      .max(24 * 60),
    sessionAbsoluteMinutes: z
      .number()
      .int()
      .positive()
      .max(30 * 24 * 60),
    ssoEnforced: z.boolean(),
    minPasswordLength: z.number().int().min(8).max(256),
    requiredPasswordClasses: z.number().int().min(0).max(15),
    maxPasswordAgeDays: z.number().int().positive().max(3650).nullable(),
  })
  .partial();

export const emailVerifyBody = z.object({
  token: z.string().min(1).max(512),
});

const reAuthenticationFields = {
  password: z.string().min(1).max(256),
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
  recoveryCode: z.string().min(1).max(64).optional(),
} as const;

/** Primary-email change request — password re-auth plus a second factor
 *  when the Account is MFA-enrolled (enforced service-side). */
export const emailChangeRequestBody = z.object({
  // isValidEmailAddress — a malformed NEW address would move sign-in and
  // future resets to a mailbox that can never receive mail.
  newEmail: z
    .string()
    .min(3)
    .max(320)
    .refine(isValidEmailAddress, { message: "invalid email address" }),
  ...reAuthenticationFields,
});

export const emailChangeConfirmBody = z.object({
  token: z.string().min(1).max(512),
});

/** Recovery-email add/replace — the row starts unverified and receives
 *  the ordinary emailVerify token. */
export const recoveryEmailAddBody = z.object({
  // Same syntax gate — a malformed replacement would destroy a working
  // verified recovery row in favour of an undeliverable one.
  email: z
    .string()
    .min(3)
    .max(320)
    .refine(isValidEmailAddress, { message: "invalid email address" }),
  ...reAuthenticationFields,
});

export const recoveryEmailRemoveBody = z.object(reAuthenticationFields);

export const mfaVerifyBody = z
  .object({
    challenge: z.string().min(1).max(4096),
    code: z
      .string()
      .regex(/^\d{6}$/)
      .optional(),
    recoveryCode: z.string().min(1).max(64).optional(),
    // Same opt-in as loginBody.tokenTransport (S4).
    tokenTransport: z.literal("body").optional(),
  })
  .refine((v) => v.code !== undefined || v.recoveryCode !== undefined, {
    message: "code or recoveryCode is required",
  });

export const mfaConfirmBody = z.object({
  code: z.string().regex(/^\d{6}$/),
});

export type LoginBody = z.infer<typeof loginBody>;
export type RefreshBody = z.infer<typeof refreshBody>;
export type ChangePasswordBody = z.infer<typeof changePasswordBody>;
export type PasswordResetRequestBody = z.infer<typeof passwordResetRequestBody>;
export type PasswordResetBody = z.infer<typeof passwordResetBody>;
export type InviteBody = z.infer<typeof inviteBody>;
export type InviteAcceptBody = z.infer<typeof inviteAcceptBody>;
export type EmailVerifyBody = z.infer<typeof emailVerifyBody>;
export type EmailChangeRequestBody = z.infer<typeof emailChangeRequestBody>;
export type EmailChangeConfirmBody = z.infer<typeof emailChangeConfirmBody>;
export type RecoveryEmailAddBody = z.infer<typeof recoveryEmailAddBody>;
export type RecoveryEmailRemoveBody = z.infer<typeof recoveryEmailRemoveBody>;
export type MfaVerifyBody = z.infer<typeof mfaVerifyBody>;
export type MfaConfirmBody = z.infer<typeof mfaConfirmBody>;
export type SelectTenantBody = z.infer<typeof selectTenantBody>;
export type SetDefaultTenantBody = z.infer<typeof setDefaultTenantBody>;
export type MfaStepUpBody = z.infer<typeof mfaStepUpBody>;

/** Body validation → canon `VALIDATION_FAILED` (spec 13 §5). */
export function parseBody<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationFailed(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}
