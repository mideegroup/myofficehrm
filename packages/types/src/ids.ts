/**
 * Branded entity ids — compile-time nominal types over `string`.
 *
 * A `TenantId` is a `string` at runtime (UUID v4) but is not assignable to
 * or from other id types: `UserId → TenantId` fails typecheck. Value
 * validation (UUID shape, foreign-key existence) is a schema-layer concern
 * — packages/contracts / apps/api — this package carries no zod or
 * runtime-schema dependency by design (P0-T10).
 */

/**
 * Compile-time brand carrier — intersects a primitive into a nominal type
 * with zero runtime footprint. The `__brand` field never exists on real
 * values; it only steers assignability.
 */
export type Brand<Name extends string> = { readonly __brand: Name };

declare const crypto: {
  randomUUID(): string;
};

/** Cryptographically-random UUID v4 (Web Crypto — Node ≥ 20 + browsers). */
function uuid(): string {
  return crypto.randomUUID();
}

export type TenantId = string & Brand<"TenantId">;
export const newTenantId = (): TenantId => uuid() as TenantId;

export type UserId = string & Brand<"UserId">;
export const newUserId = (): UserId => uuid() as UserId;

export type SessionId = string & Brand<"SessionId">;
export const newSessionId = (): SessionId => uuid() as SessionId;

export type RoleId = string & Brand<"RoleId">;
export const newRoleId = (): RoleId => uuid() as RoleId;

export type EmployeeId = string & Brand<"EmployeeId">;
export const newEmployeeId = (): EmployeeId => uuid() as EmployeeId;

export type LegalEntityId = string & Brand<"LegalEntityId">;
export const newLegalEntityId = (): LegalEntityId => uuid() as LegalEntityId;

export type DepartmentId = string & Brand<"DepartmentId">;
export const newDepartmentId = (): DepartmentId => uuid() as DepartmentId;

export type PositionId = string & Brand<"PositionId">;
export const newPositionId = (): PositionId => uuid() as PositionId;

export type GradeId = string & Brand<"GradeId">;
export const newGradeId = (): GradeId => uuid() as GradeId;

export type CostCenterId = string & Brand<"CostCenterId">;
export const newCostCenterId = (): CostCenterId => uuid() as CostCenterId;

export type LocationId = string & Brand<"LocationId">;
export const newLocationId = (): LocationId => uuid() as LocationId;

export type EmploymentId = string & Brand<"EmploymentId">;
export const newEmploymentId = (): EmploymentId => uuid() as EmploymentId;

export type LeaveTypeId = string & Brand<"LeaveTypeId">;
export const newLeaveTypeId = (): LeaveTypeId => uuid() as LeaveTypeId;

export type LeavePolicyId = string & Brand<"LeavePolicyId">;
export const newLeavePolicyId = (): LeavePolicyId => uuid() as LeavePolicyId;

export type LeaveRequestId = string & Brand<"LeaveRequestId">;
export const newLeaveRequestId = (): LeaveRequestId => uuid() as LeaveRequestId;

export type PayComponentId = string & Brand<"PayComponentId">;
export const newPayComponentId = (): PayComponentId => uuid() as PayComponentId;

export type PayRunId = string & Brand<"PayRunId">;
export const newPayRunId = (): PayRunId => uuid() as PayRunId;

export type PayslipId = string & Brand<"PayslipId">;
export const newPayslipId = (): PayslipId => uuid() as PayslipId;
