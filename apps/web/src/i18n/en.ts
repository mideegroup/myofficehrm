import type { TranslationDictionary } from "@myofficehrm/types";

/**
 * `en` — the reference catalog (`02` §8). Keys namespace per surface:
 * `common.*` shared chrome words, `errors.*` the named server codes
 * rendered as friendly lines (the code still displays alongside),
 * then one group per route area. A missing key renders the key
 * itself — a greppable fallback, never a silent blank.
 */
export const en: TranslationDictionary = {
  // ── Shared ────────────────────────────────────────────────────────
  "common.yes": "Yes",
  "common.no": "No",
  "common.select": "Select…",
  "common.open": "Open",
  "employees.title": "Employees",
  "employees.subtitle": "Employee directory",
  "employees.search": "Search employees",
  "employees.number": "Number",
  "employees.name": "Name",
  "employees.email": "Email",
  "employees.status": "Status",
  "employees.saved": "Employee saved.",
  "profile.title": "My profile",
  "profile.subtitle": "Your self-service information",
  "profile.noCustomFields": "No custom profile fields are available.",
  "profile.saved": "Profile saved.",
  "studio.createDraft": "Create draft",
  "studio.publish": "Publish",
  "studio.revise": "Revise",
  "studio.unpublish": "Unpublish",
  "studio.fieldsTitle": "Custom fields",
  "studio.formsTitle": "Form builder",
  "studio.menusTitle": "Menu builder",
  "studio.dashboardsTitle": "Dashboard builder",
  "studio.themesTitle": "Theme builder",
  "studio.layoutTitle": "Layout Builder",
  "studio.layout.eyebrow": "STUDIO",
  "studio.layout.description":
    "Choose how primary navigation is arranged across this organization.",
  "studio.layout.cardTitle": "Workspace layout",
  "studio.layout.cardDescription":
    "The saved layout is active for everyone in this organization.",
  "studio.layout.fieldLabel": "Layout",
  "studio.layout.fieldHelp":
    "Choose where primary navigation appears in the workspace.",
  "studio.layout.placeholder": "Choose a layout…",
  "studio.layout.save": "Save layout",
  "studio.layout.saved": "Layout saved",
  "studio.layout.unsaved": "Unsaved changes",
  "studio.layout.clean": "No unsaved changes",
  "studio.layout.emptyTitle": "No layouts available",
  "studio.layout.emptyDescription":
    "The registry returned no layout options. Retry, or contact your administrator if this continues.",
  "studio.layout.option.leftSidebar": "Left sidebar",
  "studio.layout.option.compactSidebar": "Compact sidebar",
  "studio.layout.option.topNav": "Top navigation",
  "studio.layout.option.hybrid": "Hybrid",
  "studio.definitionsTitle": "Export / import",
  "studio.key": "Key",
  "studio.label": "Label",
  "studio.createField": "Create field",
  "studio.registryTokens": "Permitted theme tokens",
  "studio.export": "Export",
  "studio.dryRun": "Dry run",
  "studio.applyImport": "Apply import",
  "studio.wholeTreeHint":
    "Edit the complete {{kind}} tree as JSON; saving sends the whole tree in one PATCH.",
  "studio.menuStructure": "Menu structure",
  "studio.addRootItem": "Add root item",
  "studio.addChild": "Add child",
  "studio.menuLeafRuleHint":
    "Children can be added only to top-level menu rows. Items at the child level are pages/destinations and cannot have children.",
  "studio.menuLeafError":
    'Menu item "{{key}}" (label "{{label}}") cannot be placed under "{{parentKey}}": items at that level are pages/destinations and cannot have children.',
  "studio.menuLeafSaveDisabled": "Resolve the menu leaf errors before saving.",
  "studio.menuStructureEmpty": "No rows yet. Add a root item or edit the JSON.",
  "studio.menuStructureInvalid":
    "The structure helper appears when the JSON is valid.",
  "userMenu.profile": "Profile",
  "userMenu.accountSecurity": "Account security",
  "nav.topNavigation": "Top navigation",
  "nav.openItem": "Open {{label}}",
  "nav.launcher.open": "Open app launcher",
  "nav.launcher.title": "App launcher",
  "nav.launcher.home": "Home",
  "nav.launcher.dashboard": "Dashboard",
  "nav.launcher.back": "Back",
  "nav.launcher.search": "Search apps and pages",
  "nav.launcher.empty": "No matches",
  "studio.type": "Type",
  "studio.fieldGroup": "Field group",
  "studio.state": "State",
  "studio.actions": "Actions",
  "studio.activate": "Activate",
  "studio.deactivate": "Deactivate",
  "studio.archive": "Archive",
  "studio.restore": "Restore",
  "studio.purge": "Purge",
  "studio.unpurge": "Unpurge",
  "studio.hardDelete": "Hard delete",
  "studio.hardDeleteConfirm": "Hard-delete {{key}}? This cannot be undone.",
  "studio.purgeReason": "Reason for purge",
  "studio.editField": "Edit {{key}}",
  "studio.helpText": "Help text",
  "studio.configJson": "Configuration JSON",
  "studio.invalidJson": "Invalid JSON",
  "studio.formErrorSummary": "Some changes could not be saved:",
  "studio.ungrouped": "(ungrouped)",
  "studio.accessRead": "Read axis (admin|self|manager|permission:…)",
  "studio.accessWrite": "Write axis (admin|self|manager|permission:…)",
  "studio.options": "Options",
  "studio.optionsHint": "One option per line: key|Label (label optional)",
  "studio.optionsRequired": "Choice fields need at least one option.",
  "studio.frozenAxesHint":
    "Key, type, and field group are immutable or server-locked once referenced.",
  "studio.logoUpload": "Theme logo",
  "studio.logoUploadHint":
    "Upload an image; the file-object id is inserted as logoFileObjectId.",
  "dashboard.widget.employeeTable": "Employee directory summary",
  "dashboard.widget.leaveCalendar": "Leave calendar",
  "dashboard.widget.attendanceSummary": "Attendance summary",
  "dashboard.widget.birthdays": "Birthdays",
  "dashboard.widget.announcements": "Announcements",
  "dashboard.widget.chart": "Chart",
  "dashboard.quickActions.requestLeave": "Request leave",
  "dashboard.quickActions.employees": "Employees",
  "studio.applyTheme": "Apply theme",
  "studio.view": "View",
  "studio.viewActive": "Active",
  "studio.viewLive": "Live",
  "studio.viewArchived": "Archived",
  "studio.viewPurged": "Purged",
  "studio.confirm.publish": "Publish this draft?",
  "studio.confirm.publishBody":
    "Publishing makes this version live and supersedes the current published definition.",
  "studio.confirm.unpublish": "Unpublish this definition?",
  "studio.confirm.unpublishBody":
    "The definition falls back to the built-in default until another version is published.",
  "studio.confirm.revise": "Create a draft from this version?",
  "studio.confirm.reviseBody":
    "A new draft version is created from v{{version}}.",
  "studio.confirm.archive": "Archive this version?",
  "studio.confirm.archiveBody":
    "Archived versions are hidden from the active chain but stay recoverable.",
  "studio.confirm.restore": "Restore this version?",
  "studio.confirm.restoreBody":
    "The version returns to the active chain in its previous lifecycle state.",
  "studio.confirm.unpurge": "Unpurge this version?",
  "studio.confirm.unpurgeBody":
    "The row returns to its previous lifecycle state.",
  "studio.confirm.purge": "Purge this version?",
  "studio.confirm.purgeBody":
    "Purged rows are frozen and hidden from every surface.",
  "studio.confirm.apply": "Apply this theme?",
  "studio.confirm.applyBody":
    "The theme becomes the active tenant theme immediately.",
  "studio.confirm.generic": "Apply this change?",
  "studio.menuBuilder.eyebrow": "NAVIGATION & ACCESS",
  "studio.menuBuilder.title": "Menu Builder",
  "studio.menuBuilder.subtitle":
    "Manage navigation structure, routes, and role permissions.",
  "studio.menuBuilder.tabBuilder": "Menu Builder",
  "studio.menuBuilder.tabLabels": "Custom Menu Name",
  "studio.menuBuilder.view": "View",
  "studio.menuBuilder.viewActive": "Active",
  "studio.menuBuilder.viewArchived": "Archived",
  "studio.menuBuilder.viewAll": "All",
  "studio.menuBuilder.addMenu": "Add menu",
  "studio.menuBuilder.chainFilter": "Menu chain",
  "studio.menuBuilder.allChains": "All chains",
  "studio.menuBuilder.rename": "Rename",
  "studio.menuBuilder.menuNameLabel": "Menu name",
  "studio.menuBuilder.nameCreateTitle": "Create a menu",
  "studio.menuBuilder.nameCreateBody":
    "Name the navigation menu. The server assigns its internal key.",
  "studio.menuBuilder.renameTitle": "Rename this menu?",
  "studio.menuBuilder.renameBody":
    "The new name applies immediately. An open editing copy is not affected.",
  "studio.menuBuilder.restoreNameTitle": "Choose a replacement name",
  "studio.menuBuilder.restoreNameBody":
    "Another menu already uses this chain's saved name. Supply a replacement name to restore it.",
  "studio.menuBuilder.allMenus": "All menus",
  "studio.menuBuilder.allMenusSubtitle":
    "Navigation menus, each with its editing copy when it has unpublished changes.",
  "studio.menuBuilder.colName": "Name",
  "studio.menuBuilder.colStatus": "Status",
  "studio.menuBuilder.colUpdated": "Last updated",
  "studio.menuBuilder.rowActions": "Row actions",
  "studio.menuBuilder.viewLoad": "View",
  "studio.menuBuilder.edit": "Edit",
  "studio.menuBuilder.publish": "Publish",
  "studio.menuBuilder.republish": "Republish",
  "studio.menuBuilder.reviewPublish": "Review and publish",
  "studio.menuBuilder.reviewRepublish": "Review and republish",
  "studio.menuBuilder.reviewDiscard": "Review and discard",
  "studio.menuBuilder.contentRegion": "Menu content",
  "studio.menuLabels.editingInBuilder":
    "You are editing this menu in the Menu Builder tab. Save or cancel there before renaming items here.",
  "studio.menuBuilder.discardCopy": "Discard editing copy",
  "studio.menuBuilder.discardCopyTitle": "Discard this editing copy?",
  "studio.menuBuilder.discardCopyBody":
    "Every change saved in the editing copy is lost, including changes other people made. The live menu is not affected.",
  "studio.menuBuilder.discardCopyDirtyBody":
    "Your unsaved changes and every change saved in the editing copy are lost, including changes other people made. The live menu is not affected.",
  "studio.menuBuilder.restoredMeanwhile":
    "This menu was restored while you were looking at it, and its editing copy was not discarded. Review it again before you discard it.",
  "studio.menuBuilder.editingCopyOf": "Editing copy — {{name}}",
  "studio.menuBuilder.copyOpenBanner":
    "This menu has an editing copy with unpublished changes. Publish or discard the copy before changing the live menu.",
  "studio.menuBuilder.publishOverwriteBody":
    "Publishing replaces the live content of '{{name}}' in place — the editing copy is discarded.",
  "studio.menuBuilder.republishBody":
    "Republishing makes '{{name}}' the live navigation again — its content is unchanged.",
  "studio.menuBuilder.publishSuspends":
    "The currently published menu '{{name}}' is suspended.",
  "studio.menuBuilder.saveEditingCopy": "Save",
  "studio.menuBuilder.unpublish": "Unpublish",
  "studio.menuBuilder.archive": "Archive",
  "studio.menuBuilder.restore": "Restore",
  "studio.menuBuilder.purge": "Purge",
  "studio.menuBuilder.unpurge": "Unpurge",
  "studio.menuBuilder.hardDelete": "Hard delete",
  "studio.menuBuilder.emptyTitle": "No menus in this view",
  "studio.menuBuilder.emptyDescription":
    "Artifacts appear here as navigation menus are drafted, published, and edited.",
  "studio.menuBuilder.publishTitle": "Publish this draft?",
  "studio.menuBuilder.publishFresh":
    "Publishing makes this version the live navigation menu.",
  "studio.menuBuilder.publishReplace":
    "Publishing replaces the live menu '{{name}}' — live navigation switches to this menu.",
  "studio.menuBuilder.unpublishTitle": "Unpublish this menu?",
  "studio.menuBuilder.unpublishBody":
    "Live navigation falls back to the built-in menu. The menu's content stays intact — republishing restores it as-is.",
  "studio.menuBuilder.archiveTitle": "Archive this version?",
  "studio.menuBuilder.archiveBody":
    "Archived versions are hidden from the active chain but stay recoverable.",
  "studio.menuBuilder.restoreTitle": "Restore this version?",
  "studio.menuBuilder.restoreBody":
    "The version returns to its lifecycle state and stays read-only until activated.",
  "studio.menuBuilder.purgeTitle": "Purge this version?",
  "studio.menuBuilder.purgeBody":
    "Purged rows are frozen and hidden from every surface.",
  "studio.menuBuilder.purgeReason": "Reason for purge",
  "studio.menuBuilder.unpurgeTitle": "Unpurge this version?",
  "studio.menuBuilder.unpurgeBody":
    "The row returns to its previous lifecycle state.",
  "studio.menuBuilder.hardDeleteTitle": "Permanently delete this version?",
  "studio.menuBuilder.hardDeleteBody":
    "The version row is removed permanently — this cannot be undone.",
  "studio.menuBuilder.readOnly": "Read-only",
  "studio.menuBuilder.visualHierarchy": "Visual Hierarchy",
  "studio.menuBuilder.viewJson": "View JSON",
  "studio.menuBuilder.validate": "Validate",
  "studio.menuBuilder.applyJson": "Apply to tree",
  "studio.menuBuilder.jsonValid": "Valid",
  "studio.menuBuilder.jsonParseError": "Invalid JSON — check the items array.",
  "studio.menuBuilder.cancel": "Cancel",
  "studio.menuBuilder.saveDraft": "Save draft",
  "studio.menuBuilder.saveAndPublish": "Save & publish",
  "studio.menuBuilder.deleteSubtreeTitle": "Remove this item?",
  "studio.menuBuilder.deleteSubtreeBody":
    '"{{label}}" and {{count}} nested item(s) will be removed.',
  "studio.menuBuilder.deleteBuiltinBody":
    '"{{label}}" is a built-in item — removing it reverts to the code default; {{count}} nested item(s) will be removed.',
  "studio.menuBuilder.deleteItem": "Remove item",
  "studio.menuBuilder.addTopLevel": "Add top-level item",
  "studio.menuBuilder.child": "Child",
  "studio.menuBuilder.moveUp": "Move up",
  "studio.menuBuilder.moveDown": "Move down",
  "studio.menuBuilder.builtinOverride": "Builtin override",
  "studio.menuBuilder.unsaved": "Unsaved changes",
  "studio.menuBuilder.fieldItems": "Menu items",
  "studio.menuBuilder.fieldPurged": "Purged",
  "studio.menuBuilder.itemsSummary": {
    one: "{{count}} item: {{labels}}",
    other: "{{count}} items: {{labels}}",
  },
  "studio.menuBuilder.loading": "Loading menu…",
  "studio.menuBuilder.noSelection": "Select a menu to inspect it.",
  "studio.menuBuilder.emptyTree":
    "No tenant overrides yet — the live menu is entirely built-in. Add a top-level item to customize it.",
  "studio.menuItem.manageNavigation": "Manage Navigation",
  "studio.menuItem.menuDetails": "MENU DETAILS",
  "studio.menuItem.version": "v{{version}}",
  "studio.menuItem.remove": "Remove",
  "studio.menuItem.menuLabel": "Menu Label",
  "studio.menuItem.parentMenu": "Parent Menu",
  "studio.menuItem.topLevel": "None (Top-level item)",
  "studio.menuItem.destination": "Destination Page",
  "studio.menuItem.destinationPlaceholder": "Select a page…",
  "studio.menuItem.destinationSearch": "Search pages…",
  "studio.menuItem.destinationEmpty": "No pages match.",
  "studio.menuItem.module": "Required Module",
  "studio.menuItem.permission": "Required Permission",
  "studio.menuItem.none": "None",
  "studio.menuItem.icon": "Icon",
  "studio.menuItem.advanced": "Advanced",
  "studio.menuItem.key": "Key",
  "studio.menuItem.keyHint":
    "Auto-generated from the label — starts with custom-menu-, unique across the menu.",
  "studio.menuItem.keyInvalid":
    "Keys must be unique, start with custom-menu-, and use only a-z, 0-9, and hyphens (max 64 chars).",
  "studio.menuItem.badge": "Badge",
  "studio.menuItem.badgeUnread": "Unread notifications count",
  "studio.menuItem.saveChanges": "Save Changes",
  "studio.menuItem.builtinParent": "{{label}} (built-in)",
  "studio.menuLabels.renamedTitle": "Renamed menus",
  "studio.menuLabels.renamedSubtitle":
    "Built-in navigation labels overridden for this tenant.",
  "studio.menuLabels.colLocation": "Location",
  "studio.menuLabels.colOriginal": "Original name",
  "studio.menuLabels.colCustom": "Custom name",
  "studio.menuLabels.editName": "Edit name",
  "studio.menuLabels.reset": "Reset to default",
  "studio.menuLabels.renamed": "Renamed",
  "studio.menuLabels.defaultName": "Default: {{name}}",
  "studio.menuLabels.allModules": "All Modules",
  "studio.menuLabels.configured": "CONFIGURED",
  "studio.menuLabels.saved": "Menu labels updated",
  "common.loading": "Loading…",
  "common.retry": "Try again",
  "common.loadMore": "Load more",
  "common.cancel": "Cancel",
  "common.save": "Save",
  "common.close": "Close",
  "common.openFullPage": "Open full page",
  "common.back": "Back",
  "common.confirm": "Confirm",
  "common.all": "All",
  "common.none": "None",
  "common.optional": "Optional",
  "common.required": "Required",
  "common.edit": "Edit",
  "common.saving": "Saving…",
  "common.today": "Today",
  "common.unknownEmployee": "Unknown employee",
  "common.notApplicable": "—",
  "common.code": "Code {{code}}",
  "common.count": {
    other: "{{count}}",
  },

  // ── Concurrent-edit conflict modal (`02` §10.1) ───────────────────
  "concurrency.title": "This record changed while you were editing",
  "concurrency.changedBy": "{{name}} saved changes after you opened it.",
  "concurrency.changedByUnknown":
    "Another user saved changes after you opened it.",
  "concurrency.changedBySelf": "You saved changes in another window.",
  "concurrency.autoApplied": {
    one: "{{count}} of your changes merged cleanly with theirs.",
    other: "{{count}} of your changes merged cleanly with theirs.",
  },
  "concurrency.noConflicts":
    "None of your changes overlap theirs — keep yours to save the merged record.",
  "concurrency.conflictsIntro": {
    one: "{{count}} field was changed on both sides — choose which value to keep:",
    other:
      "{{count}} fields were changed on both sides — choose which value to keep for each:",
  },
  "concurrency.mine": "Keep mine",
  "concurrency.theirs": "Take theirs",
  "concurrency.takeTheirs": "Discard my changes",
  "concurrency.keepMine": "Keep mine and save",
  "concurrency.staleTitle": "This record changed before your action",
  "concurrency.staleIntro":
    "Your action was not carried out. Review the latest version, then repeat it if it is still right.",
  "concurrency.staleReview": "Review latest version",

  // ── Record locks (config-engine §7.5) ──────────────────────────────
  "recordLocks.lockedTitle": "Someone else is editing this record",
  "recordLocks.lockedBy":
    "{{name}} started editing it on {{time}}. You can view it, and edit it once they finish.",
  "recordLocks.unlock": "Unlock",
  "recordLocks.unlockTitle": "Unlock this record?",
  "recordLocks.unlockConsequence":
    "{{name}} is not told that the record was unlocked. If they save later, they are asked to merge their changes with anything saved in the meantime.",
  "recordLocks.eyebrow": "MAINTENANCE",
  "recordLocks.title": "Locked records",
  "recordLocks.description":
    "Records being edited right now. A lock stays until the person finishes or an administrator unlocks it.",
  "recordLocks.search": "Search locked records",
  "recordLocks.searchPlaceholder": "Person, record type or record ID",
  "recordLocks.tableTitle": "Locks",
  "recordLocks.tableSubtitle": "Oldest first",
  "recordLocks.colType": "Record type",
  "recordLocks.colRecord": "Record",
  "recordLocks.colHolder": "Locked by",
  "recordLocks.colLockedAt": "Since",
  "recordLocks.rowActions": "Lock actions",
  "recordLocks.unlocked": "Record unlocked",
  "recordLocks.unlockedDescription": "{{name}} no longer holds the lock.",
  "recordLocks.unlockFailed": "The record could not be unlocked",
  "recordLocks.loadFailed": "Locked records could not be loaded",
  "recordLocks.empty": "No locked records",
  "recordLocks.emptyDescription": "Nobody is editing a lockable record.",
  "recordLocks.noMatch": "No locks match your search",
  "recordLocks.clearSearch": "Clear search",
  "recordTypes.hrm.employee": "Employee",
  "recordTypes.studio.menu": "Menu",

  // ── Named server codes → friendly lines (leave.md §10.2's error
  //    vocabulary + the auth/transport set). The raw code still shows
  //    next to the line where the surface reports errors. ────────────
  "errors.VALIDATION_FAILED": "Some fields need attention.",
  "errors.UNAUTHENTICATED": "Your session has expired — sign in again.",
  "errors.PERMISSION_DENIED": "You don't have permission for this action.",
  "errors.RATE_LIMITED": "Too many requests — wait a moment and retry.",
  "errors.CSRF_FAILED": "The request couldn't be verified — retry.",
  "errors.NETWORK_ERROR": "The server is unreachable — check your connection.",
  "errors.PROTOCOL_ERROR": "The server returned an unexpected response.",
  "errors.NOT_FOUND": "That record doesn't exist or isn't visible to you.",
  "errors.CONCURRENT_MODIFICATION":
    "Someone else saved this record while you were editing.",
  "errors.EMPLOYEE_NOT_LINKED":
    "Your account isn't linked to an employee record — contact HR.",
  "errors.LEAVE_TYPE_CODE_IN_USE": "That code is already in use.",
  "errors.LEAVE_POLICY_OVERLAP":
    "This window overlaps an existing policy window.",
  "errors.LEAVE_POLICY_BACKDATED":
    "A successor window can't start in the past — pick a future effective date.",
  "errors.LEAVE_REFERENCED":
    "Still referenced — archive it instead of deleting.",
  "errors.LEAVE_INACTIVE_REFERENCE":
    "A referenced record is inactive or archived.",
  "errors.LEAVE_INVALID_TRANSITION": "That state change isn't allowed.",
  "errors.LEAVE_PURGE_REASON_REQUIRED": "A purge reason is required.",
  "errors.LEAVE_INSUFFICIENT_BALANCE": "Not enough balance for this request.",
  "errors.LEAVE_IDEMPOTENCY_CONFLICT":
    "This request conflicts with a previous submission — refresh and retry.",
  "errors.LEAVE_REQUEST_NOT_FOUND": "That leave request doesn't exist.",
  "errors.LEAVE_REQUEST_STATE_INVALID":
    "That action isn't available in the request's current status.",
  "errors.LEAVE_SCHEDULE_MISSING":
    "No work schedule is assigned to you — contact HR before requesting leave.",
  "errors.LEAVE_HALF_DAY_NOT_ALLOWED":
    "This leave type doesn't allow half-day requests.",
  "errors.LEAVE_ATTACHMENT_REQUIRED":
    "This leave type requires an attachment — upload one before submitting.",
  "errors.LEAVE_OVERLAP": "This request overlaps an existing one.",
  "errors.LEAVE_PERIOD_SPAN":
    "A request can't span a leave-year boundary — split it into two.",
  "errors.LEAVE_NOT_ELIGIBLE": "You're not eligible for this leave type.",
  "errors.LEAVE_UNIT_MISMATCH":
    "The request doesn't match the leave type's unit.",
  "errors.APPROVAL_NOT_ASSIGNED": "This approval isn't assigned to you.",
  "errors.APPROVAL_TASK_STATE": "This approval was already decided.",
  "errors.DOCUMENT_MIME_MISMATCH": "The file type doesn't match its contents.",
  "errors.DOCUMENT_TYPE_NOT_ALLOWED": "That file type isn't allowed.",
  "errors.DOCUMENT_TOO_LARGE": "The file is too large.",
  "errors.DOCUMENT_QUARANTINED":
    "This file was quarantined by security scanning.",
  "errors.DOCUMENT_SCANNING":
    "The file is still being scanned — retry shortly.",

  // ── Leave (ESS) ───────────────────────────────────────────────────
  "leave.eyebrow": "TIME & LEAVE",
  "leave.title": "Leave",
  "leave.description":
    "Your balances and requests — submit, track, and cancel time off.",
  "leave.newRequest": "New request",
  "leave.balances.title": "Balances",
  "leave.balances.empty.title": "No eligible leave types",
  "leave.balances.empty.description":
    "No leave types are configured for you yet — ask HR to check your eligibility rules.",
  "leave.balances.entitled": "Entitled",
  "leave.balances.code": "Code",
  "leave.balances.adjusted": "Adjusted",
  "leave.balances.taken": "Taken",
  "leave.balances.used": "Used",
  "leave.balances.pending": "Pending",
  "leave.balances.available": "Available",
  "leave.balances.details": "Balance details",
  "leave.balances.detailsAria": "View {{type}} balance details",
  "leave.balances.more": {
    one: "+ {{count}} more balance",
    other: "+ {{count}} more balances",
  },
  "leave.balances.showLess": "Show less",
  "leave.balances.error.title": "Couldn't load balances",
  "leave.units.day": { one: "day", other: "days" },
  "leave.units.hour": { one: "hour", other: "hours" },

  "leave.requests.title": "My requests",
  "leave.requests.filter.all": "All",
  "leave.requests.filter.period": "Period",
  "leave.requests.filter.period.all": "All periods",
  "leave.requests.filter.type": "Leave type",
  "leave.requests.filter.type.all": "All types",
  "leave.requests.error.title": "Couldn't load requests",
  "leave.requests.empty.title": "No requests yet",
  "leave.requests.empty.description":
    "When you request time off it shows up here, with its decision status.",
  "leave.requests.emptyFiltered.title": "No {{status}} requests",
  "leave.requests.emptyFiltered.description":
    "Nothing in this state right now — try another filter.",
  "leave.requests.emptyLoaded.title": "No matching requests loaded",
  "leave.requests.emptyLoaded.description":
    "These filters only scan requests already loaded. Try another period or leave type.",
  "leave.requests.emptyLoaded.descriptionLoadMore":
    "These filters only scan requests already loaded. Try another filter, or use Load more.",
  "leave.requests.showing": {
    one: "Showing {{count}} request",
    other: "Showing {{count}} requests",
  },
  "leave.requests.showingFiltered": {
    one: "Showing {{count}} request ({{total}} loaded)",
    other: "Showing {{count}} requests ({{total}} loaded)",
  },
  "leave.requests.col.type": "Type",
  "leave.requests.col.dates": "Dates",
  "leave.requests.col.amount": "Amount",
  "leave.requests.col.status": "Status",
  "leave.requests.col.reason": "Reason",
  "leave.requests.dateRangeTo": "to",

  "leave.status.draft": "Draft",
  "leave.status.submitted": "Submitted",
  "leave.status.approved": "Approved",
  "leave.status.rejected": "Rejected",
  "leave.status.cancelled": "Cancelled",
  "leave.status.pending": "Pending",

  "leave.form.title.new": "New leave request",
  "leave.form.title.edit": "Edit draft request",
  "leave.form.description":
    "Fill the details — the leave type decides which fields apply.",
  "leave.form.field.leaveType": "Leave type",
  "leave.form.field.leaveType.placeholder": "Choose a type…",
  "leave.form.field.startDate": "From",
  "leave.form.field.endDate": "To",
  "leave.form.field.date": "Date",
  "leave.form.field.hours": "Hours",
  "leave.form.field.hours.hint": "Up to your scheduled hours that day.",
  "leave.form.field.reason": "Reason",
  "leave.form.field.reason.placeholder": "A short note for your approver…",
  "leave.form.field.reason.requiredForSubmit":
    "Required to submit — a draft can stay empty.",
  "leave.form.field.attachment": "Attachment",
  "leave.form.field.attachment.required": "Required by this leave type.",
  "leave.form.field.attachment.hint":
    "Upload a file to attach it to the request.",
  "leave.form.half.start": "First day is a half day",
  "leave.form.half.end": "Last day is a half day",
  "leave.form.chargeableNote":
    "The chargeable amount is computed on submit from your work schedule and the holiday calendar — the server's figure lands on the request.",
  "leave.form.balanceHint": "{{available}} {{unit}} available this period.",
  "leave.form.saveDraft": "Save draft",
  "leave.form.submit": "Submit request",
  "leave.form.saving": "Saving…",
  "leave.form.submitting": "Submitting…",
  "leave.form.pickType": "Pick a leave type to see the fields it needs.",
  "leave.form.attachment.uploading": "Uploading…",
  "leave.form.attachment.change": "Replace file",
  "leave.form.attachment.remove": "Remove",
  "leave.form.attachment.keepCurrent": "Keep current file",
  "leave.form.error.endBeforeStart": "End date can't be before the start date.",
  "leave.form.error.hoursRequired": "Enter the number of hours.",
  "leave.form.error.reasonRequired": "A reason is required to submit.",
  "leave.form.error.attachmentRequired":
    "This leave type requires an attachment.",
  "leave.form.error.noEligibleTypes":
    "No eligible leave types — you can't file a request right now.",

  "leave.detail.back": "All requests",
  "leave.detail.section": "Request details",
  "leave.detail.sheetTitle": "Leave request",
  "leave.detail.edit": "Edit",
  "leave.detail.submit": "Submit",
  "leave.detail.submitting": "Submitting…",
  "leave.detail.cancel": "Cancel request",
  "leave.detail.cancelling": "Cancelling…",
  "leave.detail.field.type": "Leave type",
  "leave.detail.field.dates": "Dates",
  "leave.detail.field.halves": "Half days",
  "leave.detail.field.halves.start": "First day",
  "leave.detail.field.halves.end": "Last day",
  "leave.detail.field.hours": "Hours",
  "leave.detail.field.amount": "Amount",
  "leave.detail.field.amountDraft": "Computed on submit",
  "leave.detail.field.unit": "Unit",
  "leave.detail.field.period": "Leave period",
  "leave.detail.field.reason": "Reason",
  "leave.detail.field.attachment": "Attachment",
  "leave.detail.field.status": "Status",
  "leave.detail.field.decision": "Decision",
  "leave.detail.field.decidedAt": "Decided",
  "leave.detail.field.created": "Created",
  "leave.detail.task.pendingAssignee":
    "Awaiting decision — assigned to your approver.",
  "leave.detail.task.pendingPool": "Awaiting decision — unassigned pool.",
  "leave.detail.attachment.download": "Download",
  "leave.detail.attachment.scanning": "Scanning",
  "leave.detail.attachment.clean": "Scanned",
  "leave.detail.attachment.quarantined": "Unavailable — quarantined",
  "leave.detail.cancelDialog.title": "Cancel this request?",
  "leave.detail.cancelDialog.description":
    "The request is withdrawn and its pending balance released. An approved request returns its days to your balance.",
  "leave.detail.cancelDialog.confirm": "Cancel request",
  "leave.detail.submitDialog.title": "Submit this request?",
  "leave.detail.submitDialog.description":
    "Your approver is notified and the amount is held against your balance.",
  "leave.detail.submitDialog.confirm": "Submit request",
  "leave.detail.notFound.title": "Request not found",
  "leave.detail.notFound.description":
    "It may have been removed, or the link is stale.",
  "leave.detail.outcome.approved": "Approved",
  "leave.detail.outcome.rejected": "Rejected",

  // ── Approvals (manager) ───────────────────────────────────────────
  "approvals.eyebrow": "TIME & LEAVE",
  "approvals.title": "Approvals",
  "approvals.description":
    "Leave requests waiting on your decision — assigned and pool items.",
  "approvals.pool": "Pool — unassigned",
  "approvals.empty.title": "Nothing to decide",
  "approvals.empty.description":
    "Leave requests assigned to you — or parked in your coverage pool — land here.",
  "approvals.field.reason": "Reason",
  "approvals.field.requested": "Requested",
  "approvals.decide.toggle": "Decide",
  "approvals.decide.comment": "Comment",
  "approvals.decide.comment.placeholder":
    "A note for the requester — required when rejecting.",
  "approvals.decide.comment.requiredToReject":
    "A comment is required to reject.",
  "approvals.decide.approve": "Approve",
  "approvals.decide.reject": "Reject",
  "approvals.decide.approving": "Approving…",
  "approvals.decide.rejecting": "Rejecting…",
  "approvals.decided.toast.approved": "Request approved.",
  "approvals.decided.toast.rejected": "Request rejected.",
  "approvals.attachment.none": "No attachment",
  "approvals.task.kind": "Task {{sequence}}",
  "approvals.subject.unsupported":
    "This task is for a {{type}} item — it isn't decidable here.",

  // ── Team (manager) ────────────────────────────────────────────────
  "team.eyebrow": "TIME & LEAVE",
  "team.title": "Team",
  "team.description":
    "Approved time off and balances across your reporting line.",
  "team.tabs.calendar": "Calendar",
  "team.tabs.balances": "Balances",
  "team.calendar.prev": "Previous month",
  "team.calendar.next": "Next month",
  "team.calendar.today": "Today",
  "team.calendar.empty.title": "No approved leave this window",
  "team.calendar.empty.description":
    "Approved requests in this date range show here for coverage planning.",
  "team.calendar.legend": "{{count}} away",
  "team.balances.col.employee": "Employee",
  "team.balances.col.type": "Type",
  "team.balances.col.entitled": "Entitled",
  "team.balances.col.adjusted": "Adjusted",
  "team.balances.col.taken": "Taken",
  "team.balances.col.pending": "Pending",
  "team.balances.col.available": "Available",
  "team.balances.empty.title": "No team balances",
  "team.balances.empty.description":
    "Balance rows for your reporting line appear once leave is live.",
  "team.emptyScope.title": "No direct reports",
  "team.emptyScope.description":
    "Your team view fills in once employees report to you.",

  // ── Notifications ─────────────────────────────────────────────────
  "notifications.eyebrow": "WORKSPACE",
  "notifications.title": "Notifications",
  "notifications.description":
    "Decisions, requests and document alerts addressed to you.",
  "notifications.unreadOnly": "Unread only",
  "notifications.empty.title": "All caught up",
  "notifications.empty.description":
    "New notifications land here as they happen.",
  "notifications.emptyUnread.title": "No unread notifications",
  "notifications.emptyUnread.description":
    "Everything addressed to you is read.",
  "notifications.markRead": "Mark as read",
  "notifications.viewAll": "Open the inbox",
  "notifications.bell.aria": "Notifications",
  "notifications.unread": "Unread",
  "notifications.read": "Read",
  "notifications.type.leave.requested": "Leave requested",
  "notifications.type.leave.approved": "Leave approved",
  "notifications.type.leave.rejected": "Leave rejected",
  "notifications.type.leave.cancelled": "Leave cancelled",
  "notifications.type.document.expiring": "Document expiring",

  // ── Admin: leave configuration (`admin.leave.*`) ─────────────────
  "admin.leave.eyebrow": "ADMINISTRATION",
  "admin.leave.title": "Leave configuration",
  "admin.leave.description":
    "Leave types and their effective-dated policy windows.",
  "admin.leave.tab.types": "Leave types",
  "admin.leave.tab.policies": "Policies",

  "admin.leave.types.view.label": "Lifecycle view",
  "admin.leave.types.view.list": "Live",
  "admin.leave.types.view.archived": "Archived",
  "admin.leave.types.new": "New leave type",
  "admin.leave.types.col.name": "Name",
  "admin.leave.types.col.code": "Code",
  "admin.leave.types.col.unit": "Unit",
  "admin.leave.types.col.flags": "Flags",
  "admin.leave.types.col.status": "Status",
  "admin.leave.types.col.actions": "Actions",
  "admin.leave.types.unit.day": "Days",
  "admin.leave.types.unit.hour": "Hours",
  "admin.leave.types.status.active": "Active",
  "admin.leave.types.status.inactive": "Inactive",
  "admin.leave.types.flag.paid": "Paid",
  "admin.leave.types.flag.attachment": "Attachment required",
  "admin.leave.types.flag.halfDay": "Half days",
  "admin.leave.types.flag.negative": "Negative balance",
  "admin.leave.types.action.policies": "Policies",
  "admin.leave.types.action.archive": "Archive",
  "admin.leave.types.action.restore": "Restore",
  "admin.leave.types.empty.title": "No leave types",
  "admin.leave.types.empty.description":
    "Create the first leave type — employees can't request until one exists.",
  "admin.leave.types.emptyArchived.title": "Nothing archived",
  "admin.leave.types.emptyArchived.description":
    "Archived types keep their history here.",
  "admin.leave.types.confirm.archiveTitle": "Archive {{name}}?",
  "admin.leave.types.confirm.archiveBody":
    "Archiving blocks NEW requests against {{name}} — existing requests and balances are untouched and it stays readable in history. Restore brings it back.",
  "admin.leave.types.confirm.restoreTitle": "Restore {{name}}?",
  "admin.leave.types.confirm.restoreBody":
    "{{name}} returns to the live catalog — employees can file requests against it again.",

  "admin.leave.types.form.title.new": "New leave type",
  "admin.leave.types.form.title.edit": "Edit {{name}}",
  "admin.leave.types.form.description":
    "The type's descriptor drives the request form — unit picks the field set, flags gate halves/attachments/balance posture.",
  "admin.leave.types.form.code": "Code",
  "admin.leave.types.form.code.hint":
    "Unique identifier — reserved forever once created.",
  "admin.leave.types.form.name": "Name",
  "admin.leave.types.form.unit": "Unit",
  "admin.leave.types.form.unit.day": "Days",
  "admin.leave.types.form.unit.hour": "Hours",
  "admin.leave.types.form.unit.hint":
    "Day requests use a date range; hour requests a single date + hours.",
  "admin.leave.types.form.unit.frozenHint":
    "Frozen once requests reference this type — the server rejects the flip.",
  "admin.leave.types.form.color": "Colour",
  "admin.leave.types.form.color.hint":
    "Pick from the theme palette — the chip marks this type everywhere.",
  "admin.leave.types.form.color.none": "No colour",
  "admin.leave.types.form.color.default": "Default green",
  "admin.leave.types.form.color.teal": "Teal",
  "admin.leave.types.form.color.cyan": "Cyan",
  "admin.leave.types.form.color.steel": "Steel",
  "admin.leave.types.form.color.blue": "Blue",
  "admin.leave.types.form.color.indigo": "Indigo",
  "admin.leave.types.form.color.violet": "Violet",
  "admin.leave.types.form.color.magenta": "Magenta",
  "admin.leave.types.form.color.plum": "Plum",
  "admin.leave.types.form.color.pink": "Pink",
  "admin.leave.types.form.color.crimson": "Crimson",
  "admin.leave.types.form.color.red": "Red",
  "admin.leave.types.form.color.ember": "Ember",
  "admin.leave.types.form.color.olive": "Olive",
  "admin.leave.types.form.color.graphite": "Graphite",
  "admin.leave.types.form.paid": "Paid leave",
  "admin.leave.types.form.requiresAttachment": "Requires attachment",
  "admin.leave.types.form.allowHalfDay": "Allow half days",
  "admin.leave.types.form.allowNegativeBalance": "Allow negative balance",
  "admin.leave.types.form.active": "Active",

  // Policies — the §3.1 effective-window chain.
  "admin.leave.policies.pickType": "Leave type",
  "admin.leave.policies.pickType.placeholder": "Pick a type…",
  "admin.leave.policies.new": "New window",
  "admin.leave.policies.empty.title": "No policy windows",
  "admin.leave.policies.empty.description":
    "This type has no accrual policy yet — the first window starts its chain.",
  "admin.leave.policies.window.live": "Live",
  "admin.leave.policies.window.future": "Scheduled",
  "admin.leave.policies.window.closed": "Closed",
  "admin.leave.policies.window.openEnded": "open-ended",
  "admin.leave.policies.action.editEnd": "Close window",
  "admin.leave.policies.action.reshape": "Edit end date",
  "admin.leave.policies.fact.accrual": "Accrual",
  "admin.leave.policies.fact.proration": "Proration",
  "admin.leave.policies.fact.carryover": "Carryover",
  "admin.leave.policies.fact.carryover.none": "No carryover",
  "admin.leave.policies.fact.carryover.cap": "≤ {{cap}} · {{expiry}}",
  "admin.leave.policies.fact.carryover.noExpiry": "never expires",
  "admin.leave.policies.fact.carryover.expiry": "expires {{months}}mo",
  "admin.leave.policies.fact.eligibility": "Eligibility",
  "admin.leave.policies.fact.eligibility.everyone": "Everyone",
  "admin.leave.policies.fact.eligibility.tenure": "≥ {{days}}d tenure",
  "admin.leave.policies.fact.eligibility.types": "{{types}}",
  "admin.leave.policies.fact.eligibility.entities": {
    one: "{{count}} legal entity",
    other: "{{count}} legal entities",
  },
  "admin.leave.policies.accrualFrequency.none": "No accrual",
  "admin.leave.policies.accrualFrequency.monthly": "Monthly",
  "admin.leave.policies.accrualFrequency.yearly": "Yearly",
  "admin.leave.policies.accrualFrequency.perPeriod": "Per period",
  "admin.leave.policies.prorationRule.none": "None",
  "admin.leave.policies.prorationRule.daily": "Daily",
  "admin.leave.policies.prorationRule.completed-months": "Completed months",

  "admin.leave.policies.form.title": "New policy window",
  "admin.leave.policies.form.description":
    "A new version supersedes the live window — it closes at your effective date automatically.",
  "admin.leave.policies.form.name": "Window name",
  "admin.leave.policies.form.effectiveFrom": "Effective from",
  "admin.leave.policies.form.effectiveFrom.hint":
    "The live window's end moves to this date automatically.",
  "admin.leave.policies.form.effectiveTo": "Effective to",
  "admin.leave.policies.form.effectiveTo.hint":
    "Leave empty for open-ended — the next window's start closes it.",
  "admin.leave.policies.form.openEnded": "Open-ended (no end date)",
  "admin.leave.policies.form.accrualFrequency": "Accrual frequency",
  "admin.leave.policies.form.accrualRate": "Accrual rate",
  "admin.leave.policies.form.accrualRate.hint": "Units per accrual tick.",
  "admin.leave.policies.form.prorationRule": "Proration",
  "admin.leave.policies.form.carryoverCap": "Carryover cap",
  "admin.leave.policies.form.carryoverCap.hint": "Empty = no carryover.",
  "admin.leave.policies.form.carryoverExpiryMonths":
    "Carryover expiry (months)",
  "admin.leave.policies.form.carryoverExpiryMonths.hint":
    "Empty = carried balance never expires in-period.",
  "admin.leave.policies.form.eligibility": "Eligibility",
  "admin.leave.policies.form.eligibility.hint": "Empty = everyone is eligible.",
  "admin.leave.policies.form.legalEntityIds": "Legal entities",
  "admin.leave.policies.form.legalEntityIds.manual":
    "Legal entity IDs, comma-separated — listing needs `org:read`.",
  "admin.leave.policies.form.minTenureDays": "Minimum tenure (days)",
  "admin.leave.policies.form.employmentTypes": "Employment types",
  "admin.leave.policies.form.employmentTypes.hint": "Comma-separated list.",
  "admin.leave.policies.form.employmentTypes.placeholder":
    "e.g. permanent, contract",
  "admin.leave.policies.form.error.rateRequired":
    "Rate is required when frequency isn't None.",
  "admin.leave.policies.form.error.rateWithNone":
    "Rate must stay empty when frequency is None.",
  "admin.leave.policies.form.error.tenure":
    "Tenure is a whole number of days, zero or more.",

  "admin.leave.policies.edit.title.live": "Close live window",
  "admin.leave.policies.edit.title.future": "Edit scheduled window",
  "admin.leave.policies.edit.description":
    "Only the window's end is editable — criteria changes are a new window.",
  "admin.leave.policies.edit.liveHint":
    "The live window can only be early-closed — extensions need a new version.",
  "admin.leave.policies.edit.futureHint":
    "A scheduled window's end reshapes freely — clear it to open-ended or bound it.",
  "admin.leave.policies.edit.openEnded": "Open-ended (no end date)",
  "admin.leave.policies.edit.error.afterFrom":
    "The end date must be after the window's start.",

  // ── Account security (PR-D — adr/0008 email change + recovery) ────
  "accountSecurity.title": "Account security",
  "accountSecurity.subtitle":
    "Your sign-in credentials and recovery options — these apply to every organization you belong to.",
  "accountSecurity.verified": "Verified",
  "accountSecurity.unverified": "Unverified",
  "accountSecurity.pendingChange": "Pending change",
  "accountSecurity.backToApp": "Back to app",
  "accountSecurity.backToOrganizations": "Back to organizations",
  "accountSecurity.done": "Done",
  "accountSecurity.cancel": "Cancel",
  "accountSecurity.sending": "Working…",

  "accountSecurity.primaryEmail.rowLabel": "Sign-in email",
  "accountSecurity.primaryEmail.rowDescription": "The address you sign in with",
  "accountSecurity.primaryEmail.sheetTitle": "Sign-in email",
  "accountSecurity.primaryEmail.summary": "Your primary sign-in address",
  "accountSecurity.primaryEmail.details": "EMAIL DETAILS",
  "accountSecurity.primaryEmail.current": "Current email",
  "accountSecurity.primaryEmail.pending": "Pending new email",
  "accountSecurity.primaryEmail.pendingHint":
    "A change is waiting for confirmation — the verification link was sent to the new address. Your current email keeps working until the link is confirmed.",
  "accountSecurity.primaryEmail.edit": "Change email",
  "accountSecurity.primaryEmail.new": "New email",
  "accountSecurity.primaryEmail.reauthHint":
    "Confirm it's you — enter your current password and your second factor.",
  "accountSecurity.primaryEmail.submit": "Send verification",
  "accountSecurity.primaryEmail.sentVerify":
    "We sent a verification link to {{email}} — the change completes when you follow it.",
  "accountSecurity.primaryEmail.sentRevoke":
    "We also notified {{email}} that a change was requested — no action is possible from that email; if this wasn't you, contact your administrator.",

  "accountSecurity.recovery.rowLabel": "Recovery email",
  "accountSecurity.recovery.rowDescription":
    "A second address for password reset",
  "accountSecurity.recovery.none": "Not configured",
  "accountSecurity.recovery.sheetTitle": "Recovery email",
  "accountSecurity.recovery.summary": "A backup address for account recovery",
  "accountSecurity.recovery.details": "RECOVERY EMAIL",
  "accountSecurity.recovery.current": "Recovery email",
  "accountSecurity.recovery.new": "Recovery email",
  "accountSecurity.recovery.purpose":
    "Password reset links can go to this address once it is verified. Until then it cannot be used for recovery.",
  "accountSecurity.recovery.unverifiedHint":
    "This address is not verified yet — password reset cannot use it until the verification link is followed.",
  "accountSecurity.recovery.resend": "Resend verification",
  "accountSecurity.recovery.resent": "Verification sent",
  "accountSecurity.recovery.edit": "Replace",
  "accountSecurity.recovery.remove": "Remove",
  "accountSecurity.recovery.reauthHint":
    "Confirm it's you — enter your current password and your second factor.",
  "accountSecurity.recovery.submit": "Save recovery email",
  "accountSecurity.recovery.removeWarning":
    "Removing {{email}} means password resets can no longer reach it. Confirm with your password and second factor.",
  "accountSecurity.recovery.confirmRemove": "Remove recovery email",
  "accountSecurity.recovery.sentVerify":
    "We sent a verification link to {{email}} — the address can be used for recovery once it is verified.",
  "accountSecurity.recovery.sentNotice":
    "We also notified your primary address ({{email}}) that the recovery email changed.",
  "accountSecurity.recovery.removedCopy":
    "The recovery email was removed and your primary address ({{email}}) was notified.",
  "accountSecurity.recovery.pendingHint":
    "A replacement is waiting for verification at {{email}} — your current recovery address keeps working until the new one is verified.",
  "accountSecurity.recovery.sentVerifyStaged":
    "We sent a verification link to {{email}} — your current recovery address keeps working until the new one is verified.",

  "accountSecurity.password.rowLabel": "Password",
  "accountSecurity.password.rowDescription": "Your sign-in password",
  "accountSecurity.password.sheetTitle": "Password",
  "accountSecurity.password.summary": "Your sign-in password",
  "accountSecurity.password.details": "PASSWORD",
  "accountSecurity.password.set": "Set",
  "accountSecurity.password.current": "Current password",
  "accountSecurity.password.new": "New password",
  "accountSecurity.password.confirm": "Confirm new password",
  "accountSecurity.password.mismatch": "The passwords don't match.",
  "accountSecurity.password.edit": "Change password",
  "accountSecurity.password.submit": "Change password",
  "accountSecurity.password.revokeHint":
    "Changing your password signs out every session on every device — this tab continues on a fresh session.",
  "accountSecurity.password.doneCopy":
    "Your password changed. Every other session was signed out; this tab already continues on a fresh session.",

  "accountSecurity.mfa.rowLabel": "Two-factor authentication",
  "accountSecurity.mfa.rowDescription": "A TOTP authenticator code at sign-in",
  "accountSecurity.mfa.sheetTitle": "Two-factor authentication",
  "accountSecurity.mfa.summary": "TOTP two-factor authentication",
  "accountSecurity.mfa.details": "TWO-FACTOR AUTHENTICATION",
  "accountSecurity.mfa.enabled": "Two-factor is on",
  "accountSecurity.mfa.disabled": "Two-factor is off",
  "accountSecurity.mfa.on": "On",
  "accountSecurity.mfa.off": "Off",
  "accountSecurity.mfa.enabledHint":
    "Sign-in asks for a code from your authenticator app after your password. Disabling removes that protection for every organization you belong to.",
  "accountSecurity.mfa.disabledHint":
    "Your password is the only sign-in step. Turning on two-factor protects every organization you belong to — some may require it.",
  "accountSecurity.mfa.enroll": "Set up two-factor",
  "accountSecurity.mfa.disable": "Disable",
  "accountSecurity.mfa.disableWarning":
    "Disabling two-factor removes the second sign-in step for every organization you belong to. Confirm with your password and a current code.",
  "accountSecurity.mfa.confirmDisable": "Disable two-factor",
  "accountSecurity.mfa.disabledCopy":
    "Two-factor authentication is now off. You can set it up again at any time.",

  "accountSecurity.reauth.currentPassword": "Current password",
  "accountSecurity.reauth.authenticatorTab": "Authenticator",
  "accountSecurity.reauth.recoveryTab": "Recovery code",
  "accountSecurity.reauth.totpCode": "Authenticator code",
  "accountSecurity.reauth.recoveryCode": "Recovery code",

  "accountSecurity.errors.emailInvalid": "Enter a valid email address.",
  "accountSecurity.errors.badPassword":
    "That password is incorrect — try again.",
  "accountSecurity.errors.badFactor":
    "That code didn't work — check your authenticator and try again.",
  "accountSecurity.errors.addressInUse":
    "That address is already in use — sign in with it or choose another.",
  "accountSecurity.errors.rateLimited":
    "Too many attempts — try again in {{seconds}} seconds.",
  "accountSecurity.errors.csrf": "Session check failed — try again.",
  "accountSecurity.errors.passwordPolicy":
    "The new password does not satisfy the policy: it must {{violations}}.",
  "accountSecurity.errors.violation.min-length": "meet the minimum length",
  "accountSecurity.errors.violation.require-uppercase":
    "include an uppercase letter",
  "accountSecurity.errors.violation.require-lowercase":
    "include a lowercase letter",
  "accountSecurity.errors.violation.require-digit": "include a digit",
  "accountSecurity.errors.violation.require-special": "include a symbol",
  "accountSecurity.errors.violation.history-reuse":
    "not be a recently used password",
  "accountSecurity.errors.generic":
    "Something went wrong. Reference: {{reference}}",
  "accountSecurity.errors.unknown": "Something went wrong.",

  // ── Tenant picker (`adr/0008`) ────────────────────────────────────
  "tenantPicker.title": "Choose an organization",
  "tenantPicker.subtitle": "Select the organization you want to open.",
  "tenantPicker.searchLabel": "Search organizations",
  "tenantPicker.searchPlaceholder": "Search organizations",
  "tenantPicker.loading": "Loading organizations…",
  "tenantPicker.listLabel": "Organizations",
  "tenantPicker.emptyTitle": "No organizations yet",
  "tenantPicker.emptyDescription": "Accept an invitation to get started.",
  "tenantPicker.filterEmptyTitle": "No matching organizations",
  "tenantPicker.filterEmptyDescription": "Try a different name or slug.",
  "tenantPicker.clearSearch": "Clear search",
  "tenantPicker.statusPending": "Pending",
  "tenantPicker.statusDisabled": "Disabled",
  "tenantPicker.defaultBadge": "Default",
  "tenantPicker.setDefaultAndEnter": "Set {{name}} as default and enter",
  "tenantPicker.pinFailed": "The default organization could not be saved.",
  "tenantPicker.retry": "Try again",
  "tenantPicker.signOut": "Sign out",
  "tenantPicker.accountSecurity": "Account security",
  "tenantPicker.errors.network":
    "Can't reach the server — check your connection.",
  "tenantPicker.errors.entryDeniedTitle": "Organization unavailable",
  "tenantPicker.errors.entryDenied":
    "That organization is not available to your account.",
  "tenantPicker.errors.entryErrorTitle": "Couldn't open organization",
  "tenantPicker.errors.entry":
    "Something went wrong while opening that organization — try again.",
  "tenantPicker.errors.entryWithReference":
    "Something went wrong while opening that organization — try again. Reference: {{requestId}}",
  "tenantPicker.errors.loadErrorTitle": "Couldn't load organizations",
  "tenantPicker.errors.load":
    "Something went wrong while loading your organizations — try again.",
  "tenantPicker.errors.loadWithReference":
    "Something went wrong while loading your organizations — try again. Reference: {{requestId}}",
  "tenantPicker.stepUp.title": "Two-factor verification required",
  "tenantPicker.stepUp.description":
    "This organization requires two-factor verification before you can open it.",
  "tenantPicker.stepUp.label": "Verification code",
  "tenantPicker.stepUp.inputDescription":
    "Enter the 6-digit code from your authenticator app, or a recovery code.",
  "tenantPicker.stepUp.required": "Enter a verification code.",
  "tenantPicker.stepUp.submit": "Verify and continue",
  "tenantPicker.stepUp.submitting": "Verifying…",
  "tenantPicker.stepUp.back": "Back to organizations",
  "tenantPicker.stepUp.badFactor":
    "That code didn't work — check it and try again.",
  "tenantPicker.stepUp.expired":
    "This verification challenge has expired — go back and choose the organization again.",
  "tenantPicker.stepUp.error":
    "Something went wrong while verifying — try again.",
  "tenantPicker.stepUp.errorWithReference":
    "Something went wrong while verifying — try again. Reference: {{requestId}}",

  // ── Lookup Data administration (RD-T1 / D27) ─────────────────────
  "lookupData.eyebrow": "Administration",
  "lookupData.title": "Lookup Data",
  "lookupData.description":
    "Maintain the tenant's bounded selection lists and their values.",
  "lookupData.newList": "New list",
  "lookupData.search": "Search lookup lists",
  "lookupData.searchPlaceholder": "Search code, name, description, or module",
  "lookupData.filters": "Filters",
  "lookupData.resetFilters": "Reset",
  "lookupData.applyFilters": "Apply filters",
  "lookupData.filterState": "State",
  "lookupData.filterModule": "Module",
  "lookupData.allStates": "All states",
  "lookupData.allModules": "All modules",
  "lookupData.tableTitle": "Lists",
  "lookupData.tableSubtitle":
    "Codes are immutable and remain reserved after archive.",
  "lookupData.loadFailed": "Lookup data could not be loaded",
  "lookupData.empty": "No lookup lists yet",
  "lookupData.emptyDescription":
    "Create a list to centralize selectable labels.",
  "lookupData.noMatches": "No matching lists",
  "lookupData.noMatchesDescription": "Try a different search or filter.",
  "lookupData.loadingMore": "Loading…",
  "lookupData.colName": "Name",
  "lookupData.colCode": "Code",
  "lookupData.colModule": "Module",
  "lookupData.colState": "State",
  "lookupData.colOrigin": "Origin",
  "lookupData.colLabel": "Label",
  "lookupData.colPosition": "Display Order",
  "lookupData.state.active": "Active",
  "lookupData.state.inactive": "Inactive",
  "lookupData.state.archived": "Archived",
  "lookupData.builtin": "Built-in",
  "lookupData.seeded": "Seeded",
  "lookupData.tenantCreated": "Tenant",
  "lookupData.unclassified": "Unclassified",
  "lookupData.modules.hr": "HR",
  "lookupData.modules.time-leave": "Time & Leave",
  "lookupData.modules.payroll": "Payroll",
  "lookupData.modules.reports": "Reports",
  "lookupData.modules.administration": "Administration",
  "lookupData.createList.title": "New lookup list",
  "lookupData.createList.description":
    "Create a tenant-owned list. Its code cannot be changed later.",
  "lookupData.createList.submit": "Create list",
  "lookupData.listCreated": "Lookup list created.",
  "lookupData.form.code": "Code",
  "lookupData.form.codeHint":
    "Uppercase letters, digits, and underscores only. SYS_ is reserved.",
  "lookupData.form.name": "Name",
  "lookupData.form.description": "Description",
  "lookupData.form.module": "Module",
  "lookupData.form.moduleHint":
    "Optional organization label only — it never controls ownership or availability.",
  "lookupData.form.active": "Active",
  "lookupData.form.activeHint":
    "Inactive lists and values cannot be selected for new writes.",
  "lookupData.form.label": "Label",
  "lookupData.form.position": "Display Order",
  "lookupData.form.positionCreateHint":
    "Use 1–{{max}}. Leave blank, or keep the suggestion untouched, to append at the end.",
  "lookupData.form.positionEditHint":
    "Use 1–{{max}}. Moving a value shifts the other active values.",
  "lookupData.form.positionInactiveHint":
    "Inactive values have no display order; one is assigned when the value is activated.",
  "lookupData.form.positionInactiveEdit":
    "This value is inactive and has no display order. Activating it appends it to the active order.",
  "lookupData.fields.name": "Name",
  "lookupData.fields.description": "Description",
  "lookupData.fields.module": "Module",
  "lookupData.fields.label": "Label",
  "lookupData.fields.position": "Display Order",
  "lookupData.detailDescription": "List code {{code}}",
  "lookupData.backToLists": "All lists",
  "lookupData.loadingList": "Loading lookup list…",
  "lookupData.listDetails": "List details",
  "lookupData.listDetailsDescription":
    "Metadata edits are concurrency-checked; the code is immutable.",
  "lookupData.childList": "Child list",
  "lookupData.noChildList": "None",
  "lookupData.childListDeferred":
    "Dependent-list configuration is API-managed in this release.",
  "lookupData.updatedAt": "Updated",
  "lookupData.updatedBy": "Updated by",
  "lookupData.systemWriter": "System",
  "lookupData.saveList": "Save list",
  "lookupData.listSaved": "Lookup list saved.",
  "lookupData.revert": "Revert",
  "lookupData.nameRequired": "Name is required.",
  "lookupData.saveFailed": "The change could not be saved",
  "lookupData.actionFailed": "The lifecycle action could not be completed",
  "lookupData.unsavedBeforeAction":
    "Save or revert the open edits before changing state.",
  "lookupData.activate": "Activate",
  "lookupData.deactivate": "Deactivate",
  "lookupData.archive": "Archive",
  "lookupData.restore": "Restore",
  "lookupData.edit": "Edit",
  "lookupData.list.activated": "Lookup list activated.",
  "lookupData.list.deactivated": "Lookup list deactivated.",
  "lookupData.list.archived": "Lookup list archived.",
  "lookupData.list.restored": "Lookup list restored.",
  "lookupData.value.activated": "Lookup value activated.",
  "lookupData.value.deactivated": "Lookup value deactivated.",
  "lookupData.value.archived": "Lookup value archived.",
  "lookupData.value.restored": "Lookup value restored.",
  "lookupData.confirmList.activate.title": "Activate lookup list?",
  "lookupData.confirmList.activate.description":
    "{{name}} and its active values will become selectable again.",
  "lookupData.confirmList.activate.confirm": "Activate",
  "lookupData.confirmList.deactivate.title": "Deactivate lookup list?",
  "lookupData.confirmList.deactivate.description":
    "New selections for {{name}} will stop, while existing stored values remain readable.",
  "lookupData.confirmList.deactivate.confirm": "Deactivate",
  "lookupData.confirmList.archive.title": "Archive lookup list?",
  "lookupData.confirmList.archive.description":
    "{{name}} will no longer accept administration or new selections. Existing stored values remain readable.",
  "lookupData.confirmList.archive.confirm": "Archive",
  "lookupData.confirmList.restore.title": "Restore lookup list?",
  "lookupData.confirmList.restore.description":
    "{{name}} will return directly to Active.",
  "lookupData.confirmList.restore.confirm": "Restore",
  "lookupData.valuesTitle": "Values",
  "lookupData.valuesDescription":
    "Active values are ordered by display order; inactive and archived have no order and appear last, by label.",
  "lookupData.valuesLockedDescription":
    "The list is not active, so its values are read-only here.",
  "lookupData.newValue": "New value",
  "lookupData.searchValues": "Search values",
  "lookupData.searchValuesPlaceholder": "Search labels",
  "lookupData.valuesLoadFailed": "Values could not be loaded",
  "lookupData.noValues": "No values found",
  "lookupData.noValuesDescription":
    "Create a value or adjust the current filters.",
  "lookupData.rowActions": "Row actions",
  "lookupData.createValue.title": "New lookup value",
  "lookupData.createValue.description":
    "The value's UUID is its stable identity; labels can change.",
  "lookupData.createValue.submit": "Create value",
  "lookupData.editValue.title": "Edit lookup value",
  "lookupData.editValue.description":
    "Label and position edits are concurrency-checked.",
  "lookupData.saveValue": "Save value",
  "lookupData.valueCreated": "Lookup value created.",
  "lookupData.loadingValue": "Loading value…",
  "lookupData.loadingPositionBounds": "Loading display order bounds…",
  "lookupData.positionInvalid": "Enter a positive whole number.",
  "lookupData.positionRange": "Enter a display order from {{min}} to {{max}}.",
  "lookupData.duplicateTitle": "That label is already in use",
  "lookupData.duplicateDescription":
    "Labels remain reserved in every lifecycle state. Choose another label or manage the existing value.",
  "lookupData.duplicateHolder":
    "The existing value '{{label}}' is {{state}}. You can explicitly activate or restore it instead of creating a duplicate.",
  "lookupData.activateExisting": "Activate existing value",
  "lookupData.restoreExisting": "Restore existing value",
  "lookupData.recoveryFailed": "The existing value could not be updated",
  "lookupData.confirmArchiveValue.title": "Archive lookup value?",
  "lookupData.confirmArchiveValue.description":
    "{{label}} will no longer be selectable. Existing stored references remain readable.",
  "errors.LOOKUP_DATA_LIST_CODE_IN_USE":
    "That lookup list code is already in use.",
  "errors.LOOKUP_DATA_VALUE_LABEL_IN_USE":
    "That label is already in use in this list.",
  "errors.LOOKUP_DATA_IDEMPOTENCY_CONFLICT":
    "This create request key was already used with different details.",
  "errors.LOOKUP_DATA_CHILD_LIST_INVALID":
    "The selected child lookup list is not valid.",
  "errors.LOOKUP_DATA_INVALID_TRANSITION":
    "That lifecycle change is not valid for the row's current state.",
  "errors.LOOKUP_DATA_LIST_NOT_ACTIVE":
    "Values cannot be changed while their list is inactive or archived.",
};
