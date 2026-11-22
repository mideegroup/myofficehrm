CREATE VIEW v_employee_directory AS
  SELECT e.id, e.tenant_id, e.first_name, e.last_name, e.email,
         d.name AS department_name
  FROM employees e
  LEFT JOIN departments d ON d.id = e.department_id;
