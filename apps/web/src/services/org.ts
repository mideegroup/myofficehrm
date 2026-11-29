import type { LegalEntityDto, Page } from "../types/leave";
import { api } from "./api";

/**
 * `GET /org/legal-entities` — the eligibility grammar's
 * `legalEntityIds` picker source (`org:read`-gated; the admin leave
 * page degrades to manual id entry when the caller lacks it).
 */
export const orgApi = {
  async listLegalEntities(query?: {
    limit?: number;
  }): Promise<Page<LegalEntityDto>> {
    const limit = query?.limit ?? 200;
    const { data } = await api<Page<LegalEntityDto>>(
      `/org/legal-entities?limit=${limit}`,
    );
    return data;
  },
};
