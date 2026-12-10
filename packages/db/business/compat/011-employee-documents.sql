-- vN−1 query surface — employee_documents pre-idempotency_key shape: the document
-- bind INSERT (idempotency_key did not exist — the employee_documents consolidation carries it for
-- `13` §5 ESS upload dedupe) + the document list read + the archive
-- (soft-delete) UPDATE.
INSERT INTO business.employee_documents
  (tenant_id, employee_id, file_object_id, document_type)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   (SELECT id FROM business.file_objects
     WHERE original_name = 'compat-probe.pdf'),
   'other');

SELECT id, employee_id, file_object_id, document_type,
       issuing_country, expiry_date, sensitive, created_at,
       updated_at, created_by, deleted_at, purged_at
  FROM business.employee_documents
 WHERE deleted_at IS NULL
 ORDER BY created_at;

UPDATE business.employee_documents
   SET deleted_at = now()
 WHERE file_object_id = (SELECT id FROM business.file_objects
                          WHERE original_name = 'compat-probe.pdf')
   AND deleted_at IS NULL;
