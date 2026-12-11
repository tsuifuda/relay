CREATE TABLE sharing_management (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  revision INTEGER NOT NULL DEFAULT 0,
  vault_id TEXT NOT NULL,
  epoch INTEGER NOT NULL DEFAULT 1,
  owner_subject TEXT NOT NULL,
  owner_device TEXT NOT NULL,
  owner_proof TEXT,
  reference TEXT,
  recovery_device TEXT,
  updated_by TEXT NOT NULL
);
