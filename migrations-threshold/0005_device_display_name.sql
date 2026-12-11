-- Existing approvals, pending requests, and cryptographic keys stay intact.
ALTER TABLE threshold_enrollment_request ADD COLUMN display_name TEXT;
ALTER TABLE threshold_device ADD COLUMN display_name TEXT;
ALTER TABLE threshold_enrollment_request DROP COLUMN email;
ALTER TABLE threshold_device DROP COLUMN enrollment_email;
