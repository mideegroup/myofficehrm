/**
 * The erasure manifest (adr/0007 cond 12, spec `03` §11, `14` §5 —
 * P2-T14): ONE enumerated registry of erasure-covered tables — the
 * contract Phase-3's `employeeId`-keyed tables register into as they
 * migrate (leave.md §15's forward reference).
 *
 * A typed TS module, deliberately not JSON: the registry is compiled
 * into the package's own type surface, consumed by
 * `migrate/fixtures.ts` (tenant teardown ordering), `erasure.ts` (the
 * export/delete engine), and `apps/api/src/erase.ts` (the operator
 * command) — three callers, one list, no drift.
 *
 * REGISTRATION RULE (mirror in AGENTS.md + the phase-3 backlog):
 * a card adding a business-schema table MUST register it here in the
 * same change — array order IS the FK-delete order — or grant the
 * table an explicit `exempt` disposition with a reason. A new table
 * missing from `ERASURE_MANIFEST.business` is a build failure, the
 * same posture `policy-coverage.json` holds for RLS coverage: the
 * erasure unit test (`checks.test.ts`/`manifest spec) diffs this
 * list against the live schema and fails on silence.
 *
 * Disposition vocabulary:
 *   tenant:  "delete"              — the row dies with the tenant
 *            "shred"               — tenant DEK rows die via
 *                                     TenantDekService.shred (crypto-
 *                                     shred, never a plain delete)
 *            "tombstone"           — the catalog row stays as a
 *                                     terminal marker (tenants)
 *            "exempt" + reason     — survives erasure by design
 *   subject (scope employee|user|account):
 *            "delete"              — the subject's rows die
 *            "leave-append-only"   — the append-only chain is NOT
 *                                     pruned (hash-chain integrity —
 *                                     a selective delete corrupts
 *                                     seq/prev_hash linkage and is
 *                                     indistinguishable from tamper)
 *            "anonymize"           — row survives, identifying
 *                                     columns scrubbed (the principal
 *                                     contract: users rows are never
 *                                     hard-deleted at subject scope, so
 *                                     actor FKs remain valid; the
 *                                     Account tombstone + auth-event
 *                                     email scrub at account scope)
 *   selfNull — self-FK columns NULL-ed before the table's delete:
 *             RESTRICT/NO ACTION self-references can't mass-delete
 *             mid-statement (the dropTenantFixtures precedent —
 *             employees.manager_id, departments/legal_entities
 *             parents, skills/qualification_types merge tombstones).
 *             compensation_records.supersedes_id is deliberately NOT
 *             here — the compensation_records CHECK rejects the NULL; its
 *             NO ACTION self-FK passes on a whole-set delete.
 *   subjectRelease — inbound pointer columns OTHER entities hold at
 *             the subject: nulled where they equal the subject id
 *             (the surviving row keeps its data; the dangling
 *             manager/scope pointer is scrubbed). Principal actor
 *             columns (createdBy/updatedBy/deletedBy/actorId/
 *             uploadedBy/invitedBy/…) are NEVER listed — adr/0009 makes
 *             them RESTRICT FKs to users rows that subject erasure
 *             anonymises rather than deletes.
 */

export type ErasureTenantDisposition =
  "delete" | "shred" | "tombstone" | "exempt";

export type ErasureSubjectMode = "delete" | "leave-append-only" | "anonymize";

/**
 * The subject kinds the erasure verbs resolve to row ids. `account` is
 * the catalog Account-erasure path (adr/0008, 03 §11 — a separate
 * owner-tier operator path, never part of per-tenant subject erasure).
 */
export type ErasureScope = "employee" | "user" | "account";

/**
 * HOW a subject rule reaches its rows — a closed union the erasure
 * engine interprets; new shapes register by extending the union +
 * engine together (never a free-form predicate string).
 */
