-- vN−1 query surface — file_objects pre-quarantined_at shape: the upload INSERT
-- (quarantined_at did not exist — the file_objects consolidation carries it for the 30-day
-- quarantine-purge sweep) + the document-pipeline reads + the scan
-- verdict UPDATE.
INSERT INTO business.file_objects
  (tenant_id, bucket, original_name, mime_declared, mime_detected,
   size_bytes, status, uploaded_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'documents', 'compat-probe.pdf', 'application/pdf',
   'application/pdf', 1024, 'uploaded', NULL);

UPDATE business.file_objects
   SET status = 'clean'
 WHERE original_name = 'compat-probe.pdf';

SELECT id, storage_key, bucket, original_name, mime_declared,
       mime_detected, size_bytes, status, uploaded_by, created_at
  FROM business.file_objects
 ORDER BY created_at;
