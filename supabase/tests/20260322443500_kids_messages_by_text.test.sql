-- Assertions for 20260322443500, inside BEGIN/ROLLBACK.
--
-- One family we control: Mum (email + textable mobile), Dad (mobile, replied
-- STOP), Aunt (no email, no phone), one child. Nothing here is dispatched:
-- the rows are queued inside a transaction that is rolled back.

CREATE TEMP TABLE t AS
SELECT 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'::UUID AS md,
       (SELECT g.user_id FROM church.module_grants g
         WHERE g.organization_id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
           AND g.permission = 'kids_admin' LIMIT 1) AS admin_u;

DO $setup$
DECLARE _md UUID; _h UUID; _mum UUID; _dad UUID; _aunt UUID; _kid UUID;
BEGIN
  SELECT md INTO _md FROM t;
  IF (SELECT admin_u FROM t) IS NULL THEN RAISE EXCEPTION 'FAIL 0: no kids_admin in MD'; END IF;
  PERFORM set_config('request.jwt.claim.sub', (SELECT admin_u::TEXT FROM t), true);

  INSERT INTO church.households (organization_id, name)
    VALUES (_md, 'ZZ Text Family') RETURNING id INTO _h;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child, email, notify_by_email, phone)
    VALUES (_md, 'ZZTMum', 'Textfam', false, 'zztmum@example.test', true, '(240) 555-0601') RETURNING id INTO _mum;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child, phone, sms_opted_out_at)
    VALUES (_md, 'ZZTDad', 'Textfam', false, '240-555-0602', now()) RETURNING id INTO _dad;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child)
    VALUES (_md, 'ZZTAunt', 'Textfam', false) RETURNING id INTO _aunt;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child)
    VALUES (_md, 'ZZTKid', 'Textfam', true) RETURNING id INTO _kid;
  INSERT INTO church.household_members (organization_id, household_id, person_id, household_role, is_primary_household)
    VALUES (_md, _h, _mum, 'head', true), (_md, _h, _dad, 'spouse', true),
           (_md, _h, _aunt, 'other', true), (_md, _h, _kid, 'child', true);

  ALTER TABLE t ADD COLUMN h UUID; ALTER TABLE t ADD COLUMN mum UUID;
  ALTER TABLE t ADD COLUMN dad UUID; ALTER TABLE t ADD COLUMN aunt UUID;
  UPDATE t SET h = _h, mum = _mum, dad = _dad, aunt = _aunt;
  RAISE NOTICE 'PASS 0: setup';
END $setup$;

-- 1. Find, preview, and the text a parent gets.
DO $one$
DECLARE _r RECORD; _p RECORD; _n INT;
BEGIN
  SELECT * INTO _r FROM t;
  PERFORM set_config('request.jwt.claim.sub', _r.admin_u::TEXT, true);

  SELECT count(*) INTO _n FROM church.kids_message_find(_r.md, 'Textfam') f
   WHERE f.kind = 'household' AND f.id = _r.h;
  IF _n <> 1 THEN RAISE EXCEPTION 'FAIL 1a: the family is not found by name'; END IF;
  SELECT count(*) INTO _n FROM church.kids_message_find(_r.md, '555-0601') f
   WHERE f.kind = 'person' AND f.id = _r.mum AND f.phone_last4 = '0601';
  IF _n <> 1 THEN RAISE EXCEPTION 'FAIL 1b: Mum is not found by phone'; END IF;
  RAISE NOTICE 'PASS 1a-b: found by name and by phone, phone shown as last 4';

  SELECT * INTO _p FROM church.kids_message_preview(_r.md, 'both', NULL, NULL, NULL, ARRAY[_r.h]);
  IF (_p.emails, _p.texts, _p.opted_out, _p.no_way) <> (1, 1, 1, 2) THEN
    RAISE EXCEPTION 'FAIL 1c: preview % / % / % / %, wanted 1 email, 1 text, 1 opted out, 2 unreachable',
      _p.emails, _p.texts, _p.opted_out, _p.no_way;
  END IF;
  RAISE NOTICE 'PASS 1c: both = 1 email, 1 text (Dad opted out), Dad+Aunt unreachable by text';

  IF church.kids_message_sms_body('Hello') <> E'ALIC Children Ministry: Hello\nReply STOP to opt out.' THEN
    RAISE EXCEPTION 'FAIL 1d: the text body changed';
  END IF;
  RAISE NOTICE 'PASS 1d: prefix and STOP line';
END $one$;

