CREATE TABLE employee_notes (
  id          text PRIMARY KEY,
  tenant_id   text NOT NULL,
  employee_id text NOT NULL REFERENCES employees(id),
  body        text NOT NULL
);
