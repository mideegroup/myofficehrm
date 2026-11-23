import type { OnApplicationShutdown } from "@nestjs/common";
import { Injectable } from "@nestjs/common";

import { closeRuntimePools } from "./runtime-pool.js";

/**
 * Returns pooled connections on shutdown — `enableShutdownHooks` in
 * main.ts drives `onApplicationShutdown`. Pg.Pool holds sockets open
 * past the Nest teardown without this.
 */
@Injectable()
export class RuntimePoolLifecycle implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await closeRuntimePools();
  }
}
