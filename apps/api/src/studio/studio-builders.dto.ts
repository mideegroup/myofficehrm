import z from "zod";

import type { ExpectedRowversion } from "@myofficehrm/contracts";
import {
  menuBadgeSchema,
  permissionKeySchema,
} from "@myofficehrm/studio-schemas";

/** `02` §10.1 — the `ExpectedRowversion` mixin for the menus surface's
 *  writes. Optional until menus make the precondition mandatory
 *  (per-surface rollout). */
const expectedRowversionShape = {
  expectedRowversion: z.number().int().positive().optional(),
} satisfies Record<keyof ExpectedRowversion, z.ZodType>;

const keySchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{0,63}$/, "must be lowercase kebab-case");

const lifecycleViewSchema = z
  .enum(["active", "archived", "purged", "all"])
  .optional()
  .default("active");

const lifecycleStatusSchema = z
  .enum(["draft", "published", "superseded", "suspended"])
  .optional();

const listQuerySchema = z.strictObject({
  key: keySchema.optional(),
  view: lifecycleViewSchema,
  status: lifecycleStatusSchema,
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  cursor: z.string().uuid().optional(),
});

const createListQuerySchema = (target: "main-nav" | "home") =>
  listQuerySchema.extend({
    key: z.literal(target).optional(),
  });

export const listMenusQuerySchema = listQuerySchema;
export const listDashboardsQuerySchema = createListQuerySchema("home");
export const listThemesQuerySchema = listQuerySchema;

export const createMenuBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
});
export const renameMenuBodySchema = createMenuBodySchema.extend(
  expectedRowversionShape,
);
export const menuVisibilityBodySchema = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(),
  ...expectedRowversionShape,
});
/** Publish/unpublish/archive — transitions with no other input. */
export const menuTransitionBodySchema = z.strictObject(expectedRowversionShape);
/** Cancel-edit. `expectedVisibility` — sent by a caller who discards
 *  without the record lock because the menu is archived (config-engine
 *  §7.5): refused once the menu has been restored. */
export const menuCancelEditBodySchema = z.strictObject({
  ...expectedRowversionShape,
  expectedVisibility: z.literal("archived").optional(),
});
export const menuPurgeBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(2000),
  name: z.string().trim().min(1).max(200).optional(),
  ...expectedRowversionShape,
});
export const createDashboardBodySchema = z.strictObject({
  key: z.literal("home"),
});
export const reviseBodySchema = z.strictObject({});
export const purgeBodySchema = z.strictObject({
  reason: z.string().trim().min(1).max(2000),
  name: z.string().trim().min(1).max(200).optional(),
});

export const menuItemInputSchema = z.strictObject({
  key: keySchema,
  label: z.string().trim().min(1).max(200),
  icon: z.string().trim().min(1).max(64).optional(),
  position: z.number().int(),
  parentKey: keySchema.nullable().optional(),
  routeId: z.string().trim().min(1).max(64).nullable().optional(),
  badge: menuBadgeSchema.nullable().optional(),
  requiredPermission: permissionKeySchema.nullable().optional(),
  requiredModule: z.string().trim().min(1).max(64).nullable().optional(),
});

export const validateMenuBodySchema = z.strictObject({
  items: z.array(menuItemInputSchema),
});
export const patchMenuBodySchema = validateMenuBodySchema.extend(
  expectedRowversionShape,
);

const gridPositionSchema = z.strictObject({
  x: z.number().int(),
  y: z.number().int(),
  w: z.number().int(),
  h: z.number().int(),
});

export const dashboardWidgetInputSchema = z.strictObject({
  key: keySchema,
  componentId: z.string().trim().min(1).max(64),
  position: gridPositionSchema,
  title: z.string().trim().min(1).max(200).nullable().optional(),
  dataConfig: z.unknown().nullable().optional(),
  requiredPermission: permissionKeySchema.nullable().optional(),
  requiredModule: z.string().trim().min(1).max(64).nullable().optional(),
});

export const patchDashboardBodySchema = z.strictObject({
  widgets: z.array(dashboardWidgetInputSchema),
});
export const validateDashboardBodySchema = patchDashboardBodySchema.extend({
  key: z.literal("home"),
});

export const themeContentSchema = z.strictObject({
  scheme: z.string().trim().min(1).max(64),
  modeDefault: z.enum(["light", "dark", "system"]),
  tokens: z.record(z.string(), z.string()).optional().default({}),
});

export const createThemeBodySchema = themeContentSchema.extend({
  key: keySchema,
});
export const patchThemeBodySchema = themeContentSchema;
export const validateThemeBodySchema = themeContentSchema.extend({
  key: keySchema,
});

export type ListBuildersQuery = z.infer<typeof listQuerySchema>;
export type CreateMenuBody = z.infer<typeof createMenuBodySchema>;
export type RenameMenuBody = z.infer<typeof renameMenuBodySchema>;
export type MenuVisibilityBody = z.infer<typeof menuVisibilityBodySchema>;
export type CreateDashboardBody = z.infer<typeof createDashboardBodySchema>;
export type MenuItemInput = z.infer<typeof menuItemInputSchema>;
export type PatchMenuBody = z.infer<typeof patchMenuBodySchema>;
export type ValidateMenuBody = z.infer<typeof validateMenuBodySchema>;
export type DashboardWidgetInput = z.infer<typeof dashboardWidgetInputSchema>;
export type PatchDashboardBody = z.infer<typeof patchDashboardBodySchema>;
export type ValidateDashboardBody = z.infer<typeof validateDashboardBodySchema>;
export type ThemeContentInput = z.infer<typeof themeContentSchema>;
export type CreateThemeBody = z.infer<typeof createThemeBodySchema>;
export type ValidateThemeBody = z.infer<typeof validateThemeBodySchema>;
