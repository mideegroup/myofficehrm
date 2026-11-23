// TARGET — the ambient tenant context (P1-T2). Importable everywhere
// business code runs — jobs re-establish via run(), repos via require().
export class TenantContext {
  run(_v, fn) {
    return fn();
  }
  require() {
    return {};
  }
}
export const TenantContextValue = {};
