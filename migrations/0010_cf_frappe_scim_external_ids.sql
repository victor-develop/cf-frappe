CREATE TABLE IF NOT EXISTS cf_frappe_scim_external_ids (
  tenant_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, external_id)
);
