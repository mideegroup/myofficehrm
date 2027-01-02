import { Inject, Injectable } from "@nestjs/common";

import type {
  LookupDataReader,
  LookupDataValidationFailure,
  LookupDataValidationResult,
  LookupDataValueView,
} from "@myofficehrm/sdk";
import type {
  LookupDataChildOptionsResult,
  LookupDataLifecycleState,
  LookupDataOption,
  LookupDataOptionsResult,
} from "@myofficehrm/contracts";

import type { BusinessTx } from "../db/tenant-executor.js";

import {
  LookupDataRepository,
  type LookupDataValueWithList,
} from "./lookup-data.repository.js";

/** DI token for the tenant-bound SDK implementation. The class remains
 *  usable inside core composition; external-module injection is D22 host
 *  work, but consumers already bind against the published interface. */
export const LOOKUP_DATA_READER = "LOOKUP_DATA_READER" as const;

/** Unknown list in the current tenant — a data absence, not a Nest error.
 *  The REST controller translates it to the wire 404. */
export class LookupDataListNotFoundError extends Error {
  constructor(readonly listCode: string) {
    super(`Lookup data list not found: ${listCode}`);
    this.name = "LookupDataListNotFoundError";
  }
}

const UUID_SHAPE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const isUuid = (value: string): boolean => UUID_SHAPE.test(value);

const toOption = (row: {
  id: string;
  label: string;
  position: number | null;
}): LookupDataOption => {
  /* Selectable rows are active/non-archived, and the administration writer's
   * dense-rank invariant gives every such row a position. Null here means
   * owner-tier data corruption, not a runtime ordering mode. */
  if (row.position === null) {
    throw new Error("active lookup data value position invariant broken");
  }
  return {
    id: row.id,
    label: row.label,
    position: row.position,
  };
};

/**
 * Core implementation of `packages/sdk`'s framework-independent
 * LookupDataReader (`02` §14.1). It is tenant-bound by the ambient
 * TenantContext + RLS transaction — the interface intentionally has no
 * tenant id, query builder, table type, transaction object, or executor.
 *
 * This service centralizes label/lifecycle interpretation only. It does
 * not decide whether a caller may see or write any consuming business
 * field; consuming modules keep that authorization.
 */
@Injectable()
export class LookupDataReaderService implements LookupDataReader {
  constructor(
    @Inject(LookupDataRepository)
    private readonly repo: LookupDataRepository,
  ) {}

  private state(row: { active: boolean; deletedAt: Date | null }) {
    return this.repo.lifecycleState(row);
  }

  private selectable(pair: LookupDataValueWithList): boolean {
    return (
      this.state(pair.list) === "active" && this.state(pair.value) === "active"
    );
  }

  private async listOrThrow(tx: BusinessTx, code: string) {
    const list = await this.repo.findListByCode(tx, code);
    if (list === undefined) throw new LookupDataListNotFoundError(code);
    return list;
  }

  async getOptions(listCode: string): Promise<LookupDataOptionsResult> {
    return this.repo.withTx(async (tx) => {
      const list = await this.listOrThrow(tx, listCode);
      const listState = this.state(list);
      const selectable = listState === "active";
      const rows = selectable
        ? await this.repo.listSelectableValues(tx, list.id)
        : [];
      return {
        listCode: list.code,
        listState,
        selectable,
        items: rows.map(toOption),
      };
    });
  }

  async getChildOptions(
    parentListCode: string,
  ): Promise<LookupDataChildOptionsResult> {
    return this.repo.withTx(async (tx) => {
      const parent = await this.listOrThrow(tx, parentListCode);
      const parentListState = this.state(parent);
      if (parent.childCode === null) {
        return {
          parentListCode: parent.code,
          parentListState,
          childListCode: null,
          childListState: null,
          selectable: false,
          items: [],
        };
      }
      const child = await this.repo.findListByCode(tx, parent.childCode);
      if (child === undefined) {
        /* `child_code` is service-validated and rows have no runtime
         * physical delete. Reaching this branch means owner-tier data
         * corruption; fail loudly rather than inventing a lifecycle state. */
        throw new Error(
          `lookup data child list invariant broken: ${parent.childCode}`,
        );
      }
      const childListState = this.state(child);
      const selectable =
        parentListState === "active" && childListState === "active";
      const rows = selectable
        ? await this.repo.listSelectableValues(tx, child.id)
        : [];
      return {
        parentListCode: parent.code,
        parentListState,
        childListCode: child.code,
        childListState,
        selectable,
        items: rows.map(toOption),
      };
    });
  }

  async validateSelectableValues(
    listCode: string,
    ids: readonly string[],
  ): Promise<LookupDataValidationResult> {
    return this.repo.withTx(async (tx) => {
      const list = await this.listOrThrow(tx, listCode);
      const lookupIds = [
        ...new Set(
          ids.filter((id) => isUuid(id)).map((id) => id.toLowerCase()),
        ),
      ];
      const rows = await this.repo.findValuesWithListsByIds(tx, lookupIds);
      const byId = new Map(rows.map((row) => [row.value.id, row]));
      const failures: LookupDataValidationFailure[] = [];
      for (const id of ids) {
        if (!isUuid(id)) {
          failures.push({ id, reason: "malformed" });
          continue;
        }
        const row = byId.get(id.toLowerCase());
        if (row === undefined) {
          failures.push({ id, reason: "missing" });
          continue;
        }
        if (row.value.listId !== list.id) {
          failures.push({ id, reason: "wrong-list" });
          continue;
        }
        if (!this.selectable(row)) {
          failures.push({ id, reason: "not-selectable" });
        }
      }
      return { valid: failures.length === 0, failures };
    });
  }

  async resolveValues(
    ids: readonly string[],
  ): Promise<readonly (LookupDataValueView | null)[]> {
    return this.repo.withTx(async (tx) => {
      const lookupIds = [
        ...new Set(
          ids.filter((id) => isUuid(id)).map((id) => id.toLowerCase()),
        ),
      ];
      const rows = await this.repo.findValuesWithListsByIds(tx, lookupIds);
      const byId = new Map(rows.map((row) => [row.value.id, row]));
      return ids.map((id) => {
        if (!isUuid(id)) return null;
        const row = byId.get(id.toLowerCase());
        if (row === undefined) return null;
        const listState: LookupDataLifecycleState = this.state(row.list);
        const valueState: LookupDataLifecycleState = this.state(row.value);
        return {
          id: row.value.id,
          listCode: row.list.code,
          label: row.value.label,
          position: row.value.position,
          listState,
          valueState,
          selectable: listState === "active" && valueState === "active",
        };
      });
    });
  }
}

export const lookupDataReaderProvider = {
  provide: LOOKUP_DATA_READER,
  useExisting: LookupDataReaderService,
};
