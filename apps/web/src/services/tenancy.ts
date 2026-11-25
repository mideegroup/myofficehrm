import { api } from "./api";

/**
 * `GET /tenancy/context` — the authenticated tenant read the shell
 * consumes (P2-T1). The api resolved the tenant server-side
 * (`02` §4/adr/0004 — request → catalog row → context); the response
 * is real session data, never a browser-supplied value (`00` §3).
 *
 * The wire shape is defined here — it is not a `packages/contracts`
 * canon shape today. `name` is the catalog row's display name (the
 * shell's org label); `slug` is the tenant's addressing name
 * (`<slug>.<base>` SaaS addressing, host-map value). The plan line
 * stays client-invisible until `13` §1's `/bff/v1/me` lands in P2-T11
 * scope.
 */
export interface TenancyContextData {
  tenant: { id: string; slug?: string; name?: string; source: string };
  /** `business.users` rows visible under the tenant context — the
   *  endpoint's executor proof; the shell doesn't consume it. */
  userCount: number;
}

export const tenancyApi = {
  async context(): Promise<TenancyContextData> {
    const { data } = await api<TenancyContextData>("/tenancy/context");
    return data;
  },
};
