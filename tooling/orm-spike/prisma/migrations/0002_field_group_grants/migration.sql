CREATE TABLE field_group_grants (
  id          text    PRIMARY KEY,
  tenant_id   text    NOT NULL,
  role_name   text    NOT NULL,
  field_group text    NOT NULL,
  can_read    boolean NOT NULL,
  can_write   boolean NOT NULL
);
