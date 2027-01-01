import type {
  CreateLookupDataListBody,
  CreateLookupDataValueBody,
  LookupDataLifecycleBody,
  LookupDataList,
  LookupDataListPage,
  LookupDataModulesResult,
  LookupDataValue,
  LookupDataValuePage,
  PatchLookupDataListBody,
  PatchLookupDataValueBody,
} from "@myofficehrm/contracts";

import { api } from "./api";

interface Item<T> {
  item: T;
}

export interface LookupDataListFilters {
  state?: "active" | "inactive" | "archived" | undefined;
  search?: string | undefined;
  module?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export interface LookupDataValueFilters {
  state?: "active" | "inactive" | "archived" | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

function query(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") search.set(key, String(value));
  }
  return search.size === 0 ? "" : `?${search.toString()}`;
}

/** Central Lookup Data administration (`/admin/lookup-data`). Create
 *  callers pin one key per logical operation so an ambiguous browser
 *  retry replays instead of double-minting a configuration row. */
export const lookupDataApi = {
  async lists(
    filters: LookupDataListFilters = {},
  ): Promise<LookupDataListPage> {
    return (
      await api<LookupDataListPage>(
        `/lookup-data/lists${query({
          state: filters.state,
          search: filters.search,
          module: filters.module,
          cursor: filters.cursor,
          limit: filters.limit,
        })}`,
      )
    ).data;
  },
  async modules(): Promise<LookupDataModulesResult> {
    return (await api<LookupDataModulesResult>("/lookup-data/modules")).data;
  },
  async list(id: string): Promise<LookupDataList> {
    return (await api<Item<LookupDataList>>(`/lookup-data/lists/${id}`)).data
      .item;
  },
  async createList(
    input: CreateLookupDataListBody,
    idempotencyKey?: string,
  ): Promise<LookupDataList> {
    return (
      await api<Item<LookupDataList>>("/lookup-data/lists", {
        method: "POST",
        body: input,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      })
    ).data.item;
  },
  async patchList(
    id: string,
    input: PatchLookupDataListBody,
  ): Promise<LookupDataList> {
    return (
      await api<Item<LookupDataList>>(`/lookup-data/lists/${id}`, {
        method: "PATCH",
        body: input,
      })
    ).data.item;
  },
  async transitionList(
    id: string,
    action: "activate" | "deactivate" | "archive" | "restore",
    expectedRowversion: number,
  ): Promise<LookupDataList> {
    const body: LookupDataLifecycleBody = { expectedRowversion };
    return (
      await api<Item<LookupDataList>>(`/lookup-data/lists/${id}/${action}`, {
        method: "POST",
        body,
      })
    ).data.item;
  },

  async values(
    listId: string,
    filters: LookupDataValueFilters = {},
  ): Promise<LookupDataValuePage> {
    return (
      await api<LookupDataValuePage>(
        `/lookup-data/lists/${listId}/values${query({
          state: filters.state,
          search: filters.search,
          cursor: filters.cursor,
          limit: filters.limit,
        })}`,
      )
    ).data;
  },
  async value(id: string): Promise<LookupDataValue> {
    return (await api<Item<LookupDataValue>>(`/lookup-data/values/${id}`)).data
      .item;
  },
  async createValue(
    listId: string,
    input: CreateLookupDataValueBody,
    idempotencyKey?: string,
  ): Promise<LookupDataValue> {
    return (
      await api<Item<LookupDataValue>>(`/lookup-data/lists/${listId}/values`, {
        method: "POST",
        body: input,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      })
    ).data.item;
  },
  async patchValue(
    id: string,
    input: PatchLookupDataValueBody,
  ): Promise<LookupDataValue> {
    return (
      await api<Item<LookupDataValue>>(`/lookup-data/values/${id}`, {
        method: "PATCH",
        body: input,
      })
    ).data.item;
  },
  async transitionValue(
    id: string,
    action: "activate" | "deactivate" | "archive" | "restore",
    expectedRowversion: number,
  ): Promise<LookupDataValue> {
    const body: LookupDataLifecycleBody = { expectedRowversion };
    return (
      await api<Item<LookupDataValue>>(`/lookup-data/values/${id}/${action}`, {
        method: "POST",
        body,
      })
    ).data.item;
  },
};
