CREATE TABLE threshold_enrollment_request (
  id TEXT PRIMARY KEY NOT NULL,
  vault_id TEXT NOT NULL,
  epoch INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  proof_key TEXT NOT NULL,
  delivery_key TEXT NOT NULL,
  nonce TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  rejected_at INTEGER,
  UNIQUE (vault_id, nonce),
  UNIQUE (vault_id, device_id)
);
CREATE INDEX threshold_enrollment_subject_time ON threshold_enrollment_request(vault_id,subject,created_at);
CREATE INDEX threshold_enrollment_expiry ON threshold_enrollment_request(expires_at);
