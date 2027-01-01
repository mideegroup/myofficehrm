import { z } from "zod";

import colourMap from "@myofficehrm/theme/colourmap.json" with { type: "json" };

import type { FieldType } from "./field-types.js";

export const FORM_TARGETS = ["employee"] as const;
export type FormTarget = (typeof FORM_TARGETS)[number];
export const MENU_TARGETS = ["main-nav"] as const;
export type MenuTarget = (typeof MENU_TARGETS)[number];
export const DASHBOARD_TARGETS = ["home"] as const;
export type DashboardTarget = (typeof DASHBOARD_TARGETS)[number];
export const LAYOUTS = [
  "left-sidebar",
  "compact-sidebar",
  "top-nav",
  "hybrid",
] as const;
export type Layout = (typeof LAYOUTS)[number];

export const ICON_SET = [
  "Activity",
  "Bell",
  "Building2",
  "CalendarCheck",
  "CalendarDays",
  "CircleUserRound",
  "Clock3",
  "FileSpreadsheet",
  "Inbox",
  "LayoutDashboard",
  "Settings2",
  "ShieldCheck",
  "Users",
  "Wallet",
] as const;
export type IconName = (typeof ICON_SET)[number];

export const ESS_MODULES = [
  "me",
  "profile",
  "documents",
  "directory",
  "team",
  "leave",
  "attendance",
  "schedule",
  "approvals",
  "payslips",
  "notifications",
  "ask",
] as const;
export type EssModule = (typeof ESS_MODULES)[number];

export const PERMITTED_THEME_TOKENS = [
  "radius",
  "fontFamily",
  "baseSize",
  "headingScale",
  "sidebarWidth",
  "contentWidth",
  "logoFileObjectId",
] as const;
export type PermittedThemeToken = (typeof PERMITTED_THEME_TOKENS)[number];

/** spec 17 §2's broader token taxonomy. Phase-4 tenant writes are
 *  restricted to PERMITTED_THEME_TOKENS; membership here distinguishes a
 *  real-but-forbidden taxonomy token (`token-not-permitted`, especially the
 *  colour roles) from a meaningless token name (`token-unknown`). */
export const THEME_TOKEN_TAXONOMY = [
  "background",
  "card",
  "popover",
  "muted",
  "secondary",
  "surface-elevated",
  "foreground",
  "muted-foreground",
  "card-foreground",
  "popover-foreground",
  "secondary-foreground",
  "surface-elevated-foreground",
  "primary",
  "primary-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "success",
  "success-foreground",
  "warning",
  "warning-foreground",
  "border",
  "input",
  "ring",
  "shadow-sm",
  "shadow-md",
  "shadow-lg",
  "font-sans",
  "font-mono",
  "radius-sm",
  "radius-md",
  "radius-lg",
  "radius-xl",
  ...PERMITTED_THEME_TOKENS,
] as const;

export type SchemeName = keyof typeof colourMap;
export const SCHEME_NAMES = Object.keys(colourMap) as readonly SchemeName[];
export const schemeNameSchema = z
  .string()
  .refine(
    (name): name is SchemeName => Object.hasOwn(colourMap, name),
    "scheme must be a theme colourmap member",
  );

export type NavRoute = {
  routeId: string;
  path: string;
  permission?: string;
  module?: EssModule;
};
export const NAV_ROUTE_REGISTRY = [
  { routeId: "dashboard", path: "/" },
  { routeId: "employees", path: "/employees", permission: "employee:read" },
  { routeId: "profile", path: "/profile" },
  {
    routeId: "studio-fields",
    path: "/studio/fields",
    permission: "studio:read",
  },
  { routeId: "studio-forms", path: "/studio/forms", permission: "studio:read" },
  { routeId: "studio-menus", path: "/studio/menus", permission: "studio:read" },
  {
    routeId: "studio-dashboards",
    path: "/studio/dashboards",
    permission: "studio:read",
  },
  {
    routeId: "studio-themes",
    path: "/studio/themes",
    permission: "studio:read",
  },
  {
    routeId: "studio-layout",
    path: "/studio/layout",
    permission: "studio:read",
  },
  {
    routeId: "studio-definitions",
    path: "/studio/definitions",
    permission: "studio:read",
  },
  { routeId: "leave", path: "/leave", module: "leave" },
  { routeId: "leave-new", path: "/leave/new", module: "leave" },
  { routeId: "approvals", path: "/approvals", module: "approvals" },
  {
    routeId: "team",
    path: "/team",
    permission: "team:read",
    module: "leave",
  },
  {
    routeId: "notifications",
    path: "/notifications",
    module: "notifications",
  },
  {
    routeId: "admin-workflows",
    path: "/admin/workflows",
    permission: "workflow:read",
  },
  {
    routeId: "admin-reports",
    path: "/admin/reports",
    permission: "report:read",
  },
  {
    routeId: "admin-leave",
    path: "/admin/leave",
    permission: "leave:read",
    module: "leave",
  },
  {
    routeId: "admin-lookup-data",
    path: "/admin/lookup-data",
    permission: "lookup-data:read",
  },
  {
    routeId: "admin-record-locks",
    path: "/admin/record-locks",
    permission: "record-locks:read",
  },
] as const satisfies readonly NavRoute[];
export type NavRouteId = (typeof NAV_ROUTE_REGISTRY)[number]["routeId"];

