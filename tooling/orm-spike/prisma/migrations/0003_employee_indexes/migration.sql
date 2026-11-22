CREATE INDEX employees_tenant_idx ON employees (tenant_id);
CREATE INDEX employees_department_idx ON employees (department_id);
CREATE INDEX field_group_grants_role_idx
  ON field_group_grants (tenant_id, role_name, field_group);
