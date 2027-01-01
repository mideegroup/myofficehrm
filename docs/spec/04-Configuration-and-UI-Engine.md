# myOfficeHRM — Configuration & UI Engine

<!--
status: normative
version: 0.6
owner: product owner
depends-on: 00 (configuration boundaries, D11, D27), 03 (§7 config entities incl. definition schemaVersion)
last-updated: 2027-01-01
-->

## 1. Goal

Allow organisations to configure myOfficeHRM without changing source code,
while keeping security and core business logic under developer control
(`00` §3–4 — those boundaries are constitution-level, this doc implements
them).

## 2. Custom Field Types

Initial: text, textarea, number, currency, date, date/time, boolean, email,
phone, URL, select, multi-select, radio, file, image, employee reference,
department reference, location reference.

Later: formula/calculated (bounded DSL only — `00` line on arbitrary code
applies to calculated fields exactly as to payroll formulas, `15` §1) ·
rich text · repeatable groups.

**Lookup reference types (D27, decided 2027-01-01):** the initial list
above is frozen as field grammar v1. `lookup-data-ref` and
`lookup-data-multi-ref` join only in the additive v2 field grammar. They
bind a Lookup Data list by portable `listCode` and store stable value
UUIDs — never embedded copies of list values. `listCode` is validated
when the field definition is created and frozen immediately thereafter;
changing the lookup source requires creating a new custom-field
definition, never rebinding the existing one. Because the binding cannot
change, there is no stored-value wrong-list drift case or usage-check
machinery. Detailed value, validation, rendering, and versioning
semantics live in `modules/config-engine.md`.

Sensitive field types (currency amount, bank-like) SHOULD support field-group
assignment so custom fields can sit inside the `compensation`/`identity`
permission scopes (`03` §9).

## 3. Form Builder

Configurable: sections · field order · labels · field type · required ·
defaults · placeholder · help text · validation · visibility rules ·
read-only rules · permission requirements · conditional visibility.

Builder output meets the WCAG AA product target (`08`).

## 4. Layout Engine

Controlled set only: left sidebar · compact sidebar · top navigation ·
hybrid. Organisation selects — never injects. The app launcher is additive
chrome, not a layout shell.

## 5. Menu Builder

Label · icon · order · parent · route · badge · visibility · permission.
Menu configuration never bypasses server authorization (`00` §3).

## 6. Dashboard Builder

Initial widgets: employee statistics · leave calendar · attendance summary ·
birthdays · announcements · pending approvals · quick actions · employee
tables · charts.

Widget config: type · position · size · title · data configuration ·
visibility · required permission.

## 7. Theme Builder

Design tokens (the `ThemeToken` entity, `03` §7): the semantic token
taxonomy and scheme mechanism are defined in `17` (token-naming authority —
its shadcn-aligned names supersede the earlier `text`/`danger`-style list
here). Layout tokens: sidebar/content width. Shape:
button/card/input radius. Typography: font family, base size, heading scale.

Support: light mode · dark mode · presets · custom tenant themes.

**Design system** (`00` D11, decided): Tailwind + Radix primitives —
token-native theming maps 1:1 onto `ThemeToken` and keeps white-label a
token problem, not a CSS problem. No arbitrary CSS/JS injection (`00` §3).

White-label boundary: logo/colors via tokens are free-tier config; removing
myOfficeHRM marks entirely is the premium white-label feature (`12` §3) and
a trademark matter (`12` §2), not a theme setting.

## 8. Component Registry

Developer-controlled components (e.g. EmployeeStats, LeaveCalendar,
AttendanceSummary, BirthdayList, AnnouncementList, EmployeeTable,
QuickActions, PendingApprovals). Configuration selects and configures
registered components — it never executes arbitrary React.

## 9. Config Lifecycle (new — required for upgradeability)

- Every definition entity carries `schemaVersion` (`03` §7): product
  upgrades may need to migrate *definitions*, not just tables.
- Definitions support export/import (env-to-env promotion, row-scoped
  tenant copy — cloning means copying a tenant's scoped rows, never a DB).
- Definitions are auditable (`07` §7 — config changes are audit events).
- Invalid/orphaned references degrade gracefully: unknown component → skip
  + warn, never crash the page.

## 10. Never Configurable (unchanged)

Authentication implementation · tenant isolation/resolution (the RLS
posture of `adr/0007` is never configurable) · authorization
enforcement · core security · arbitrary React/JavaScript · arbitrary SQL ·
password/token handling · core API security.

## 11. Design Principle

CMS-like configurability for HR experiences — without becoming a generic
website builder or unrestricted low-code engine (`00` §5 makes this
permanent).