export const BADGE_SOURCES = ["unreadNotifications"] as const;
export type BadgeSource = (typeof BADGE_SOURCES)[number];

const emptyProps = z.strictObject({});
export type WidgetRegistryEntry = {
  componentId: string;
  title: string;
  propSchema: z.ZodType<Record<string, never>>;
  defaultSize: { w: number; h: number };
  requiredModule?: EssModule;
};
export const WIDGET_REGISTRY = {
  "employee-stats": {
    componentId: "employee-stats",
    title: "Employee statistics",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 2 },
  },
  "leave-calendar": {
    componentId: "leave-calendar",
    title: "Leave calendar",
    propSchema: emptyProps,
    defaultSize: { w: 6, h: 4 },
    requiredModule: "leave",
  },
  "attendance-summary": {
    componentId: "attendance-summary",
    title: "Attendance summary",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 2 },
    requiredModule: "attendance",
  },
  "birthday-list": {
    componentId: "birthday-list",
    title: "Birthdays",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 3 },
  },
  "announcement-list": {
    componentId: "announcement-list",
    title: "Announcements",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 3 },
  },
  "employee-table": {
    componentId: "employee-table",
    title: "Employee table",
    propSchema: emptyProps,
    defaultSize: { w: 8, h: 4 },
  },
  "quick-actions": {
    componentId: "quick-actions",
    title: "Quick actions",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 2 },
  },
  "pending-approvals": {
    componentId: "pending-approvals",
    title: "Pending approvals",
    propSchema: emptyProps,
    defaultSize: { w: 4, h: 3 },
    requiredModule: "approvals",
  },
  chart: {
    componentId: "chart",
    title: "Chart",
    propSchema: emptyProps,
    defaultSize: { w: 6, h: 4 },
  },
} as const satisfies Record<string, WidgetRegistryEntry>;
export type WidgetComponentId = keyof typeof WIDGET_REGISTRY;

export type FieldBinding = {
  column: string;
  valueType: FieldType;
  group?: "compensation" | "financial" | "identity" | "documents" | "notes";
  writable: boolean;
};

export const EMPLOYEE_FIELD_BINDINGS = {
  firstName: { column: "firstName", valueType: "text", writable: true },
  middleName: { column: "middleName", valueType: "text", writable: true },
  lastName: { column: "lastName", valueType: "text", writable: true },
  preferredName: { column: "preferredName", valueType: "text", writable: true },
  workEmail: { column: "workEmail", valueType: "email", writable: true },
  personalEmail: {
    column: "personalEmail",
    valueType: "email",
    group: "identity",
    writable: true,
  },
  phone: { column: "phone", valueType: "phone", writable: true },
  dateOfBirth: {
    column: "dateOfBirth",
    valueType: "date",
    group: "identity",
    writable: true,
  },
  employeeNumber: {
    column: "employeeNumber",
    valueType: "text",
    writable: false,
  },
  status: { column: "status", valueType: "text", writable: false },
  legalEntityId: {
    column: "legalEntityId",
    valueType: "text",
    writable: false,
  },
  departmentId: {
    column: "departmentId",
    valueType: "department-ref",
    writable: false,
  },
  positionId: { column: "positionId", valueType: "text", writable: false },
  locationId: {
    column: "locationId",
    valueType: "location-ref",
    writable: false,
  },
  managerId: {
    column: "managerId",
    valueType: "employee-ref",
    writable: false,
  },
  workScheduleId: {
    column: "workScheduleId",
    valueType: "text",
    writable: false,
  },
  holidayCalendarId: {
    column: "holidayCalendarId",
    valueType: "text",
    writable: false,
  },
  jobTitle: {
    column: "employments.jobTitle",
    valueType: "text",
    writable: true,
  },
  employmentType: {
    column: "employments.employmentType",
    valueType: "text",
    writable: true,
  },
  employmentBasis: {
    column: "employments.employmentBasis",
    valueType: "text",
    writable: true,
  },
  startDate: {
    column: "employments.startDate",
    valueType: "date",
    writable: true,
  },
  probationEndDate: {
    column: "employments.probationEndDate",
    valueType: "date",
    writable: true,
  },
  confirmationDate: {
    column: "employments.confirmationDate",
    valueType: "date",
    writable: true,
  },
  gradeId: { column: "employments.gradeId", valueType: "text", writable: true },
  costCenterId: {
    column: "employments.costCenterId",
    valueType: "text",
    writable: true,
  },
  addressLine1: {
    column: "addresses.home.line1",
    valueType: "text",
    group: "identity",
    writable: true,
  },
  addressLine2: {
    column: "addresses.home.line2",
    valueType: "text",
    group: "identity",
    writable: true,
  },
  addressCity: {
    column: "addresses.home.city",
    valueType: "text",
    group: "identity",
    writable: true,
  },
  addressState: {
    column: "addresses.home.state",
    valueType: "text",
    group: "identity",
    writable: true,
  },
  addressPostalCode: {
    column: "addresses.home.postalCode",
    valueType: "text",
    group: "identity",
    writable: true,
  },
  addressCountry: {
    column: "addresses.home.country",
    valueType: "text",
    group: "identity",
    writable: true,
  },
} as const satisfies Record<string, FieldBinding>;
export type EmployeeBindingId = keyof typeof EMPLOYEE_FIELD_BINDINGS;