export type ErasureSubjectVia =
  /** `WHERE <col> = $subject` on the named column. */
  | { kind: "column"; column: string }
  /** The subject's own row (`employees.id` / `users.id`). */
  | { kind: "self" }
  /**
   * Rows reached through the subject's employments
   * (`WHERE employment_id IN (SELECT id FROM employments …)`).
   */
  | { kind: "employment_ids" }
  /** `delegations` — either chair of the coverage pair. */
  | { kind: "delegation_pair" }
  /** `outbox_events` — `payload->>'employeeId' = $subject`. */
  | { kind: "payload_employee" }
  /**
   * `file_objects` — the subject's OWN files, collected from its
   * `employee_documents`/`employee_qualifications` references before
   * those rows die (bytes follow the row delete via the storage
   * provider — the erasure engine returns them for the caller).
   */
  | { kind: "subject_file_refs" }
  /**
   * `catalog.tenant_memberships` — the anonymised principal's picker
   * index row in THIS tenant (`business_user_id` value ref). The Account
   * and its other tenants are untouched (adr/0008).
   */
  | { kind: "membership" }
  /**
   * `catalog.account_auth_events` (account scope) — rows bound to the
   * Account AND misses that recorded one of its addresses in
   * `email_attempted` (collected before the emails die).
   */
  | { kind: "account_auth_identity" }
  /**
   * `audit_logs` — the subject's footprint on BOTH reference axes:
   * rows they authored (`actor_id` = linked user) and rows naming
   * them (`entity_id` = the employee OR the linked user). Retained
   * at subject scope, exported with the bundle.
   */
  | { kind: "audit_subject" }
  /**
   * `workflow_instances` — the instance's `subjectId` is a
   * polymorphic VALUE ref, so the employee binding can't live on the
   * instance row: a leave-bound instance is reached through the
   * subject's `leave_requests` (`subject_type='leaveRequest' AND
   * subject_id ∈ leave_requests of the employee`). Resolved through
   * `collectSubjectWorkflowInstanceIds` — the bound ids are
   * collected BEFORE the subject's requests die (manifest order puts
   * the requests' delete first; the RESTRICT child-FK unblocks only
   * then). Tasks die via the instance's CASCADE. Future subject
   * types get their own kinds as their tables land.
   */
  | { kind: "leave_request_subject" };

export interface ErasureSubjectRule {
  readonly scope: ErasureScope;
  readonly mode: ErasureSubjectMode;
  readonly via: ErasureSubjectVia;
  readonly note?: string;
}

export interface ErasureTableEntry {
  /** Physical table name — `business.<table>` / `catalog.<table>`. */
  readonly table: string;
  /** Tenant-scope disposition. */
  readonly tenant: ErasureTenantDisposition;
  /** Required when `tenant === "exempt"`. */
  readonly reason?: string;
  /** Operator-facing rationale — recorded context for future readers
   *  scanning subject coverage; not a gate (unlike `reason`, which is
   *  the exempt contract). */
  readonly note?: string;
  /** Self-FK columns NULL-ed before this table's tenant delete. */
  readonly selfNull?: readonly string[];
  /** Subject-scope rules, evaluated in manifest order. */
  readonly subject?: readonly ErasureSubjectRule[];
}

export interface ErasureSubjectRelease {
  /** Which subject id the column points at. */
  readonly scope: ErasureScope;
  readonly table: string;
  readonly column: string;
}

const EMP: Pick<ErasureSubjectRule, "scope" | "mode" | "via"> = {
  scope: "employee",
  mode: "delete",
  via: { kind: "column", column: "employee_id" },
};

const USER_ID: ErasureSubjectRule = {
  scope: "user",
  mode: "delete",
  via: { kind: "column", column: "user_id" },
};

