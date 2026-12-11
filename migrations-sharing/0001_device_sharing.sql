CREATE TABLE sharing_device (
  vault_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  proof_key TEXT NOT NULL,
  recipient_key TEXT NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY (vault_id, device_id),
  UNIQUE (vault_id, proof_key),
  UNIQUE (vault_id, recipient_key)
);
CREATE TABLE sharing_delivery (
  vault_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  source_id TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  recipient_key TEXT NOT NULL,
  device_public TEXT NOT NULL,
  enc TEXT NOT NULL,
  ct TEXT NOT NULL,
  PRIMARY KEY (vault_id, device_id, epoch)
);
