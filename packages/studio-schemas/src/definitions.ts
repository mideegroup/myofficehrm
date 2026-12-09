import { z } from "zod";

import { conditionOrLiteralBooleanSchema } from "./conditions.js";
import {
  constraintDateBoundSchema,
  constraintPatternSchema,
  DEFAULT_FILE_MAX_BYTES,
  fieldConfigSchemas,
  fieldTypeSchema,
  FILE_MIME_TYPES,
} from "./field-types.js";
import {
  customFieldKeySchema,
  definitionKeySchema,
  fieldAccessSchema,
  fieldGroupSchema,
  isoDateTimeSchema,
  permissionKeySchema,
  uuidSchema,
} from "./primitives.js";
import {
  BADGE_SOURCES,
  DASHBOARD_TARGETS,
  ESS_MODULES,
  FORM_TARGETS,
  ICON_SET,
  LAYOUTS,
  MENU_TARGETS,
  NAV_ROUTE_REGISTRY,
  PERMITTED_THEME_TOKENS,
  WIDGET_REGISTRY,
  schemeNameSchema,
} from "./registries.js";
import { reportDefinitionSchema } from "./report-definitions.js";
import { workflowVersionSchema } from "./workflow-definitions.js";

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().min(0);
const schemaVersionSchema = z.literal(1);
const auditShape = {
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  createdBy: uuidSchema.nullable().optional(),
  deletedAt: isoDateTimeSchema.nullable().optional(),
  purgedAt: isoDateTimeSchema.nullable().optional(),
} as const;

export const compositeStatusSchema = z.enum([
  "draft",
  "published",
  "superseded",
]);
export type CompositeStatus = z.infer<typeof compositeStatusSchema>;

export const compositeDefinitionSkeletonSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  key: definitionKeySchema,
  version: positiveInt,
  status: compositeStatusSchema,
  schemaVersion: schemaVersionSchema,
  publishedAt: isoDateTimeSchema.nullable().optional(),
  publishedBy: uuidSchema.nullable().optional(),
  ...auditShape,
});
export type CompositeDefinitionSkeleton = z.infer<
  typeof compositeDefinitionSkeletonSchema
>;

export const formTargetSchema = z.enum(FORM_TARGETS);
export const menuTargetSchema = z.enum(MENU_TARGETS);
export const dashboardTargetSchema = z.enum(DASHBOARD_TARGETS);
export const layoutSchema = z.enum(LAYOUTS);
export type LayoutSelection = z.infer<typeof layoutSchema>;

const configForType = (
  type: z.infer<typeof fieldTypeSchema>,
  config: unknown,
) => fieldConfigSchemas[type].safeParse(config).success;

export const customFieldDefinitionSchema = z
  .strictObject({
    tenantId: uuidSchema,
    id: uuidSchema,
    key: customFieldKeySchema,
    target: formTargetSchema,
    type: fieldTypeSchema,
    label: z.string().trim().min(1).max(200),
    helpText: z.string().max(1000).nullable().optional(),
    fieldGroup: fieldGroupSchema.nullable(),
    config: z.unknown(),
    active: z.boolean(),
    schemaVersion: schemaVersionSchema,
    ...auditShape,
  })
  .superRefine((definition, ctx) => {
    if (!configForType(definition.type, definition.config)) {
      ctx.addIssue({
        code: "custom",
        message: `config does not conform to ${definition.type}`,
        path: ["config"],
        params: { code: "bad-value-type" },
      });
    }
  });
export type CustomFieldDefinition = z.infer<typeof customFieldDefinitionSchema>;

export const constraintOperatorBagSchema = z.strictObject({
  required: z.boolean().optional(),
  minLength: nonNegativeInt.optional(),
  maxLength: positiveInt.optional(),
  min: z.union([z.number().finite(), z.string()]).optional(),
  max: z.union([z.number().finite(), z.string()]).optional(),
  minDate: constraintDateBoundSchema.optional(),
  maxDate: constraintDateBoundSchema.optional(),
  minItems: nonNegativeInt.optional(),
  maxItems: positiveInt.optional(),
  pattern: constraintPatternSchema.optional(),
  fileMime: z.array(z.enum(FILE_MIME_TYPES)).min(1).optional(),
  fileMaxBytes: positiveInt.max(DEFAULT_FILE_MAX_BYTES).optional(),
});

export const formFieldOverridesSchema = z.strictObject({
  label: z.string().trim().min(1).max(200).optional(),
  required: z.boolean().optional(),
  readOnly: conditionOrLiteralBooleanSchema.optional(),
  default: z.json().optional(),
  placeholder: z.string().max(200).optional(),
  helpText: z.string().max(1000).optional(),
  validation: constraintOperatorBagSchema.optional(),
  visibility: conditionOrLiteralBooleanSchema.optional(),
  access: fieldAccessSchema.optional(),
});
export type FormFieldOverrides = z.infer<typeof formFieldOverridesSchema>;