export const ERASURE_MANIFEST = {
  $schema:
    "https://myofficehrm.local/schemas/erasure-manifest.json (logical id)",
  version: 1 as const,
  /**
   * Array order IS the FK-safe delete order for the tenant walk and
   * the anchor position for subject rules — `dropTenantFixtures`,
   * tenant erasure, and the export table list all read this order.
   */
  business: [
    // ── Platform entities inside the business schema (`03` §8) ──────
    {
      table: "audit_logs",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "leave-append-only",
          via: { kind: "audit_subject" },
          note: "tenant-scoped hash chain (P1-T7) — a selective row delete corrupts seq/prev_hash linkage and is indistinguishable from tamper; payload values were redacted at write (07 §7) and the residual is uuid actor/entity references — the erasure's own proof lives here AND in catalog.platform_audit_logs",
        },
      ],
    },
    {
      table: "outbox_events",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "delete",
          via: { kind: "payload_employee" },
          note: "transport history — rows naming the subject die; events about others stay (actor refs dangle by design)",
        },
      ],
    },
    {
      table: "scheduled_jobs",
      tenant: "delete",
      note: "no subject rules — tenant-scoped sweep ledger; a payload naming the erased employee fail-safe no-ops on the runner's guard (the employee lookup misses), actor refs dangle by design",
    },
    {
      table: "import_jobs",
      tenant: "delete",
      subject: [
        {
          scope: "user",
          mode: "delete",
          via: { kind: "column", column: "actor_id" },
          note: "the subject's staged import runs die with their account — the staged CSV file stays tenant-side (file_objects row + bytes are tenant artifacts)",
        },
      ],
    },
    // ── People — employee-keyed domain rows (`03` §5) ───────────────
    { table: "lifecycle_events", tenant: "delete", subject: [EMP] },
    {
      table: "terminations",
      tenant: "delete",
      subject: [{ ...EMP, via: { kind: "employment_ids" } }],
    },
    {
      table: "delegations",
      tenant: "delete",
      subject: [
        { scope: "employee", mode: "delete", via: { kind: "delegation_pair" } },
      ],
    },
    { table: "employee_notes", tenant: "delete", subject: [EMP] },
    { table: "emergency_contacts", tenant: "delete", subject: [EMP] },
    { table: "employee_dependants", tenant: "delete", subject: [EMP] },
    { table: "employee_skills", tenant: "delete", subject: [EMP] },
    { table: "employee_qualifications", tenant: "delete", subject: [EMP] },
    {
      table: "compensation_records",
      tenant: "delete",
      // NO selfNull on supersedes_id: the compensation_records CHECK
      // ((reason='correction') = (supersedes_id IS NOT NULL)) rejects
      // the NULL itself. The self-FK is ON DELETE NO ACTION, so a
      // whole-set delete (correction + target in one statement)
      // satisfies the FK — and a subject-scoped delete where the
      // target survives fails LOUDLY, which is the honest outcome.
      subject: [
        {
          ...EMP,
          note: "append-only for app_runtime by grant — the erasure delete is the owner-tier act the grant discipline exists to bound; subject PII is plaintext (R1) so the rows MUST die, never anonymize",
        },
      ],
    },
    { table: "bank_accounts", tenant: "delete", subject: [EMP] },
    { table: "tax_identifiers", tenant: "delete", subject: [EMP] },
    {
      table: "skills",
      tenant: "delete",
      selfNull: ["merged_skill_id"],
    },
    {
      table: "qualification_types",
      tenant: "delete",
      selfNull: ["merged_type_id"],
    },
    { table: "addresses", tenant: "delete", subject: [EMP] },
    {
      table: "employee_documents",
      tenant: "delete",
      subject: [
        {
          ...EMP,
          note: "document rows RESTRICT their file_objects — the file refs are collected before this delete (subject_file_refs)",
        },
      ],
    },
    { table: "scope_group_members", tenant: "delete" },
    // ── Leave + workflow + notifications (P3-T1 — leave.md §6/§7,
    //    `03` §8). FK order: tasks/requests before the instance they
    //    bind, requests before the file_objects they RESTRICT, all
    //    leave_* before leave_types, entitlements before leave_policies.
    {
      table: "workflow_tasks",
      tenant: "delete",
      note: "no subject rule — subject-scope rows die via the instance CASCADE (the leave_request_subject rule on workflow_instances); export emits them WITH the subject's collected instances (the decidedBy/decidedAt/comment decision record is part of the subject's bundle); a MANAGER's erasure parks their assigned/escalated tasks instead — subjectRelease NULLs assignee_employee_id and escalated_to_employee_id to the §7.3/§8.4 parked-or-unresolved state (the requester's approval history is never the assignee's data — their assigned tasks on others' requests neither export nor delete)",
    },
    {
      table: "leave_requests",
      tenant: "delete",
      subject: [
        {
          ...EMP,
          note: "attachment file refs are collected before this delete (subject_file_refs on file_objects covers leave_requests.attachment_file_object_id); the bound workflow_instances die right after — the RESTRICT child-FK unblocks only once the request row is gone",
        },
      ],
    },
    {
      table: "workflow_instances",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "delete",
          via: { kind: "leave_request_subject" },
          note: "the subjectId value-ref can't carry the employee binding — a leave-bound instance dies when its subject leave_request's employee is erased (ids collected BEFORE the requests' delete; the manifest order keeps requests first — the RESTRICT child-FK is the proof). Instances bound to OTHER subject types stay — their own kinds land with their tables",
        },
      ],
    },
    // ── Workflow definition configuration (workflow-reporting §19 —
    //    P5-T1). Scope `tenant` for all four: definitions/versions/graphs
    //    are tenant configuration, not subject data. Runtime rows precede
    //    them above so the future RESTRICT convergence posture can never
    //    block teardown; graph children precede their owning version/
    //    definition, and transitions precede the endpoint nodes they
    //    RESTRICT-reference.
    { table: "workflow_transitions", tenant: "delete" },
    { table: "workflow_nodes", tenant: "delete" },
    { table: "workflow_versions", tenant: "delete" },
    { table: "workflow_definitions", tenant: "delete" },
    // Report executions precede their definitions in FK-safe order
    // (workflow-reporting §§14.1/19 — P5-T7). They carry NO subject delete
    // rule: execution metadata is tenant history retained across subject
    // erasure, while the erasure engine separately purges every unexpired
    // report artifact in the tenant because CSVs are multi-subject derived
    // data and are not row-addressable by employee (the §14.1 [DECIDED]).
    {
      table: "webhook_deliveries",
      tenant: "delete",
      note: "delivery runtime history — no direct subject key; payloads stay inside the linked outbox event row, whose own subject rule handles employee-named transport history",
    },
    {
      table: "webhook_subscriptions",
      tenant: "delete",
      note: "operator endpoint configuration — no subject key; secret material is a tenant-DEK envelope whose key dies via tenant_deks shred",
    },
    {
      table: "record_locks",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "delete",
          via: { kind: "column", column: "record_id" },
          note: "a lock ON the subject's record — record_id is a value ref to a uuid key, so it matches without naming the record type",
        },
        {
          scope: "user",
          mode: "delete",
          via: { kind: "column", column: "holder_id" },
          note: "locks the subject HOLDS on others' records: locks never expire, so one held by an anonymised principal would stay until an admin unlocked it",
        },
      ],
    },
    { table: "report_executions", tenant: "delete" },
    // Report definitions are tenant configuration (workflow-reporting §19).
    { table: "report_definitions", tenant: "delete" },
    {
      table: "leave_adjustments",
      tenant: "delete",
      subject: [
        {
          ...EMP,
          note: "append-only for app_runtime by grant (§14) — the erasure delete is the owner-tier act the grant discipline exists to bound; a subject's correction history is PII-adjacent and dies with them",
        },
      ],
    },
    {
      table: "leave_entitlements",
      tenant: "delete",
      subject: [
        {
          ...EMP,
          note: "append-only for app_runtime by grant (§14) — same posture as compensation_records: the grant ledger dies with the subject (never anonymize — the amounts tie to the person)",
        },
      ],
    },
    { table: "leave_balances", tenant: "delete", subject: [EMP] },
    { table: "leave_policies", tenant: "delete" },
    { table: "leave_types", tenant: "delete" },
    {
      table: "notifications",
      tenant: "delete",
      subject: [
        {
          ...USER_ID,
          note: "the recipient's rows die with the linked user; notifications naming the subject in ANOTHER user's payload stay (the outbox/audit precedent — transport history, not the subject's rows)",
        },
      ],
    },
    {
      table: "notification_preferences",
      tenant: "delete",
      subject: [USER_ID],
    },
    { table: "notification_templates", tenant: "delete" },
    {
      table: "file_objects",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "delete",
          via: { kind: "subject_file_refs" },
          note: "the subject's document/qualification files die as rows AND storage bytes (provider.delete per ref) — files reached only via import_jobs/legal_entities.logo stay tenant-side",
        },
      ],
    },
    // user_roles precedes the employee cluster: the deferred
    // scope_manager FK (adr/0009) RESTRICTs employee deletion while any
    // manager-scoped role survives, and nothing references user_roles —
    // a leaf deletion order is the only FK-safe one. (Subject scope is
    // unaffected: its rules are per-table, and the subjectRelease
    // SET-NULL covers the subject-as-manager case.)
    { table: "user_roles", tenant: "delete", subject: [USER_ID] },
    { table: "employments", tenant: "delete", subject: [EMP] },
    {
      table: "employees",
      tenant: "delete",
      selfNull: ["manager_id"],
      subject: [{ scope: "employee", mode: "delete", via: { kind: "self" } }],
    },
    // D27 Lookup Data is tenant configuration, never subject data. Values
    // precede their parent list because the composite FK RESTRICTs; the
    // pair sits after employee/employment rows so future UUID reference
    // adoption can never invert the FK-safe order.
    { table: "lookup_data_values", tenant: "delete" },
    { table: "lookup_data_lists", tenant: "delete" },
    // ── Identity & access — the linked principal's tenant-owned access
    //    rows (`03` §3; credentials are catalog Account rows, adr/0008)
    {
      table: "authentication_events",
      tenant: "delete",
      subject: [
        {
          ...USER_ID,
          note: "tenant-entry telemetry (ip/user-agent) IS personal data — erasure removes the linked principal's rows (the 'telemetry survives user delete' posture covers lifecycle delete, not cond-12 erasure)",
        },
      ],
    },
    {
      table: "user_tokens",
      tenant: "delete",
      subject: [
        {
          ...EMP,
          note: "pending invite tokens anchored to the subject's employee die — a minted link must never activate post-erasure",
        },
        USER_ID,
      ],
    },
    { table: "scope_groups", tenant: "delete" },
    {
      table: "sessions",
      tenant: "delete",
      subject: [
        {
          ...USER_ID,
          note: "the principal's tenant sessions in THIS tenant die; the Account's platform sessions and its other tenants are untouched (adr/0008)",
        },
      ],
    },
    {
      table: "api_keys",
      tenant: "delete",
      note: "keys belong to their api_user principal (adr/0009), never to the human operator who created them — no created_by subject rule; tenant teardown still removes the tenant's keys",
    },
    { table: "role_permissions", tenant: "delete" },
    { table: "roles", tenant: "delete" },
    { table: "permissions", tenant: "delete" },
    { table: "tenant_settings", tenant: "delete" },
    {
      table: "iso_countries",
      tenant: "exempt",
      reason:
        "P4-T11 ISO-3166-1 reference data is platform-global lookup content replicated into the business schema — it carries no tenant or subject data and survives tenant/subject erasure",
    },
    {
      table: "iso_subdivisions",
      tenant: "exempt",
      reason:
        "P4-T11 ISO-3166-2 reference data is platform-global lookup content replicated into the business schema — it carries no tenant or subject data and survives tenant/subject erasure",
    },
    { table: "security_policies", tenant: "delete" },
    {
      table: "consistency_findings",
      tenant: "delete",
      subject: [
        {
          scope: "employee",
          mode: "delete",
          via: { kind: "column", column: "subject_employee_id" },
          note: "the writer stamps the finding's subject employee on the row (value ref, never an FK) — subject erasure deletes their recorded drift with the subject instead of leaving detail-payload residue; NULL-subject findings are org-level rows with no personal referent",
        },
      ],
      note: "P3-T6's checker journal (leave.md §6.4/§11) — tenant-scoped operational data; employee-scoped findings die with the subject via the column rule",
    },
    // ── Studio config defs (config-engine §15/§17 — P4-T1) ─────────
    // Scope `tenant` for all nine — defs are tenant property, not
    // subject data. FK-safe order: form_fields dies first (RESTRICT →
    // custom_field_definitions gates on it; CASCADE → form_sections),
    // children before their parent version rows. `employees.
    // custom_fields` values ride the host row — no manifest entry.
    { table: "studio_import_operations", tenant: "delete" },
    { table: "form_fields", tenant: "delete" },
    { table: "form_sections", tenant: "delete" },
    { table: "form_definitions", tenant: "delete" },
    { table: "custom_field_definitions", tenant: "delete" },
    // menu_items.parent_item_id is a CASCADE self-FK — a whole-set
    // delete satisfies it inside the cascade; no selfNull needed.
    { table: "menu_items", tenant: "delete" },
    { table: "menu_definitions", tenant: "delete" },
    { table: "dashboard_widgets", tenant: "delete" },
    { table: "dashboard_definitions", tenant: "delete" },
    { table: "theme_tokens", tenant: "delete" },
    { table: "theme_definitions", tenant: "delete" },
    // ── Org tail — RESTRICT chains after the people set (`03` §4) ───
    { table: "positions", tenant: "delete" },
    {
      table: "departments",
      tenant: "delete",
      selfNull: ["parent_department_id"],
    },
    { table: "grades", tenant: "delete" },
    { table: "cost_centers", tenant: "delete" },
    { table: "locations", tenant: "delete" },
    { table: "holidays", tenant: "delete" },
    { table: "holiday_calendars", tenant: "delete" },
    { table: "work_schedules", tenant: "delete" },
    {
      table: "legal_entities",
      tenant: "delete",
      selfNull: ["parent_entity_id"],
    },
    // Principals are the referent of every actor tail and every domain
    // actor FK, so tenant teardown reaches them only after every other
    // business table has released its rows. Their self-references are
    // deliberately NOT selfNull-ed: adr/0009 chose NO ACTION there so
    // the whole principal set can die in one statement. Subject erasure
    // never takes this delete leg — the anonymize rule above is the
    // subject path.
    {
      table: "users",
      tenant: "delete",
      subject: [
        {
          scope: "user",
          mode: "anonymize",
          via: { kind: "self" },
          note: "tenant principals are never hard-deleted at subject scope (adr/0009): contact/display identity is scrubbed, status becomes revoked, platform_user_id clears, and the row survives so every actor FK stays valid; the principal carries no credential (adr/0008), and its membership index row dies via the catalog `membership` rule",
        },
      ],
    },
  ] as const satisfies readonly ErasureTableEntry[],

  /**
   * Catalog/platform tables — platform-global (no RLS); tenant_id
   * where present is a plain Tenant reference. Mirrored against
   * `policy-coverage.json`'s `catalogTables` — the coverage test
   * asserts every catalog table lands here with a disposition.
   *
   * Account scope (adr/0008, 03 §11 — `eraseAccountRows`): array order
   * IS the FK-safe walk — every account-owned child precedes
   * `platform_users` (their FKs are ON DELETE RESTRICT), and the Account
   * row itself is TOMBSTONED (status='deleted', credentials scrubbed),
   * never deleted, so retained `account_auth_events` / `platform_audit_logs`
   * references stay valid.
   */
  catalog: [
    {
      table: "tenants",
      tenant: "tombstone",
      reason:
        "terminal marker — `status='deleting'` + `deleted_at` set (the lifecycle CHECK has no 'deleted' status; the partial slug unique releases the name)",
    },
    {
      table: "tenant_memberships",
      tenant: "delete",
      subject: [
        {
          scope: "user",
          mode: "delete",
          via: { kind: "membership" },
          note: "the anonymised principal's picker row in this tenant dies (anonymised principals have no row); the Account and its other tenants are untouched",
        },
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason:
        "derived Account → tenant picker index — the tenant's rows die with the tenant; rebuildable from principals, never authoritative",
    },
    {
      table: "user_identities",
      tenant: "delete",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason:
        "tenant-scoped corporate identity links (tenant_id set) die with the tenant; global identities (tenant_id NULL) belong to the Account and die only with Account erasure",
    },
    {
      table: "platform_sessions",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason:
        "the Account's global sessions — person-owned, never tenant data (adr/0008); tenant sessions are business rows",
    },
    {
      table: "account_emails",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason: "the Account's addresses — person-owned, never tenant data",
    },
    {
      table: "account_tokens",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason: "the Account's reset/verify/change tokens — person-owned",
    },
    {
      table: "account_password_history",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
          note: "append-only for app_runtime by grant — the Account-erasure delete is the owner-tier act the grant bounds",
        },
      ],
      reason: "the Account's credential history — person-owned",
    },
    {
      table: "mfa_recovery_codes",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason: "the Account's MFA recovery codes — person-owned",
    },
    {
      table: "platform_operator_grants",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "delete",
          via: { kind: "column", column: "platform_user_id" },
        },
      ],
      reason:
        "operator authority on an Account — platform-owned, never tenant data",
    },
    {
      table: "account_auth_events",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "anonymize",
          via: { kind: "account_auth_identity" },
          note: "global login telemetry is retained (the lockout/security record keeps its FK to the tombstoned Account) but email_attempted — the one free-text identity column — is scrubbed, including misses that recorded one of the Account's addresses",
        },
      ],
      reason:
        "global login telemetry — Account-scoped, never tenant data (tenant entry lands in business.authentication_events)",
    },
    {
      table: "platform_users",
      tenant: "exempt",
      subject: [
        {
          scope: "account",
          mode: "anonymize",
          via: { kind: "self" },
          note: "TOMBSTONE, never a row delete (03 §11): status='deleted', password_hash/totp_secret/password_profile_* NULL, mfa_enabled=false, display_name scrubbed — retained auth events and audit rows keep a valid reference",
        },
      ],
      reason:
        "Accounts belong to people, not tenants (14 §2) — tenant erasure leaves them; Account erasure is the separate operator path",
    },
    {
      table: "platform_deks",
      tenant: "exempt",
      reason:
        "platform-scope key material (purpose 'account-mfa') — every Account's TOTP ciphertext depends on it; never shredded by tenant or Account erasure",
    },
    {
      table: "entitlements",
      tenant: "delete",
      reason: "plan/license rows are the tenant's — export covers them",
    },
    {
      table: "usage_records",
      tenant: "delete",
      reason: "metering rows are the tenant's — export covers them",
    },
    {
      table: "provisioning_jobs",
      tenant: "delete",
      reason: "the tenant's provisioning ledger — part of the export",
    },
    {
      table: "tenant_deks",
      tenant: "shred",
      reason:
        "crypto-shred via TenantDekService.shred — wrapped key material dies with the tenant (the cond-12 primitive); subject erasure NEVER shreds (other subjects' ciphertext depends on it)",
    },
    {
      table: "platform_audit_logs",
      tenant: "exempt",
      reason:
        "the GLOBAL operator chain — records the erasure itself (tenant.dek.*/tenant.erase.*/account.erase actions, `14` §6); deleting it would be the tamper the append-only posture exists to bound; Account erasure never touches it",
    },
    {
      table: "platform_settings",
      tenant: "exempt",
      reason: "deployment-global config — not tenant-keyed",
    },
    {
      table: "schema_migrations",
      tenant: "exempt",
      reason: "the migration ledger — platform-internal, owner-only",
    },
  ] as const satisfies readonly ErasureTableEntry[],

  /**
   * Inbound pointer release — SET NULL where the column equals the
   * subject, run BEFORE the subject's own row dies (RESTRICT on
   * employees.manager_id/employments.manager_id; semantic release on
   * the value refs). The surviving row keeps its data — the dangling
   * pointer is the scrub.
   */
  subjectRelease: [
    { scope: "employee", table: "employees", column: "manager_id" },
    { scope: "employee", table: "employments", column: "manager_id" },
    { scope: "employee", table: "departments", column: "manager_id" },
    { scope: "employee", table: "user_roles", column: "scope_manager_id" },
    // leave.md §7.3 — a manager's erasure parks their assigned
    // approval tasks (NULL = the recorded parked state) rather than
    // deleting the requester's approval history; tasks bound to the
    // subject's OWN requests die via the instance cascade anyway.
    {
      scope: "employee",
      table: "workflow_tasks",
      column: "assignee_employee_id",
    },
    // workflow-reporting §8.4 — escalation records the secondary
    // employee authority by the same inbound value-ref posture. Erasing
    // that employee releases the pointer too; the unresolved escalation
    // then falls back to the override-permission pool exactly as a
    // never-resolved escalation does.
    {
      scope: "employee",
      table: "workflow_tasks",
      column: "escalated_to_employee_id",
    },
  ] as const satisfies readonly ErasureSubjectRelease[],

  /**
   * Encrypted columns exported DECRYPTED under the tenant DEK (the
   * export is the subject's data in usable form — `dek1.` ciphertext
   * in the artifact would be useless). Decrypt is gated to the
   * operator path — never a runtime API surface (`EncryptedField`
   * names the closed union; webhook/integration tables register when
   * they land).
   */
  encryptedColumns: {
    "bank_accounts.account_number": "bank_accounts.account_number",
    "bank_accounts.routing_code": "bank_accounts.routing_code",
    "tax_identifiers.value": "tax_identifiers.value",
  } as const,
} as const;

export type ErasureManifest = typeof ERASURE_MANIFEST;

/** Widened views over the literal tuples — consumers iterate these so
 *  optional fields (`subject`/`selfNull`/`reason`) resolve on every
 *  entry. */
export const ERASURE_BUSINESS_ENTRIES: readonly ErasureTableEntry[] =
  ERASURE_MANIFEST.business;
export const ERASURE_CATALOG_ENTRIES: readonly ErasureTableEntry[] =
  ERASURE_MANIFEST.catalog;

/** `delete`-disposition business tables in manifest order — the
 *  tenant teardown + fixture teardown + export table list all derive
 *  from this one enumeration. */
export const TENANT_DELETE_TABLES: readonly string[] =
  ERASURE_BUSINESS_ENTRIES.filter((e) => e.tenant === "delete").map(
    (e) => e.table,
  );
