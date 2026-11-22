CREATE TABLE departments (
  id        text PRIMARY KEY,
  tenant_id text NOT NULL,
  name      text NOT NULL
);

CREATE TABLE employees (
  id            text PRIMARY KEY,
  tenant_id     text NOT NULL,
  first_name    text NOT NULL,
  last_name     text NOT NULL,
  email         text NOT NULL,
  department_id text REFERENCES departments(id)
);
