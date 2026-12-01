import { Injectable } from "@nestjs/common";

import type { BusinessTx } from "../db/tenant-executor.js";

export type FileObjectReferenceCount = {
  entity: string;
  count: number;
};

export type FileObjectReferenceProbe = (
  tx: BusinessTx,
  fileObjectId: string,
) => Promise<FileObjectReferenceCount[]>;

/** Cross-domain file-reference contract. Documents own the FileObject row but
 * cannot query domain tables directly; each domain that stores a file reference
 * registers a probe here, and document hard delete evaluates the aggregate
 * through this owner-supplied contract. */
@Injectable()
export class FileObjectReferenceRegistry {
  private readonly probes: FileObjectReferenceProbe[] = [];

  register(probe: FileObjectReferenceProbe): void {
    this.probes.push(probe);
  }

  async references(
    tx: BusinessTx,
    fileObjectId: string,
  ): Promise<FileObjectReferenceCount[]> {
    const references: FileObjectReferenceCount[] = [];
    for (const probe of this.probes) {
      references.push(...(await probe(tx, fileObjectId)));
    }
    return references;
  }
}
