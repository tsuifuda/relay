-- Apply separately to the verification sharing database only, after migrations-sharing.
-- Safe to apply to an existing verification database without replacing records.
CREATE TABLE IF NOT EXISTS verify_records (
  vault_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  row_json TEXT NOT NULL,
  ready INTEGER NOT NULL DEFAULT 0 CHECK (ready IN (0, 1)),
  PRIMARY KEY (vault_id, record_id)
);
