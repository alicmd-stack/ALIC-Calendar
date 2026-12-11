-- Down for 20260322443500 (kids messages by text and to a specific family).
--
-- Drops the new functions. The log's new COLUMNS are kept on purpose: they
-- hold the record of texts already sent, and the old screen and old
-- functions ignore them. The family check goes back to the five family
-- codes as NOT VALID, so rows already logged as 'specific' are kept.
-- Revert the web app first (the old screen does not call these functions).
BEGIN;
DROP FUNCTION IF EXISTS church.kids_messages_log(UUID, INTEGER);
DROP FUNCTION IF EXISTS church.kids_send_message(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[], TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS church.kids_message_preview(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[]);
DROP FUNCTION IF EXISTS church.kids_message_check_selection(TEXT, TEXT, INTEGER, UUID[], UUID[]);
DROP FUNCTION IF EXISTS church.kids_message_find(UUID, TEXT);
DROP FUNCTION IF EXISTS church.kids_message_reach(UUID, INTEGER);
DROP FUNCTION IF EXISTS church.kids_message_targets(UUID, TEXT, INTEGER, UUID[], UUID[]);
DROP FUNCTION IF EXISTS church.kids_message_sms_body(TEXT);
ALTER TABLE church.kids_family_messages DROP CONSTRAINT IF EXISTS kids_family_messages_family_check;
ALTER TABLE church.kids_family_messages ADD CONSTRAINT kids_family_messages_family_check
  CHECK (family = ANY (ARRAY['all', 'member', 'regular_attendee', 'visitor', 'not_recorded'])) NOT VALID;
-- Queued texts that should not go out after a rollback:
-- UPDATE church.notification_log SET status = 'skipped', error = 'cancelled: rollback 443500'
--  WHERE kind = 'kids_family_message' AND channel = 'sms' AND status = 'queued';
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20260322443500';
COMMIT;
