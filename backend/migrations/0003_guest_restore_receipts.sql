-- A bounded receipt is authenticated by the new private bearer itself.
-- Preserve existing guest profiles, outstanding codes and score records.
ALTER TABLE guest_profiles ADD COLUMN recovery_used_hash TEXT;
ALTER TABLE guest_profiles ADD COLUMN recovery_retry_until INTEGER;
CREATE INDEX guest_receipt_exp ON guest_profiles(recovery_retry_until)
  WHERE recovery_retry_until IS NOT NULL;
