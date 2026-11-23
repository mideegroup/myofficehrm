// VIOLATION (symbol ban, P1-T2) — the platform executor name must not
// reach business code; the matrix default-deny on payroll → catalog
// fires too, and both are asserted.
import { PLATFORM_EXECUTOR } from "../catalog/platform-executor.js";

export const exec = PLATFORM_EXECUTOR;
