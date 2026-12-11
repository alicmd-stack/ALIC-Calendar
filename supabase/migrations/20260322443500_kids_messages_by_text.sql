-- Children Ministry > Messages: by text as well as email, and to a specific
-- parent or family (Mulu, 11 Dec 2026).
--
-- WHY A MIGRATION. Every message is queued by the database (one
-- notification_log row per recipient, sent by send-kids-notification), and
-- nothing in the database could choose TEXTABLE parents for an audience,
-- find one family, count texts and opt-outs, or record a channel.
--
-- WHAT. Additive only. The existing functions (kids_send_family_message,
-- kids_family_message_audience, kids_family_messages_sent,
-- kids_message_recipients) are NOT changed; the screen's "Send me a test"
-- still uses kids_send_family_message.
--   1. kids_family_messages gains channel, texts, sms_body, to_people,
--      to_households; family may be 'specific'.
--   2. kids_message_targets: who a message reaches (internal, no grant). The
--      counts, the confirm dialog and the send all read this one function,
--      so the number the admin confirms is the number that is queued.
--   3. kids_message_reach: per family choice, parents with email, parents
--      with a textable mobile, and parents with a mobile who opted out.
--   4. kids_message_find: a parent or household by name or phone.
--   5. kids_message_preview: exact emails / texts for a selection.
--   6. kids_send_message: queues emails and/or texts and logs the message.
--   7. kids_messages_log: the sent list, with channel and text counts.
--
-- TEXTS. Only to an adult church.sms_can_text() allows: active, a 10-digit
-- number, no STOP (sms_opted_out_at), no office "withdrawn"/"opted_out" for
-- the children program. One text per number. The body is built HERE, so no
-- screen can drop the opt-out line:
--   'ALIC Children Ministry: ' || message || E'\n' || 'Reply STOP to opt out.'
-- send-kids-notification sends sms rows verbatim through Twilio; it is
-- unchanged.
--
-- Down: docs/rollback-dec4/20260322443500_kids_messages_by_text.down.sql

-- 1. The log --------------------------------------------------------------
ALTER TABLE church.kids_family_messages
  ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'email',
  ADD COLUMN IF NOT EXISTS texts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sms_body TEXT,
  ADD COLUMN IF NOT EXISTS to_people UUID[],
  ADD COLUMN IF NOT EXISTS to_households UUID[];

ALTER TABLE church.kids_family_messages
  DROP CONSTRAINT IF EXISTS kids_family_messages_channel_check;
ALTER TABLE church.kids_family_messages
  ADD CONSTRAINT kids_family_messages_channel_check
  CHECK (channel IN ('email', 'sms', 'both'));

ALTER TABLE church.kids_family_messages
  DROP CONSTRAINT IF EXISTS kids_family_messages_family_check;
ALTER TABLE church.kids_family_messages
  ADD CONSTRAINT kids_family_messages_family_check
  CHECK (family = ANY (ARRAY['all', 'member', 'regular_attendee', 'visitor',
                             'not_recorded', 'specific']));

COMMENT ON COLUMN church.kids_family_messages.channel IS
  'email, sms or both (20260322443500). Rows before then are email.';
COMMENT ON COLUMN church.kids_family_messages.sms_body IS
  'The text exactly as queued: prefix, message, and the STOP line.';

-- The text a parent receives. One place, so the screen and the queue agree.
CREATE OR REPLACE FUNCTION church.kids_message_sms_body(_text TEXT)
RETURNS TEXT
LANGUAGE sql IMMUTABLE
AS $$
  SELECT 'ALIC Children Ministry: ' || btrim(coalesce(_text, '')) || E'\n'
         || 'Reply STOP to opt out.'
$$;

-- 2. Who a message reaches ------------------------------------------------
-- Group mode: _family is a family code and both arrays are NULL.
-- Specific mode: _family is NULL; _household_ids reach every current adult
-- of those households, _person_ids reach those adults only.
CREATE OR REPLACE FUNCTION church.kids_message_targets(
  _organization_id UUID, _family TEXT, _came_within_days INTEGER,
  _person_ids UUID[], _household_ids UUID[])
