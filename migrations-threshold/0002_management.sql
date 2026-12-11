CREATE TABLE threshold_management (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  vault_id TEXT NOT NULL,
  epoch INTEGER NOT NULL CHECK (epoch = 1),
  public_key TEXT NOT NULL,
  sealed_share TEXT NOT NULL,
  iv TEXT NOT NULL,
  installed_by TEXT NOT NULL
);