export const FIELD_BINDINGS = {
  employee: EMPLOYEE_FIELD_BINDINGS,
} as const;

export type CanonicalDefaultForm = {
  target: FormTarget;
  sections: readonly {
    key: string;
    title: string;
    position: number;
    fields: readonly {
      key: string;
      bindingRef: EmployeeBindingId;
      position: number;
      label: string;
    }[];
  }[];
};

export const DEFAULT_EMPLOYEE_FORM = {
  target: "employee",
  sections: [
    {
      key: "personal",
      title: "Personal",
      position: 1,
      fields: [
        {
          key: "first-name",
          bindingRef: "firstName",
          position: 1,
          label: "First name",
        },
        {
          key: "middle-name",
          bindingRef: "middleName",
          position: 2,
          label: "Middle name",
        },
        {
          key: "last-name",
          bindingRef: "lastName",
          position: 3,
          label: "Last name",
        },
        {
          key: "preferred-name",
          bindingRef: "preferredName",
          position: 4,
          label: "Preferred name",
        },
        {
          key: "work-email",
          bindingRef: "workEmail",
          position: 5,
          label: "Work email",
        },
        {
          key: "personal-email",
          bindingRef: "personalEmail",
          position: 6,
          label: "Personal email",
        },
        { key: "phone", bindingRef: "phone", position: 7, label: "Phone" },
        {
          key: "date-of-birth",
          bindingRef: "dateOfBirth",
          position: 8,
          label: "Date of birth",
        },
      ],
    },
    {
      key: "employment",
      title: "Employment",
      position: 2,
      fields: [
        {
          key: "employee-number",
          bindingRef: "employeeNumber",
          position: 1,
          label: "Employee number",
        },
        {
          key: "job-title",
          bindingRef: "jobTitle",
          position: 2,
          label: "Job title",
        },
        {
          key: "employment-type",
          bindingRef: "employmentType",
          position: 3,
          label: "Employment type",
        },
        {
          key: "employment-basis",
          bindingRef: "employmentBasis",
          position: 4,
          label: "Employment basis",
        },
        {
          key: "start-date",
          bindingRef: "startDate",
          position: 5,
          label: "Start date",
        },
        {
          key: "department",
          bindingRef: "departmentId",
          position: 6,
          label: "Department",
        },
        {
          key: "position",
          bindingRef: "positionId",
          position: 7,
          label: "Position",
        },
        {
          key: "location",
          bindingRef: "locationId",
          position: 8,
          label: "Location",
        },
        {
          key: "manager",
          bindingRef: "managerId",
          position: 9,
          label: "Manager",
        },
      ],
    },
    {
      key: "address",
      title: "Home address",
      position: 3,
      fields: [
        {
          key: "address-line-1",
          bindingRef: "addressLine1",
          position: 1,
          label: "Address line 1",
        },
        {
          key: "address-line-2",
          bindingRef: "addressLine2",
          position: 2,
          label: "Address line 2",
        },
        {
          key: "address-city",
          bindingRef: "addressCity",
          position: 3,
          label: "City",
        },
        {
          key: "address-state",
          bindingRef: "addressState",
          position: 4,
          label: "State",
        },
        {
          key: "address-postal-code",
          bindingRef: "addressPostalCode",
          position: 5,
          label: "Postal code",
        },
        {
          key: "address-country",
          bindingRef: "addressCountry",
          position: 6,
          label: "Country",
        },
      ],
    },
  ],
} as const satisfies CanonicalDefaultForm;

export const DEFAULT_FORMS = {
  employee: DEFAULT_EMPLOYEE_FORM,
} as const;
