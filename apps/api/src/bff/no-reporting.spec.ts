import "reflect-metadata";

import { describe, expect, it } from "vitest";

import { EssController } from "./ess.controller.js";
import { EssLeaveController } from "./ess-leave.controller.js";
import { EssMeController } from "./ess-me.controller.js";
import { EssNotificationsController } from "./ess-notifications.controller.js";

/**
 * workflow-reporting §15 / spec `13` §7's permanent exclusion — REPORTING
 * IS NOT ESS. The BFF is employee self-service; report execution carries
 * scoped/permissioned tenant data and lives exclusively on the platform
 * REST surface. This contract spec reflects over every mounted BFF
 * controller and pins the absence structurally: no route path mentions
 * reports and no handler name does either, so an accidental widening —
 * a well-meaning "ESS reports" route, a copy-pasted controller import —
 * fails here at unit speed instead of shipping an authorization shape
 * the spec names a non-goal. The capabilities key-set pin in
 * `bff.integration.spec.ts` covers the advertisement half (its exact
 * object equality fails on any added module key); this spec covers the
 * route half.
 */

const BFF_CONTROLLERS = [
  EssController,
  EssMeController,
  EssLeaveController,
  EssNotificationsController,
];

// Nest's metadata keys, inlined — `@nestjs/common/constants` is not a
// typed subpath in the package's exports, but the keys themselves are the
// stable strings the decorators write.
const PATH_METADATA = "path";
const METHOD_METADATA = "method";

function controllerRoutes(controller: object): string[] {
  const prefix =
    (Reflect.getMetadata(PATH_METADATA, controller) as string | undefined) ??
    "";
  const prototype = (controller as { prototype?: object }).prototype ?? {};
  const routes: string[] = [];
  for (const name of Object.getOwnPropertyNames(prototype)) {
    if (name === "constructor") continue;
    const handler = (prototype as Record<string, unknown>)[name];
    if (typeof handler !== "function") continue;
    const method = Reflect.getMetadata(METHOD_METADATA, handler) as
      number | undefined;
    if (method === undefined) continue;
    const path =
      (Reflect.getMetadata(PATH_METADATA, handler) as string | undefined) ?? "";
    routes.push(`${prefix}/${path}`.replace(/\/+/g, "/"));
  }
  return routes;
}

describe("spec 13 §7 — reporting never enters the ESS BFF", () => {
  it("no BFF controller mounts a reporting route", () => {
    for (const controller of BFF_CONTROLLERS) {
      const routes = controllerRoutes(controller);
      expect(routes.length).toBeGreaterThan(0);
      for (const route of routes) {
        expect(route.toLowerCase()).not.toContain("report");
      }
    }
  });

  it("no BFF controller exposes a report-named handler", () => {
    for (const controller of BFF_CONTROLLERS) {
      const prototype = (controller as { prototype?: object }).prototype ?? {};
      for (const name of Object.getOwnPropertyNames(prototype)) {
        expect(name.toLowerCase()).not.toContain("report");
      }
    }
  });
});