RETURNS TABLE (person_id UUID, name TEXT, household_id UUID, email TEXT,
               phone TEXT, can_email BOOLEAN, has_mobile BOOLEAN, can_text BOOLEAN)
LANGUAGE sql STABLE
SET search_path = church, public, extensions
AS $$
  WITH homes AS (
    SELECT DISTINCT k.household_id
      FROM church.kids_message_children(_organization_id, _came_within_days) k
     WHERE _family IS NOT NULL AND (_family = 'all' OR k.family = _family)
    UNION
    SELECT h.id FROM church.households h
     WHERE _family IS NULL AND h.organization_id = _organization_id
       AND h.id = ANY (coalesce(_household_ids, '{}'))
  ),
  adults AS (
    SELECT am.person_id AS pid, am.household_id AS hid
      FROM homes
      JOIN church.household_members am
        ON am.household_id = homes.household_id AND am.end_date IS NULL
    UNION
    SELECT p.id,
           (SELECT hm.household_id FROM church.household_members hm
             WHERE hm.person_id = p.id AND hm.end_date IS NULL
             ORDER BY hm.is_primary_household DESC LIMIT 1)
      FROM church.people p
     WHERE _family IS NULL AND p.organization_id = _organization_id
       AND p.id = ANY (coalesce(_person_ids, '{}'))
  )
  SELECT DISTINCT ON (a.id)
         a.id,
         coalesce(a.preferred_name, a.first_name) || ' ' || a.last_name,
         ad.hid,
         nullif(btrim(coalesce(a.email, '')), ''),
         a.phone,
         (a.notify_by_email AND nullif(btrim(coalesce(a.email, '')), '') IS NOT NULL),
         length(church.sms_digits10(a.phone)) = 10,
         church.sms_can_text(a.id)
    FROM adults ad
    JOIN church.people a ON a.id = ad.pid
   WHERE NOT a.is_child AND a.is_active AND a.merged_into_person_id IS NULL
     AND a.organization_id = _organization_id
   ORDER BY a.id
$$;

REVOKE ALL ON FUNCTION church.kids_message_targets(UUID, TEXT, INTEGER, UUID[], UUID[])
  FROM PUBLIC, anon, authenticated;

-- 3. Reach per family choice ----------------------------------------------
CREATE OR REPLACE FUNCTION church.kids_message_reach(
  _organization_id UUID, _came_within_days INTEGER)
