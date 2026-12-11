ALTER TABLE threshold_device ADD COLUMN enrollment_email TEXT;
UPDATE threshold_device AS d SET enrollment_email=(
  SELECT e.email FROM threshold_enrollment_request e
  WHERE e.vault_id=d.vault_id AND e.device_id=d.device_id AND e.subject=d.subject
    AND e.proof_key=d.proof_key AND e.delivery_key=d.delivery_key
);
