// CONTROL — the composition root applies the resolution middleware
// (consumer.apply in app.module) — TenantResolutionMiddleware stays
// importable at src-root files while the resolver internals stay banned.
import { TenantResolutionMiddleware } from "./shared/tenancy/tenant-resolution.middleware.js";

export const mw = TenantResolutionMiddleware;