RETURNS TABLE (family TEXT, families INTEGER, emails INTEGER, texts INTEGER,
               opted_out INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = church, public, extensions
AS $$
#variable_conflict use_column
BEGIN
  IF NOT church.has_permission_in_org(
           _organization_id, ARRAY['kids_admin']::church.module_permission[]) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  IF _came_within_days IS NOT NULL AND _came_within_days NOT BETWEEN 1 AND 3660 THEN
    RAISE EXCEPTION 'invalid_reach';
  END IF;

  RETURN QUERY
  SELECT f.code,
         (SELECT count(DISTINCT k.household_id)
            FROM church.kids_message_children(_organization_id, _came_within_days) k
           WHERE f.code = 'all' OR k.family = f.code)::INTEGER,
         (SELECT count(DISTINCT lower(t.email)) FILTER (WHERE t.can_email)
            FROM church.kids_message_targets(_organization_id, f.code, _came_within_days, NULL, NULL) t)::INTEGER,
         (SELECT count(DISTINCT church.sms_digits10(t.phone)) FILTER (WHERE t.can_text)
            FROM church.kids_message_targets(_organization_id, f.code, _came_within_days, NULL, NULL) t)::INTEGER,
         (SELECT count(DISTINCT church.sms_digits10(t.phone)) FILTER (WHERE t.has_mobile AND NOT t.can_text)
            FROM church.kids_message_targets(_organization_id, f.code, _came_within_days, NULL, NULL) t)::INTEGER
    FROM unnest(ARRAY['all', 'member', 'regular_attendee', 'visitor', 'not_recorded'])
         WITH ORDINALITY AS f(code, n)
   ORDER BY f.n;
END;
$$;

-- 4. Find a parent or a family ---------------------------------------------
-- Households with a current child, and their adults, by name or by phone.
-- The phone is shown as its last four digits only.
CREATE OR REPLACE FUNCTION church.kids_message_find(_organization_id UUID, _query TEXT)
RETURNS TABLE (kind TEXT, id UUID, name TEXT, household_id UUID, household_name TEXT,
               phone_last4 TEXT, has_email BOOLEAN, can_text BOOLEAN, opted_out BOOLEAN,
               children TEXT)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = church, public, extensions
AS $$
#variable_conflict use_column
DECLARE
  _q TEXT := btrim(coalesce(_query, ''));
  _digits TEXT := regexp_replace(coalesce(_query, ''), '[^0-9]', '', 'g');
BEGIN
  IF NOT church.has_permission_in_org(
           _organization_id, ARRAY['kids_admin']::church.module_permission[]) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  IF length(_q) < 2 THEN
    RETURN;
  END IF;

  RETURN QUERY
  WITH homes AS (
    SELECT h.id, h.name,
           (SELECT string_agg(coalesce(c.preferred_name, c.first_name), ', '
                              ORDER BY c.first_name)
              FROM church.household_members cm
              JOIN church.people c ON c.id = cm.person_id
             WHERE cm.household_id = h.id AND cm.end_date IS NULL
               AND c.is_child AND c.is_active AND c.merged_into_person_id IS NULL) AS kids
      FROM church.households h
     WHERE h.organization_id = _organization_id AND h.is_active
  ),
  adults AS (
    SELECT a.id, coalesce(a.preferred_name, a.first_name) || ' ' || a.last_name AS name,
           hm.household_id, ho.name AS household_name, ho.kids, a.phone,
           (a.notify_by_email AND nullif(btrim(coalesce(a.email, '')), '') IS NOT NULL) AS has_email,
           church.sms_can_text(a.id) AS can_text,
           length(church.sms_digits10(a.phone)) = 10 AS has_mobile,
           a.first_name, a.last_name, a.preferred_name
      FROM homes ho
      JOIN church.household_members hm ON hm.household_id = ho.id AND hm.end_date IS NULL
      JOIN church.people a ON a.id = hm.person_id
     WHERE ho.kids IS NOT NULL
       AND NOT a.is_child AND a.is_active AND a.merged_into_person_id IS NULL
  ),
  hits AS (
    SELECT * FROM adults ad
     WHERE (length(_digits) >= 4 AND church.sms_digits10(ad.phone) LIKE '%' || _digits || '%')
        OR (length(_digits) < 4 AND (
              (coalesce(ad.preferred_name, '') || ' ' || ad.first_name || ' ' || ad.last_name) ILIKE '%' || _q || '%'
           OR ad.household_name ILIKE '%' || _q || '%'))
  )
  (SELECT 'household'::TEXT, hh.household_id, hh.household_name, hh.household_id,
          hh.household_name, NULL::TEXT,
          bool_or(hh.has_email), bool_or(hh.can_text),
          bool_or(hh.has_mobile AND NOT hh.can_text) AND NOT bool_or(hh.can_text),
          max(hh.kids)
     FROM (SELECT DISTINCT ON (a2.id) a2.* FROM adults a2
            WHERE a2.household_id IN (SELECT household_id FROM hits)) hh
    GROUP BY hh.household_id, hh.household_name
    ORDER BY hh.household_name
    LIMIT 10)
  UNION ALL
  (SELECT 'person'::TEXT, h.id, h.name, h.household_id, h.household_name,
          CASE WHEN h.has_mobile THEN right(church.sms_digits10(h.phone), 4) END,
          h.has_email, h.can_text, h.has_mobile AND NOT h.can_text, h.kids
     FROM hits h
    ORDER BY h.name
    LIMIT 15);
END;
$$;

-- 5. Exactly who a selection reaches, before sending ------------------------
CREATE OR REPLACE FUNCTION church.kids_message_preview(
  _organization_id UUID, _channel TEXT, _family TEXT, _came_within_days INTEGER,
  _person_ids UUID[] DEFAULT NULL, _household_ids UUID[] DEFAULT NULL)
RETURNS TABLE (families INTEGER, emails INTEGER, texts INTEGER, opted_out INTEGER,
               no_way INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = church, public, extensions
AS $$
#variable_conflict use_column
BEGIN
  IF NOT church.has_permission_in_org(
           _organization_id, ARRAY['kids_admin']::church.module_permission[]) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  PERFORM church.kids_message_check_selection(_channel, _family, _came_within_days,
                                              _person_ids, _household_ids);
  RETURN QUERY
  SELECT count(DISTINCT t.household_id)::INTEGER,
         CASE WHEN _channel IN ('email', 'both')
              THEN count(DISTINCT lower(t.email)) FILTER (WHERE t.can_email) ELSE 0 END::INTEGER,
         CASE WHEN _channel IN ('sms', 'both')
              THEN count(DISTINCT church.sms_digits10(t.phone)) FILTER (WHERE t.can_text) ELSE 0 END::INTEGER,
         count(DISTINCT church.sms_digits10(t.phone)) FILTER (WHERE t.has_mobile AND NOT t.can_text)::INTEGER,
         -- Adults this channel cannot reach at all.
         count(*) FILTER (WHERE NOT (
             (_channel IN ('email', 'both') AND t.can_email)
          OR (_channel IN ('sms', 'both') AND t.can_text)))::INTEGER
    FROM church.kids_message_targets(_organization_id, _family, _came_within_days,
                                     _person_ids, _household_ids) t;
END;
$$;

-- The shape of a selection, the same for preview and send.
CREATE OR REPLACE FUNCTION church.kids_message_check_selection(
  _channel TEXT, _family TEXT, _came_within_days INTEGER,
  _person_ids UUID[], _household_ids UUID[])
RETURNS VOID
LANGUAGE plpgsql IMMUTABLE
AS $$
BEGIN
  IF _channel IS NULL OR _channel NOT IN ('email', 'sms', 'both') THEN
    RAISE EXCEPTION 'invalid_channel';
  END IF;
  IF _family IS NOT NULL THEN
    IF _family NOT IN ('all', 'member', 'regular_attendee', 'visitor', 'not_recorded') THEN
      RAISE EXCEPTION 'invalid_family';
    END IF;
    IF _person_ids IS NOT NULL OR _household_ids IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_selection';
    END IF;
    IF _came_within_days IS NOT NULL AND _came_within_days NOT BETWEEN 1 AND 3660 THEN
      RAISE EXCEPTION 'invalid_reach';
    END IF;
  ELSE
    IF coalesce(cardinality(_person_ids), 0) + coalesce(cardinality(_household_ids), 0) = 0 THEN
      RAISE EXCEPTION 'nobody_chosen';
    END IF;
    IF coalesce(cardinality(_person_ids), 0) + coalesce(cardinality(_household_ids), 0) > 200 THEN
      RAISE EXCEPTION 'too_many_chosen';
    END IF;
  END IF;
END;
$$;

-- 6. Send -------------------------------------------------------------------
CREATE OR REPLACE FUNCTION church.kids_send_message(
  _organization_id UUID, _channel TEXT, _family TEXT, _came_within_days INTEGER,
  _person_ids UUID[], _household_ids UUID[],
  _subject TEXT, _body TEXT, _sms_text TEXT)
RETURNS TABLE (message_id UUID, families INTEGER, emails INTEGER, texts INTEGER)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = church, public, extensions
AS $$
#variable_conflict use_column
DECLARE
  _actor UUID := auth.uid();
  _actor_name TEXT;
  _by_email BOOLEAN := _channel IN ('email', 'both');
  _by_text BOOLEAN := _channel IN ('sms', 'both');
  _subject_clean TEXT := btrim(coalesce(_subject, ''));
  _body_clean TEXT := btrim(coalesce(_body, ''));
  _sms_clean TEXT := btrim(coalesce(_sms_text, ''));
  _sms TEXT;
  _id UUID;
  _emails INTEGER := 0;
  _texts INTEGER := 0;
  _families INTEGER;
BEGIN
  IF NOT church.has_permission_in_org(
           _organization_id, ARRAY['kids_admin']::church.module_permission[]) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;
  PERFORM church.kids_message_check_selection(_channel, _family, _came_within_days,
                                              _person_ids, _household_ids);

  IF _by_email THEN
    IF length(_subject_clean) = 0 OR length(_subject_clean) > 150 THEN
      RAISE EXCEPTION 'invalid_subject';
    END IF;
    IF length(_body_clean) = 0 OR length(_body_clean) > 10000 THEN
      RAISE EXCEPTION 'invalid_body';
    END IF;
    IF position('[Write your message here' IN _body_clean) > 0 THEN
      RAISE EXCEPTION 'placeholder_left_in';
    END IF;
  END IF;
  IF _by_text THEN
    IF length(_sms_clean) = 0 OR length(_sms_clean) > 480 THEN
      RAISE EXCEPTION 'invalid_sms';
    END IF;
    _sms := church.kids_message_sms_body(_sms_clean);
  END IF;

  SELECT p.full_name INTO _actor_name FROM public.profiles p WHERE p.id = _actor;
  _actor_name := coalesce(nullif(btrim(_actor_name), ''), 'Kids Ministry');

  -- A second press, or the same message from a second tab, within ten
  -- minutes is refused rather than sent twice.
  IF EXISTS (
    SELECT 1 FROM church.kids_family_messages m
     WHERE m.organization_id = _organization_id
       AND m.channel = _channel
       AND m.family = coalesce(_family, 'specific')
       AND m.to_people IS NOT DISTINCT FROM _person_ids
       AND m.to_households IS NOT DISTINCT FROM _household_ids
       AND m.subject = CASE WHEN _by_email THEN _subject_clean ELSE 'Text message' END
       AND m.body = CASE WHEN _by_email THEN _body_clean ELSE _sms_clean END
       AND m.sms_body IS NOT DISTINCT FROM _sms
       AND m.created_at > now() - interval '10 minutes') THEN
    RAISE EXCEPTION 'already_sent';
  END IF;

  INSERT INTO church.kids_family_messages (
    organization_id, subject, body, family, came_within_days, sent_by, sent_by_name,
    channel, sms_body, to_people, to_households)
  VALUES (_organization_id,
          CASE WHEN _by_email THEN _subject_clean ELSE 'Text message' END,
          CASE WHEN _by_email THEN _body_clean ELSE _sms_clean END,
          coalesce(_family, 'specific'), _came_within_days, _actor, _actor_name,
          _channel, _sms, _person_ids, _household_ids)
  RETURNING id INTO _id;

  IF _by_email THEN
    WITH q AS (
      INSERT INTO church.notification_log (
        organization_id, kind, channel, recipient_person_id, recipient_name,
        recipient_email, subject, body, sent_by_name, sent_by_auth_user, family_message_id)
      SELECT _organization_id, 'kids_family_message', 'email', t.person_id, t.name,
             t.email, _subject_clean, _body_clean, _actor_name, _actor, _id
        FROM (SELECT DISTINCT ON (lower(t0.email)) t0.*
                FROM church.kids_message_targets(_organization_id, _family, _came_within_days,
                                               _person_ids, _household_ids) t0
               WHERE t0.can_email
               ORDER BY lower(t0.email), t0.person_id) t
      RETURNING 1)
    SELECT count(*) INTO _emails FROM q;
  END IF;

  IF _by_text THEN
    WITH q AS (
      INSERT INTO church.notification_log (
        organization_id, kind, channel, recipient_person_id, recipient_name,
        recipient_phone, body, sent_by_name, sent_by_auth_user, family_message_id)
      SELECT _organization_id, 'kids_family_message', 'sms', t.person_id, t.name,
             t.phone, _sms, _actor_name, _actor, _id
        FROM (SELECT DISTINCT ON (church.sms_digits10(t0.phone)) t0.*
                FROM church.kids_message_targets(_organization_id, _family, _came_within_days,
                                               _person_ids, _household_ids) t0
               WHERE t0.can_text
               ORDER BY church.sms_digits10(t0.phone), t0.person_id) t
      RETURNING 1)
    SELECT count(*) INTO _texts FROM q;
  END IF;

  SELECT count(DISTINCT t.household_id) INTO _families
    FROM church.kids_message_targets(_organization_id, _family, _came_within_days,
                                              _person_ids, _household_ids) t
   WHERE (_by_email AND t.can_email) OR (_by_text AND t.can_text);

  -- Nobody to write to: the whole call is undone, the record with it.
  IF _emails + _texts = 0 THEN
    RAISE EXCEPTION 'no_recipients';
  END IF;

  UPDATE church.kids_family_messages m
     SET families = _families, emails = _emails, texts = _texts
   WHERE m.id = _id;

  RETURN QUERY SELECT _id, _families, _emails, _texts;
END;
$$;

-- 7. The sent list, with channels ------------------------------------------
CREATE OR REPLACE FUNCTION church.kids_messages_log(_organization_id UUID, _limit INTEGER DEFAULT 50)
RETURNS TABLE (id UUID, created_at TIMESTAMPTZ, channel TEXT, subject TEXT, body TEXT,
               sms_body TEXT, family TEXT, came_within_days INTEGER, to_names TEXT,
               families INTEGER, emails INTEGER, texts INTEGER, sent_by_name TEXT,
               delivered INTEGER, failed INTEGER, pending INTEGER)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = church, public, extensions
AS $$
#variable_conflict use_column
BEGIN
  IF NOT church.has_permission_in_org(
           _organization_id, ARRAY['kids_admin']::church.module_permission[]) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT m.id, m.created_at, m.channel, m.subject, m.body, m.sms_body, m.family,
         m.came_within_days,
         CASE WHEN m.family = 'specific' THEN (
           SELECT string_agg(x.n, ', ') FROM (
             SELECT h.name AS n FROM church.households h WHERE h.id = ANY (coalesce(m.to_households, '{}'))
             UNION ALL
             SELECT coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name
               FROM church.people p WHERE p.id = ANY (coalesce(m.to_people, '{}'))) x)
         END,
         m.families, m.emails, m.texts, m.sent_by_name,
         count(n.id) FILTER (WHERE n.status = 'sent')::INTEGER,
         count(n.id) FILTER (WHERE n.status IN ('failed', 'skipped'))::INTEGER,
         count(n.id) FILTER (WHERE n.status IN ('queued', 'sending'))::INTEGER
    FROM church.kids_family_messages m
    LEFT JOIN church.notification_log n ON n.family_message_id = m.id
   WHERE m.organization_id = _organization_id
   GROUP BY m.id
   ORDER BY m.created_at DESC
   LIMIT greatest(1, least(coalesce(_limit, 50), 200));
END;
$$;

REVOKE ALL ON FUNCTION church.kids_message_reach(UUID, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION church.kids_message_find(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION church.kids_message_preview(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION church.kids_send_message(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[], TEXT, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION church.kids_messages_log(UUID, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION church.kids_message_reach(UUID, INTEGER) TO authenticated;
GRANT EXECUTE ON FUNCTION church.kids_message_find(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION church.kids_message_preview(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[]) TO authenticated;
GRANT EXECUTE ON FUNCTION church.kids_send_message(UUID, TEXT, TEXT, INTEGER, UUID[], UUID[], TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION church.kids_messages_log(UUID, INTEGER) TO authenticated;
