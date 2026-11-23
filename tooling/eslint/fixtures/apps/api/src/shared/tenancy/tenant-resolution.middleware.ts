// TARGET — the resolution middleware (P1-T2). Importable at the api
// composition root only (consumer.apply in app.module) — domain code
// must never apply or re-resolve.
export class TenantResolutionMiddleware {}
