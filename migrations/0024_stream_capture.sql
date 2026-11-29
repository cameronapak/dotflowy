-- Incoming capture connections use the existing personal-key lifecycle.
ALTER TABLE capture_key ADD COLUMN captureSource TEXT;
ALTER TABLE capture_key ADD COLUMN captureTimeZone TEXT;
ALTER TABLE capture_key ADD COLUMN lastCaptureAt INTEGER;