export const formDefinitionSchema = compositeDefinitionSkeletonSchema.extend({
  key: formTargetSchema,
});
export type FormDefinition = z.infer<typeof formDefinitionSchema>;

export const formSectionSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  formDefinitionId: uuidSchema,
  key: definitionKeySchema,
  title: z.string().trim().min(1).max(200),
  position: z.number().int(),
  collapsible: z.boolean(),
  visibility: conditionOrLiteralBooleanSchema.nullable().optional(),
  schemaVersion: schemaVersionSchema,
  ...auditShape,
});
export type FormSection = z.infer<typeof formSectionSchema>;

export const formFieldSchema = z
  .strictObject({
    tenantId: uuidSchema,
    id: uuidSchema,
    formSectionId: uuidSchema,
    key: definitionKeySchema,
    position: z.number().int(),
    bindingKind: z.enum(["builtin", "custom"]),
    bindingRef: z.string().min(1).max(64),
    customFieldDefinitionId: uuidSchema.nullable().optional(),
    overrides: formFieldOverridesSchema,
    schemaVersion: schemaVersionSchema,
    ...auditShape,
  })
  .superRefine((field, ctx) => {
    const isCustom = field.bindingKind === "custom";
    const hasCustomId = field.customFieldDefinitionId != null;
    if (isCustom !== hasCustomId) {
      ctx.addIssue({
        code: "custom",
        message: "customFieldDefinitionId exists exactly for custom bindings",
        path: ["customFieldDefinitionId"],
        params: { code: "binding-kind-mismatch" },
      });
    }
  });
export type FormField = z.infer<typeof formFieldSchema>;

const navRouteIds = new Set<string>(
  NAV_ROUTE_REGISTRY.map((route) => route.routeId),
);
export const menuLifecycleStatusSchema = z.enum([
  "draft",
  "published",
  "suspended",
]);
export type MenuLifecycleStatus = z.infer<typeof menuLifecycleStatusSchema>;

/** Menus are the first canonical+workspace composite kind (config-engine
 *  §7): exactly one named canonical row plus at most one unnamed editing
 *  copy. The workspace's stored `status` is `draft` so it never competes
 *  for the tenant's singleton-published slot; its lifecycle meaning comes
 *  from the canonical row in API projections. */
export const menuDefinitionSchema = compositeDefinitionSkeletonSchema
  .extend({
    key: definitionKeySchema,
    name: z.string().trim().min(1).max(200).nullable(),
    status: menuLifecycleStatusSchema,
    isWorkspace: z.boolean(),
    baseVersion: positiveInt.nullable(),
  })
  .superRefine((definition, ctx) => {
    if (definition.isWorkspace) {
      if (definition.name !== null) {
        ctx.addIssue({
          code: "custom",
          message: "workspace rows carry no name",
          path: ["name"],
          params: { code: "workspace-shape" },
        });
      }
      if (definition.baseVersion === null) {
        ctx.addIssue({
          code: "custom",
          message: "workspace rows carry the checkout baseVersion",
          path: ["baseVersion"],
          params: { code: "workspace-shape" },
        });
      }
      if (definition.status !== "draft") {
        ctx.addIssue({
          code: "custom",
          message: "workspace rows never carry a live lifecycle status",
          path: ["status"],
          params: { code: "workspace-shape" },
        });
      }
      return;
    }
    if (definition.name === null) {
      ctx.addIssue({
        code: "custom",
        message: "canonical menu rows carry a name",
        path: ["name"],
        params: { code: "workspace-shape" },
      });
    }
    if (definition.baseVersion !== null) {
      ctx.addIssue({
        code: "custom",
        message: "canonical menu rows carry no baseVersion",
        path: ["baseVersion"],
        params: { code: "workspace-shape" },
      });
    }
  });
export type MenuDefinition = z.infer<typeof menuDefinitionSchema>;

export const menuBadgeSchema = z.strictObject({
  kind: z.literal("count"),
  source: z.enum(BADGE_SOURCES),
});
export const menuItemSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  menuDefinitionId: uuidSchema,
  key: definitionKeySchema,
  label: z.string().trim().min(1).max(200),
  icon: z.enum(ICON_SET).optional(),
  position: z.number().int(),
  parentItemId: uuidSchema.nullable().optional(),
  routeId: z
    .string()
    .refine((routeId) => navRouteIds.has(routeId), {
      message: "routeId must be a NAV_ROUTE_REGISTRY member",
      params: { code: "unknown-registry-member" },
    })
    .nullable()
    .optional(),
  badge: menuBadgeSchema.nullable().optional(),
  requiredPermission: permissionKeySchema.nullable().optional(),
  requiredModule: z.enum(ESS_MODULES).nullable().optional(),
  schemaVersion: schemaVersionSchema,
  ...auditShape,
});
export type MenuItem = z.infer<typeof menuItemSchema>;

