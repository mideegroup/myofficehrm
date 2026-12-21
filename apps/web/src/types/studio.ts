import type { RowversionedView } from "@myofficehrm/contracts";
import type {
  ConditionOrLiteralBoolean,
  FieldAccess,
  FieldType,
} from "@myofficehrm/studio-schemas";

export interface UnresolvedMark {
  unresolved?: true | undefined;
  reason?: string | undefined;
}

export interface FormFieldDescriptor extends UnresolvedMark {
  key: string;
  position: number;
  bindingKind: "builtin" | "custom";
  bindingRef: string;
  valueKey?: string | undefined;
  type?: FieldType | undefined;
  label: string;
  helpText?: string | undefined;
  placeholder?: string | undefined;
  required: boolean;
  readOnly: ConditionOrLiteralBoolean;
  visibility?: ConditionOrLiteralBoolean | undefined;
  validation?: Record<string, unknown>;
  access?: FieldAccess | undefined;
  group?: string | undefined;
  writable: boolean;
  default?: unknown;
  config?: unknown;
  options?: readonly { key: string; label: string }[] | undefined;
  reference?: { id: string; displayName: string } | undefined;
}

export interface FormSectionDescriptor extends UnresolvedMark {
  key: string;
  title: string;
  position: number;
  collapsible: boolean;
  visibility?: ConditionOrLiteralBoolean | undefined;
  fields: FormFieldDescriptor[];
}

export interface FormDescriptor extends UnresolvedMark {
  kind: "form";
  target: string;
  surfaceAxis: string;
  source: "builtin" | "definition";
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  sections: FormSectionDescriptor[];
}

export interface MenuItemDescriptor extends UnresolvedMark {
  key: string;
  label: string;
  icon?: string | undefined;
  position: number;
  routeId?: string | undefined;
  path?: string | undefined;
  badge?: unknown;
  requiredPermission?: string | undefined;
  requiredModule?: string | undefined;
  source: "builtin" | "definition";
  children: MenuItemDescriptor[];
}

export interface MenuGroupDescriptor {
  key: string;
  title: string;
  items: MenuItemDescriptor[];
}

export interface MenuDescriptor extends UnresolvedMark {
  kind: "menu";
  target: string;
  source: "builtin" | "definition";
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  groups: MenuGroupDescriptor[];
}

export interface DashboardWidgetDescriptor extends UnresolvedMark {
  key: string;
  componentId: string;
  position: unknown;
  title?: string | undefined;
  registryTitle?: string | undefined;
  dataConfig?: unknown;
  defaultSize?: { w: number; h: number } | undefined;
  requiredPermission?: string | undefined;
  requiredModule?: string | undefined;
}

export interface DashboardDescriptor extends UnresolvedMark {
  kind: "dashboard";
  key: string;
  source: "builtin" | "definition";
  schemaVersion: number;
  definition?: { id: string; key: string; version: number } | undefined;
  widgets: DashboardWidgetDescriptor[];
}

export interface ThemeDescriptor extends UnresolvedMark {
  kind: "theme";
  source: "builtin" | "definition";
  key: string;
  scheme: string;
  modeDefault: "light" | "dark" | "system";
  tokens: Record<string, string>;
  definition?: { id: string; key: string; version: number } | undefined;
}

export interface LayoutDescriptor extends UnresolvedMark {
  kind: "layout";
  source: "builtin" | "definition";
  layout: string;
}

export interface StudioRegistry {
  widgets: Array<{
    componentId: string;
    title: string;
    propSchema?: unknown;
    defaultSize: { w: number; h: number };
    requiredModule?: string;
  }>;
  navRoutes: Array<{
    routeId: string;
    path: string;
    permission?: string;
    module?: string;
  }>;
  fieldBindings: Record<
    string,
    Array<{
      binding: string;
      type: FieldType;
      label: string;
      readOnly?: boolean;
      writable?: boolean;
    }>
  >;
  formTargets: string[];
  menuTargets: string[];
  dashboardTargets: string[];
  layouts: string[];
  schemeNames: string[];
  iconSet: string[];
  permittedThemeTokens: string[];
  fieldTypes?: readonly string[];
  fieldGroups?: readonly string[];
}

