-- vN−1 query surface — the §2.3 sensitive row set (P2-T10):
-- compensation_records INSERT + the compensation_records.effective_to recorded seam (the only
-- writable column post-insert is effective_to — the window-close the
-- column grant bounds) + bank_accounts + tax_identifiers shapes.
INSERT INTO business.compensation_records
  (tenant_id, employee_id, effective_from, amount_minor,
   currency_code, pay_frequency, reason)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   '2025-01-01', 100000000, 'LKR', 'monthly', 'hire');

SELECT id, employee_id, effective_from, effective_to, amount_minor,
       currency_code, pay_frequency, reason, supersedes_id, actor_id,
       created_at
  FROM business.compensation_records
 ORDER BY effective_from;

UPDATE business.compensation_records
   SET effective_to = '2025-12-31'
 WHERE employee_id = (SELECT id FROM business.employees
                       WHERE employee_number_normalized = 'COMPAT-1')
   AND effective_to IS NULL;

INSERT INTO business.bank_accounts
  (tenant_id, employee_id, account_holder, account_number,
   account_number_last4, is_primary)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'Compat Probe', 'compat-not-a-real-account', '0000', true);

SELECT id, employee_id, account_holder, account_number,
       account_number_last4, routing_code, bank_name, currency_code,
       is_primary, created_at, updated_at
  FROM business.bank_accounts
 ORDER BY created_at;

-- `value` is ciphertext in product writes (SensitiveRepository seals
-- app-side); the probe exercises the ROW shape, so a clearly-fake
-- plaintext stands in.
INSERT INTO business.tax_identifiers
  (tenant_id, employee_id, country, type, value)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'LK', 'taxId', 'compat-not-a-real-value');

SELECT id, employee_id, country, type, value, expiry_date, created_at
  FROM business.tax_identifiers
 ORDER BY created_at;
