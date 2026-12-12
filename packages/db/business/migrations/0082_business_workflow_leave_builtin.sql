-- 0082 · target: business · kind: DML — tenant-scoped workflow conversion
-- workflow-reporting §7 steps 2–3: mint the built-in leave.request
-- definition + published v1 graph for every tenant, then pin every
-- existing Phase-3 runtime row to that graph. This is a conversion, not
-- a parallel run: no task is re-minted, no decision replayed, and no
-- notification re-emitted. The updates are idempotent conversion writes —
-- already-pinned rows are untouched, and a re-run converges to a no-op.
-- Conversion is tenant automation, so every minted or converted row stamps
-- the constant system principal (adr/0009), not NULL.
DO $$
DECLARE
  tenant uuid;
  definition_id uuid;
  version_id uuid;
  trigger_node uuid;
  approval_node uuid;
  apply_node uuid;
  notify_approved_node uuid;
  complete_node uuid;
  notify_rejected_node uuid;
  reject_node uuid;
BEGIN
  -- Tombstoned tenants (status='deleting' — the erasure terminal
  -- marker) are excluded: their business rows were deleted by the
  -- erasure walk and the conversion must never recreate rows there.
  -- Suspended/provisioning tenants keep their data and convert normally.
  FOR tenant IN SELECT id FROM catalog.tenants WHERE status <> 'deleting' LOOP
    PERFORM set_config('app.current_tenant_id', tenant::text, true);

    -- PR-B introduces the per-tenant system principal in the same migration
    -- sequence that performs this conversion. Provisioning still seeds it
    -- first for NEW tenants; this convergent insert is the upgrade-time
    -- guarantee for tenants that already existed when 0082 ran. The
    -- pre-PR-C password_hash column is still mandatory, so the row carries
    -- the same well-formed-but-unusable argon2id placeholder provisioning
    -- uses — never a real credential. created_by is the principal itself.
    INSERT INTO business.users
      (tenant_id, id, user_type, platform_user_id, is_visible,
       email, normalized_email, password_hash, display_name, status,
       created_by)
    VALUES
      (tenant, '00000000-0000-0000-0000-000000000001', 'system_job', NULL, false,
       NULL, NULL,
       '$argon2id$v=19$m=65536,t=3,p=4$b+J4iARNfe3P59DuRMNlfw$JIZwfwBSHQj45pwWGAgHgDEaZoCvSY99gCohG49c8xk',
       'System Job', 'active', '00000000-0000-0000-0000-000000000001')
    ON CONFLICT DO NOTHING;

    INSERT INTO business.workflow_definitions
      (tenant_id, key, name, description, type, subject_type, created_by)
    VALUES
      (tenant, 'leave-request', 'Leave request approval',
       'Built-in Phase-3 leave approval flow converted to a pinned workflow graph.',
       'leave.request', 'leaveRequest', '00000000-0000-0000-0000-000000000001')
    ON CONFLICT (tenant_id, type) DO NOTHING;

    SELECT id INTO definition_id
      FROM business.workflow_definitions
     WHERE tenant_id = tenant
       AND type = 'leave.request'
     LIMIT 1;
    IF definition_id IS NULL THEN
      RAISE EXCEPTION 'leave.request workflow definition missing after ensure for tenant %', tenant;
    END IF;

    INSERT INTO business.workflow_versions
      (tenant_id, workflow_definition_id, version, schema_version, status,
       published_at, published_by, created_by)
    VALUES
      (tenant, definition_id, 1, 1, 'published', now(),
       '00000000-0000-0000-0000-000000000001',
       '00000000-0000-0000-0000-000000000001')
    ON CONFLICT (tenant_id, workflow_definition_id, version) DO NOTHING;

    SELECT id INTO version_id
      FROM business.workflow_versions
     WHERE tenant_id = tenant
       AND workflow_definition_id = definition_id
       AND version = 1
     LIMIT 1;
    IF version_id IS NULL THEN
      RAISE EXCEPTION 'leave.request workflow v1 missing after ensure for tenant %', tenant;
    END IF;

    INSERT INTO business.workflow_nodes
      (tenant_id, workflow_version_id, key, type, config, schema_version, created_by)
    VALUES
      (tenant, version_id, 'leave-requested', 'trigger',
       '{"eventType":"leave.requested","delivery":"transactional"}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'manager-approval', 'approval',
       '{"assignee":{"type":"subject-manager"}}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'apply-approval', 'update-field',
       '{"target":"leave.request.apply-approval","value":null}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'notify-approved', 'notification',
       '{"templateKey":"leave.approved","recipients":[{"type":"requester"}]}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'approved', 'complete',
       '{"outcome":"approved"}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'notify-rejected', 'notification',
       '{"templateKey":"leave.rejected","recipients":[{"type":"requester"}]}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, 'rejected', 'reject',
       '{"reason":"Leave request rejected"}'::jsonb, 1,
       '00000000-0000-0000-0000-000000000001')
    ON CONFLICT (tenant_id, workflow_version_id, key) DO NOTHING;

    SELECT id INTO trigger_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'leave-requested';
    SELECT id INTO approval_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'manager-approval';
    SELECT id INTO apply_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'apply-approval';
    SELECT id INTO notify_approved_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'notify-approved';
    SELECT id INTO complete_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'approved';
    SELECT id INTO notify_rejected_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'notify-rejected';
    SELECT id INTO reject_node FROM business.workflow_nodes
     WHERE tenant_id = tenant AND workflow_version_id = version_id AND key = 'rejected';

    IF trigger_node IS NULL OR approval_node IS NULL OR apply_node IS NULL
       OR notify_approved_node IS NULL OR complete_node IS NULL
       OR notify_rejected_node IS NULL OR reject_node IS NULL THEN
      RAISE EXCEPTION 'leave.request workflow v1 nodes incomplete for tenant %', tenant;
    END IF;

    INSERT INTO business.workflow_transitions
      (tenant_id, workflow_version_id, from_node_id, to_node_id, outcome,
       schema_version, created_by)
    VALUES
      (tenant, version_id, trigger_node, approval_node, 'always', 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, approval_node, apply_node, 'approved', 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, apply_node, notify_approved_node, 'always', 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, notify_approved_node, complete_node, 'always', 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, approval_node, notify_rejected_node, 'rejected', 1,
       '00000000-0000-0000-0000-000000000001'),
      (tenant, version_id, notify_rejected_node, reject_node, 'always', 1,
       '00000000-0000-0000-0000-000000000001')
    ON CONFLICT (tenant_id, workflow_version_id, from_node_id, outcome) DO NOTHING;

    -- Runtime backfill. The context is a bounded witness: subject identity,
    -- the best available mint-time-shaped fact projection, and an explicit
    -- legacyBackfill marker. The trigger event id is unknown for pre-P5
    -- history and is honestly NULL; conditions are never evaluated against
    -- these rows because the built-in graph contains no condition node.
    UPDATE business.workflow_instances wi
       SET workflow_definition_id = definition_id,
           workflow_version_id = version_id,
           current_node_id = CASE WHEN wi.status = 'pending' THEN approval_node ELSE NULL END,
           context = jsonb_build_object(
             'trigger', jsonb_build_object(
               'eventId', NULL,
               'eventType', 'leave.requested',
               'delivery', 'transactional',
               'occurredAt', wi.created_at
             ),
             'subject', jsonb_build_object('type', wi.subject_type, 'id', wi.subject_id),
             'facts', jsonb_build_object(
               'subjectEmployeeId', lr.employee_id,
               'requesterUserId', e.user_id,
               'leaveTypeId', lr.leave_type_id,
               'leaveTypeCode', lt.code,
               'leaveTypeUnit', lt.unit,
               'unit', lr.unit,
               'amount', lr.amount::double precision,
               'hours', lr.hours::double precision,
               'startDate', lr.start_date,
               'endDate', lr.end_date,
               'startHalf', lr.start_half,
               'endHalf', lr.end_half,
               'requiresAttachment', coalesce(lt.requires_attachment, false),
               'hasAttachment', lr.attachment_file_object_id IS NOT NULL,
               'managerEmployeeId', em.manager_id
             ),
             'nodes', '{}'::jsonb,
             'migration', jsonb_build_object('legacyBackfill', true, 'migration', '0082')
           ),
           updated_by = '00000000-0000-0000-0000-000000000001',
           updated_at = now(),
           rowversion = wi.rowversion + 1
      FROM business.leave_requests lr
      LEFT JOIN business.leave_types lt
        ON lt.tenant_id = lr.tenant_id AND lt.id = lr.leave_type_id
      LEFT JOIN business.employees e
        ON e.tenant_id = lr.tenant_id AND e.id = lr.employee_id
      LEFT JOIN business.employments em
        ON em.tenant_id = lr.tenant_id AND em.employee_id = lr.employee_id
       AND em.status = 'active'
     WHERE wi.tenant_id = tenant
       AND wi.type = 'leave.request'
       AND wi.subject_type = 'leaveRequest'
       AND wi.subject_id = lr.id
       AND wi.workflow_definition_id IS NULL;

    -- Dangling legacy subjects still pin. §6.4 already journals the dangling
    -- subject as drift; conversion must not strand the workflow row itself in
    -- the NULL-pin legacy shape. Facts honestly degrade to NULLs — no employee
    -- or type data is invented.
    UPDATE business.workflow_instances wi
       SET workflow_definition_id = definition_id,
           workflow_version_id = version_id,
           current_node_id = CASE WHEN wi.status = 'pending' THEN approval_node ELSE NULL END,
           context = jsonb_build_object(
             'trigger', jsonb_build_object(
               'eventId', NULL,
               'eventType', 'leave.requested',
               'delivery', 'transactional',
               'occurredAt', wi.created_at
             ),
             'subject', jsonb_build_object('type', wi.subject_type, 'id', wi.subject_id),
             'facts', jsonb_build_object(
               'subjectEmployeeId', NULL,
               'requesterUserId', NULL,
               'leaveTypeId', NULL,
               'leaveTypeCode', NULL,
               'leaveTypeUnit', NULL,
               'unit', NULL,
               'amount', NULL,
               'hours', NULL,
               'startDate', NULL,
               'endDate', NULL,
               'startHalf', NULL,
               'endHalf', NULL,
               'requiresAttachment', false,
               'hasAttachment', false,
               'managerEmployeeId', NULL
             ),
             'nodes', '{}'::jsonb,
             'migration', jsonb_build_object('legacyBackfill', true, 'migration', '0082', 'danglingSubject', true)
           ),
           updated_by = '00000000-0000-0000-0000-000000000001',
           updated_at = now(),
           rowversion = wi.rowversion + 1
     WHERE wi.tenant_id = tenant
       AND wi.type = 'leave.request'
       AND wi.subject_type = 'leaveRequest'
       AND wi.workflow_definition_id IS NULL;

    UPDATE business.workflow_tasks wt
       SET workflow_node_id = approval_node,
           updated_by = '00000000-0000-0000-0000-000000000001',
           updated_at = now(),
           rowversion = wt.rowversion + 1
      FROM business.workflow_instances wi
     WHERE wt.tenant_id = tenant
       AND wi.tenant_id = tenant
       AND wt.workflow_instance_id = wi.id
       AND wi.type = 'leave.request'
       AND wi.subject_type = 'leaveRequest'
      
AND wt.workflow_node_id IS NULL;
  END LOOP;
  PERFORM set_config('app.current_tenant_id', '', true);
END $$;
