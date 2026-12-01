-- P4-T8 review: key-matched overrides of route-less builtin menu items are
-- display-only rows and therefore have no route of their own. Tenant-authored
-- new links still require a registry route at the write-validation layer.
ALTER TABLE business.menu_items
  ALTER COLUMN route_id DROP NOT NULL;