-- 2. Send to the family by text and email; exactly what was previewed.
DO $two$
DECLARE _r RECORD; _s RECORD; _n INT;
BEGIN
  SELECT * INTO _r FROM t;
  PERFORM set_config('request.jwt.claim.sub', _r.admin_u::TEXT, true);
  SELECT * INTO _s FROM church.kids_send_message(_r.md, 'both', NULL, NULL, NULL, ARRAY[_r.h],
    'ZZ subject', 'ZZ body', 'ZZ text');
  IF (_s.emails, _s.texts, _s.families) <> (1, 1, 1) THEN
    RAISE EXCEPTION 'FAIL 2a: sent % emails, % texts, % families', _s.emails, _s.texts, _s.families;
  END IF;
  SELECT count(*) INTO _n FROM church.notification_log n
   WHERE n.family_message_id = _s.message_id AND n.channel = 'sms'
     AND n.recipient_person_id = _r.mum
     AND n.body = E'ALIC Children Ministry: ZZ text\nReply STOP to opt out.';
  IF _n <> 1 THEN RAISE EXCEPTION 'FAIL 2b: the text to Mum is not queued as expected'; END IF;
  SELECT count(*) INTO _n FROM church.notification_log n
   WHERE n.family_message_id = _s.message_id AND n.recipient_person_id = _r.dad;
  IF _n <> 0 THEN RAISE EXCEPTION 'FAIL 2c: Dad replied STOP and was still queued'; END IF;
  RAISE NOTICE 'PASS 2a-c: 1 email + 1 text to Mum, nothing to Dad (STOP)';

  PERFORM 1 FROM church.kids_messages_log(_r.md) l
   WHERE l.id = _s.message_id AND l.channel = 'both' AND l.family = 'specific'
     AND l.texts = 1 AND l.emails = 1 AND l.to_names = 'ZZ Text Family' AND l.sent_by_name IS NOT NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL 2d: the log does not show it'; END IF;
  RAISE NOTICE 'PASS 2d: logged with channel, counts, who it went to and who sent it';

  BEGIN
    PERFORM church.kids_send_message(_r.md, 'both', NULL, NULL, NULL, ARRAY[_r.h],
      'ZZ subject', 'ZZ body', 'ZZ text');
    RAISE EXCEPTION 'FAIL 2e: sent twice';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'already_sent' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 2e: a second press is refused';
  END;
END $two$;

-- 3. Refusals.
DO $three$
DECLARE _r RECORD;
BEGIN
  SELECT * INTO _r FROM t;
  PERFORM set_config('request.jwt.claim.sub', _r.admin_u::TEXT, true);

  BEGIN  -- Dad alone by text: he replied STOP, so nobody.
    PERFORM church.kids_send_message(_r.md, 'sms', NULL, NULL, ARRAY[_r.dad], NULL, NULL, NULL, 'x');
    RAISE EXCEPTION 'FAIL 3a: texted a parent who replied STOP';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'no_recipients' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 3a: STOP means no text, and nothing is logged';
  END;

  BEGIN
    PERFORM church.kids_send_message(_r.md, 'sms', NULL, NULL, NULL, ARRAY[_r.h], NULL, NULL, repeat('x', 481));
    RAISE EXCEPTION 'FAIL 3b: a 481-character text was accepted';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'invalid_sms' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 3b: text length is limited';
  END;

  BEGIN
    PERFORM church.kids_send_message(_r.md, 'email', 'all', NULL, ARRAY[_r.mum], NULL, 's', 'b', NULL);
    RAISE EXCEPTION 'FAIL 3c: a family choice and a pick at once';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'invalid_selection' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 3c: families OR specific people, not both';
  END;

  -- Not a kids admin.
  PERFORM set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000000', true);
  BEGIN
    PERFORM church.kids_send_message(_r.md, 'sms', NULL, NULL, NULL, ARRAY[_r.h], NULL, NULL, 'x');
    RAISE EXCEPTION 'FAIL 3d: a non-admin sent';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS 3d: only kids admins';
  END;
  BEGIN
    PERFORM church.kids_message_find(_r.md, 'Textfam');
    RAISE EXCEPTION 'FAIL 3e: a non-admin searched families';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS 3e: only kids admins can search';
  END;
END $three$;

-- 4. Rows written the old way (no channel) are email. Checked with one
--    inserted row rather than the old send, so this test never queues a
--    message to a real family, even inside the rolled-back transaction.
DO $four$
DECLARE _r RECORD; _id UUID;
BEGIN
  SELECT * INTO _r FROM t;
  INSERT INTO church.kids_family_messages (organization_id, subject, body, family)
    VALUES (_r.md, 'ZZ old subject', 'ZZ old body', 'all') RETURNING id INTO _id;
  PERFORM 1 FROM church.kids_family_messages m WHERE m.id = _id AND m.channel = 'email' AND m.texts = 0;
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL 4: an old-style row is not email'; END IF;
  RAISE NOTICE 'PASS 4: rows without a channel are email, as before';
END $four$;