export interface StudioFieldItem {
  id: string;
  key: string;
  target: string;
  type: FieldType;
  fieldGroup: string;
  label: string;
  helpText?: string | null;
  active: boolean;
  config: Record<string, unknown>;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  deletedAt: string | null;
  purgedAt: string | null;
}

export interface StudioList<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export interface StudioLifecycleDefinition {
  id: string;
  kind: "form" | "menu" | "dashboard" | "theme";
  key: string;
  /** Composite builders serialize the lifecycle column as `status`;
   *  `state` is the legacy field — consumers read `status ?? state`. */
  state?:
    "draft" | "published" | "archived" | "purged" | "superseded" | undefined;
  status?: string | undefined;
  version: number;
  target?: string;
  surface?: string;
  deletedAt: string | null;
  purgedAt?: string | null | undefined;
}

/** `GET /studio/menus` summary row — the composite summary plus the
 *  visibility stamps `summaryExtra` adds for menus. `rowversion` /
 *  `updatedBy` are the row's own (`02` §10.1). */
export interface MenuVersionSummary extends RowversionedView {
  id: string;
  key: string;
  name: string;
  version: number;
  status: string;
  canonicalId?: string | undefined;
  isWorkspace?: boolean | undefined;
  baseVersion?: number | null | undefined;
  workspaceId?: string | null | undefined;
  lockedBy?: string | null | undefined;
  lockedAt?: string | null | undefined;
  schemaVersion?: number | undefined;
  publishedAt: string | null;
  publishedBy: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
}

/** A stored menu item row (detail shape — `parentItemId` keyed by row id). */
export interface MenuItemRow {
  id: string;
  key: string;
  label: string;
  icon: string | null;
  position: number;
  parentItemId: string | null;
  routeId: string | null;
  badge: unknown;
  requiredPermission: string | null;
  requiredModule: string | null;
}

/** The PATCH `items[]` input shape — `parentKey` keyed by item key. */
export interface MenuItemInput {
  key: string;
  label: string;
  icon?: string | undefined;
  position: number;
  parentKey?: string | null | undefined;
  routeId?: string | null | undefined;
  badge?: unknown;
  requiredPermission?: string | null | undefined;
  requiredModule?: string | null | undefined;
}

export interface StudioFormDefinition extends StudioLifecycleDefinition {
  kind: "form";
  sections: unknown[];
}

/** config-engine §7 canonical+workspace projection. Identity/lifecycle
 *  fields (name, status, version, publishedAt/By, deletedAt, purgedAt) are
 *  artifact-level — read from the canonical row even on workspace rows.
 *  `isWorkspace` marks the ephemeral editing copy; `baseVersion` is its
 *  checkout base; `lockedBy`/`lockedAt` expose the ownership-scoped lock
 *  the workspace's existence creates. `rowversion`/`updatedBy` are the
 *  ADDRESSED row's (`02` §10.1) — echo `rowversion` as
 *  `expectedRowversion` on a direct write to that same id. */
export interface StudioMenuDefinition
  extends StudioLifecycleDefinition, RowversionedView {
  kind: "menu";
  name: string;
  items: MenuItemRow[];
  canonicalId: string;
  isWorkspace: boolean;
  baseVersion: number | null;
  workspaceId: string | null;
  lockedBy: string | null;
  lockedAt: string | null;
}

export interface StudioDashboardDefinition extends StudioLifecycleDefinition {
  kind: "dashboard";
  widgets: unknown[];
}

export interface StudioThemeDefinition extends StudioLifecycleDefinition {
  kind: "theme";
  scheme: string;
  modeDefault: "light" | "dark" | "system";
  tokens: Record<string, unknown>;
}

export interface ImportReportItem {
  key: string;
  kind: string;
  action: string;
  errors?: Array<{ path?: string; code?: string; message?: string }>;
}

export interface ImportReport {
  dryRun: boolean;
  items: ImportReportItem[];
  counts?: Record<string, number>;
}

export type { ConditionOrLiteralBoolean, FieldAccess, FieldType };
