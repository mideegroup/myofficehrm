import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import { FileObjectReferenceRegistry } from "../shared/documents/file-object-references.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";

/** Studio-owned file-reference probes. Published theme logo tokens are the
 * studio tables' inbound FileObject references; registering the count here
 * keeps document deletion independent of studio table knowledge. */
@Injectable()
export class StudioFileObjectReferences implements OnModuleInit {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(FileObjectReferenceRegistry)
    private readonly registry: FileObjectReferenceRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register(async (tx, fileObjectId) => {
      const count = await this.repo.countPublishedThemeLogoReferences(
        tx,
        fileObjectId,
      );
      return count > 0 ? [{ entity: "themeToken", count }] : [];
    });
  }
}