export const dashboardDefinitionSchema =
  compositeDefinitionSkeletonSchema.extend({
    key: dashboardTargetSchema,
  });
export type DashboardDefinition = z.infer<typeof dashboardDefinitionSchema>;

export const dashboardWidgetPositionSchema = z
  .strictObject({
    x: z.number().int().min(0).max(11),
    y: z.number().int().min(0),
    w: z.number().int().min(1).max(12),
    h: z.number().int().min(1).max(8),
  })
  .refine((position) => position.x + position.w <= 12, {
    message: "widget must fit inside the 12-column grid",
    params: { code: "bad-value-type" },
  });
export type DashboardWidgetPosition = z.infer<
  typeof dashboardWidgetPositionSchema
>;

export const dashboardWidgetSchema = z
  .strictObject({
    tenantId: uuidSchema,
    id: uuidSchema,
    dashboardDefinitionId: uuidSchema,
    key: definitionKeySchema,
    componentId: z.string().refine((id) => Object.hasOwn(WIDGET_REGISTRY, id), {
      message: "componentId must be a WIDGET_REGISTRY member",
      params: { code: "unknown-registry-member" },
    }),
    position: dashboardWidgetPositionSchema,
    title: z.string().trim().min(1).max(200).nullable().optional(),
    dataConfig: z.unknown().nullable().optional(),
    requiredPermission: permissionKeySchema.nullable().optional(),
    requiredModule: z.enum(ESS_MODULES).nullable().optional(),
    schemaVersion: schemaVersionSchema,
    ...auditShape,
  })
  .superRefine((widget, ctx) => {
    if (widget.dataConfig == null) return;
    const component = widget.componentId as keyof typeof WIDGET_REGISTRY;
    if (!Object.hasOwn(WIDGET_REGISTRY, component)) return;
    const result = WIDGET_REGISTRY[component].propSchema.safeParse(
      widget.dataConfig,
    );
    if (!result.success) {
      ctx.addIssue({
        code: "custom",
        message: "dataConfig does not conform to the component propSchema",
        path: ["dataConfig"],
        params: { code: "bad-value-type" },
      });
    }
  });
export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>;

export const themeDefinitionSchema = compositeDefinitionSkeletonSchema.extend({
  scheme: schemeNameSchema,
  modeDefault: z.enum(["light", "dark", "system"]),
});
export type ThemeDefinition = z.infer<typeof themeDefinitionSchema>;

const pxValue = (minimum: number, maximum: number) =>
  z
    .string()
    .regex(/^\d+px$/, "expected an integer px value")
    .refine((value) => {
      const amount = Number.parseInt(value, 10);
      return amount >= minimum && amount <= maximum;
    }, `expected ${minimum}px..${maximum}px`);
const decimalValue = (minimum: number, maximum: number) =>
  z
    .string()
    .regex(/^\d+(?:\.\d{1,3})?$/, "expected a decimal number string")
    .refine((value) => {
      const amount = Number(value);
      return amount >= minimum && amount <= maximum;
    }, `expected ${minimum}..${maximum}`);

export const themeTokenValueSchemas = {
  radius: pxValue(0, 24),
  fontFamily: z.literal("Inter Variable"),
  baseSize: pxValue(12, 20),
  headingScale: decimalValue(1, 2),
  sidebarWidth: pxValue(160, 480),
  contentWidth: pxValue(640, 1920),
  logoFileObjectId: uuidSchema,
} as const;

export const themeTokenSchema = z
  .strictObject({
    tenantId: uuidSchema,
    id: uuidSchema,
    themeDefinitionId: uuidSchema,
    token: z.enum(PERMITTED_THEME_TOKENS),
    value: z.string(),
    schemaVersion: schemaVersionSchema,
    ...auditShape,
  })
  .superRefine((row, ctx) => {
    if (!themeTokenValueSchemas[row.token].safeParse(row.value).success) {
      ctx.addIssue({
        code: "custom",
        message: `value does not conform to ${row.token}`,
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
  });
export type ThemeToken = z.infer<typeof themeTokenSchema>;

export const defGrammars = {
  field: customFieldDefinitionSchema,
  form: formDefinitionSchema,
  menu: menuDefinitionSchema,
  dashboard: dashboardDefinitionSchema,
  theme: themeDefinitionSchema,
  workflow: workflowVersionSchema,
  report: reportDefinitionSchema,
} as const;
