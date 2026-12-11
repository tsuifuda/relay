ALTER TABLE sharing_management ADD COLUMN recovery_ready INTEGER NOT NULL DEFAULT 0 CHECK (recovery_ready IN (0, 1));
