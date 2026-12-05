import { z } from "zod";

/** Report REST wire mapping (workflow-reporting §15). The definition detail
 *  exposes the parentless family shape — the logical definition summary plus
 *  every version row with its portable content assembled; executions carry
 *  the async-lifecycle truth (never the artifact's internal file linkage). */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const uuidParam = uuid;

/** §15.1 — the query contract is the published definition; the body carries
 *  pagination ONLY. Filter/value overrides are the deferred runtime-parameter
 *  scope and the strict object rejects them as canon validation failures. */
export const reportQueryBodySchema = z.strictObject({
  cursor: z.string().optional(),
  pageSize: z.coerce.number().int().positive().max(500).optional(),
});

export function isoDate(value: Date | null | undefined): string | null {
  return value?.toISOString() ?? null;
}

export function executionWire(row: {
  id: string;
  reportDefinitionId: string;
  reportVersion: number;
  requestedBy: string | null;
  format: string;
  status: string;
  rowCount: number | null;
  byteSize: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  idempotencyKey: string | null;
  createdAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
}) {
  return {
    id: row.id,
    reportDefinitionId: row.reportDefinitionId,
    reportVersion: row.reportVersion,
    requestedBy: row.requestedBy,
    format: row.format,
    status: row.status,
    rowCount: row.rowCount,
    byteSize: row.byteSize,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    idempotencyKey: row.idempotencyKey,
    createdAt: row.createdAt.toISOString(),
    startedAt: isoDate(row.startedAt),
    completedAt: isoDate(row.completedAt),
  };
}

export function definitionSummaryWire(row: {
  id: string;
  key: string;
  name: string;
  description: string | null;
  dataSource: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
  latestVersion: number;
  draftVersion: unknown;
  publishedVersion: unknown;
}) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: isoDate(row.deletedAt),
    purgedAt: isoDate(row.purgedAt),
  };
}

export function definitionDetailWire(detail: {
  definition: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    dataSource: string;
    createdAt: Date;
    updatedAt: Date;
    createdBy: string | null;
    deletedAt: Date | null;
    purgedAt: Date | null;
    latestVersion: number;
  };
  versions: Array<{
    id: string;
    version: number;
    status: string;
    schemaVersion: number;
    name: string;
    description: string | null;
    dataSource: string;
    publishedAt: Date | null;
    publishedBy: string | null;
    createdAt: Date;
    updatedAt: Date;
    createdBy: string | null;
    deletedAt: Date | null;
    purgedAt: Date | null;
    content: unknown;
  }>;
}) {
  const definition = detail.definition;
  return {
    definition: {
      id: definition.id,
      key: definition.key,
      name: definition.name,
      description: definition.description,
      dataSource: definition.dataSource,
      createdAt: definition.createdAt.toISOString(),
      updatedAt: definition.updatedAt.toISOString(),
      createdBy: definition.createdBy,
      deletedAt: isoDate(definition.deletedAt),
      purgedAt: isoDate(definition.purgedAt),
      latestVersion: definition.latestVersion,
    },
    versions: detail.versions.map((version) => ({
      id: version.id,
      version: version.version,
      status: version.status,
      schemaVersion: version.schemaVersion,
      name: version.name,
      description: version.description,
      dataSource: version.dataSource,
      publishedAt: isoDate(version.publishedAt),
      publishedBy: version.publishedBy,
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
      createdBy: version.createdBy,
      deletedAt: isoDate(version.deletedAt),
      purgedAt: isoDate(version.purgedAt),
      content: version.content,
    })),
  };
}
