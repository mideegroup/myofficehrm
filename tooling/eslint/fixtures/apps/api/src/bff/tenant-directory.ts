// VIOLATION (symbol ban, P1-T2) — bff → shared is an allowed element
// edge; only the importNames ban keeps the resolution internals out of
// the thin BFF layer.
import { TENANT_DIRECTORY } from "../shared/tenancy/tenant-directory.js";

export const dir = TENANT_DIRECTORY;
