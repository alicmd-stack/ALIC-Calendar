-- The lobby kiosk may record a Parent / Guardian Consent signature.
--
-- WHY (Mulu, 11 Dec 2026). On /kiosk, a child without a current consent form
-- must have it signed by the parent on the kiosk before check-in and labels.
-- The kiosk shows the desk's own form (ConsentSheet) and saves it through the
-- desk's own function, station_sign_consent, whose actor check the kiosk
-- already passes. But sign_kids_consent refused it: the in-person path was
-- written for a kids-team member at a staffed desk, and its own comment said
-- the kiosk would be opened "by the branch that gives resolve_actor its kiosk
-- arm" - which shipped for check-in, never for signing.
--
-- WHAT. Two blocks, nothing else:
--  1. Who may sign: a kiosk session (church.is_kiosk_session(), the
--     app_metadata account_type the office sets), in its own branch, may sign
--     with _source = 'kiosk'.
--  2. Attribution: chk_consent_signature_kiosk_attribution needs a witness
--     volunteer or station on every in-person signature. A kiosk has no
--     station id (resolve_actor's kiosk arm sets none; production has no
--     registered stations), so the witness is the kiosk account itself, with
--     witness_name 'Self check-in kiosk (no volunteer present)'.
-- The body is production's definition as of 11 Dec 2026, verbatim apart from
-- those two blocks.
--
-- Down: docs/rollback-dec4/20260322443400_the_kiosk_records_consent.down.sql

CREATE OR REPLACE FUNCTION church.sign_kids_consent(_organization_id uuid, _household_id uuid, _child_person_ids uuid[], _signer_person_id uuid, _signer_printed_name text, _source text, _answers jsonb DEFAULT '{}'::jsonb, _per_child_answers jsonb DEFAULT '{}'::jsonb, _signer_relationship text DEFAULT NULL::text, _secondary_signer_person_id uuid DEFAULT NULL::uuid, _secondary_printed_name text DEFAULT NULL::text, _witness_station_id uuid DEFAULT NULL::uuid, _user_agent text DEFAULT NULL::text, _client_ip_reported text DEFAULT NULL::text)
 RETURNS TABLE(signature_id uuid, document_version integer, document_sha256 text, children_named integer, superseded_signature_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'church', 'public', 'extensions'
AS $function$
DECLARE
  _doc         RECORD;
  _actor_name  TEXT;
  _is_parent   BOOLEAN;
  _is_team     BOOLEAN;
  _ticked      TEXT[];
  _missing     TEXT;
  _sig         UUID;
  _superseded  UUID;
  _child       UUID;
  _named       INTEGER := 0;
  _witness_uid UUID;
  _section     JSONB;
  _keys        TEXT[];
  _chosen      INTEGER;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '28000';
  END IF;

  IF _source NOT IN ('kiosk', 'portal') THEN
    RAISE EXCEPTION 'source_must_be_kiosk_or_portal';
  END IF;

  IF _child_person_ids IS NULL OR array_length(_child_person_ids, 1) IS NULL THEN
    RAISE EXCEPTION 'a_signature_must_name_at_least_one_child'
      USING HINT = 'Coverage is per named child. A signature naming nobody '
                   'covers nobody.';
  END IF;

  -- Who may sign, and as what ------------------------------------------------
  --
  -- The portal path is the parent themselves: the signer must be one of the
  -- caller's own person records. Free text alone would let "Mickey Mouse"
  -- onto a legal record, which is why signer_person_id is picked rather than
  -- typed, and the typed string is stored beside it.
  _is_parent := _signer_person_id IN (SELECT church.my_person_ids());
  _is_team   := church.has_permission_in_org(
                  _organization_id,
                  ARRAY['kids_admin','kids_leader','kids_volunteer']::church.module_permission[]);

  IF _source = 'portal' AND NOT _is_parent THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501',
      HINT = 'A portal signature must be signed by the parent themselves.';
  END IF;

  -- The in-person path is a member of the kids team at the desk, standing
  -- with the parent, OR (11 Dec 2026, Mulu) the lobby kiosk itself: a parent
  -- signs there alone before their children are checked in. The kiosk is
  -- the account whose app_metadata.account_type is 'kiosk' (set by the
  -- office; a user cannot set it), and only in its own branch. Everything
  -- below still applies: the signer is picked from this household's adults,
  -- every required answer is checked, and the station is the witness.
  IF _source = 'kiosk' AND NOT _is_team AND NOT _is_parent
     AND NOT (church.is_kiosk_session()
              AND _organization_id IN (SELECT uo.organization_id
                                         FROM public.user_organizations uo
                                        WHERE uo.user_id = auth.uid())) THEN
    RAISE EXCEPTION 'not_permitted' USING ERRCODE = '42501',
      HINT = 'Signing at the desk is done by the Kids Ministry team.';
  END IF;

  -- The document -------------------------------------------------------------
  SELECT d.* INTO _doc
  FROM church.consent_documents d
  WHERE d.organization_id = _organization_id
    AND d.code = 'kids_parent_consent'
    AND d.retired_at IS NULL
    AND d.effective_from <= current_date;

  IF _doc.id IS NULL THEN
    RAISE EXCEPTION 'no_consent_form_published'
      USING HINT = 'A Kids Ministry admin must publish the form first.';
  END IF;

  -- The household ------------------------------------------------------------
  IF _household_id IS NULL THEN
    RAISE EXCEPTION 'no_guardian_on_record'
      USING HINT = 'Register the family first - a consent with no recorded '
                   'guardian is not a consent.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM church.household_members hm
    JOIN church.people p ON p.id = hm.person_id
    WHERE hm.household_id = _household_id
      AND hm.person_id = _signer_person_id
      AND hm.end_date IS NULL
      AND NOT p.is_child
  ) THEN
    RAISE EXCEPTION 'signer_not_an_adult_of_this_household'
      USING HINT = 'The signer is picked from the household''s adults.';
  END IF;

  -- Every child must currently belong to the household being signed for.
  -- Otherwise one parent could name another family's child on their form.
  SELECT c INTO _child
  FROM unnest(_child_person_ids) AS c
  WHERE NOT EXISTS (
    SELECT 1 FROM church.household_members hm
    WHERE hm.household_id = _household_id AND hm.person_id = c AND hm.end_date IS NULL)
  LIMIT 1;

  IF _child IS NOT NULL THEN
    RAISE EXCEPTION 'child_not_in_this_household: %', _child;
  END IF;

  -- The acknowledgments ------------------------------------------------------
  --
  -- The server is the authority on this, not the screen. A screen that
  -- forgets to require a tick is a screen, and this is a legal record.
  SELECT coalesce(array_agg(k), '{}') INTO _ticked
  FROM jsonb_object_keys(coalesce(_answers, '{}'::jsonb)) AS k
  WHERE (_answers->>k) IN ('true', 'yes', 'on');

  SELECT r INTO _missing
  FROM unnest(_doc.required_acknowledgments) AS r
  WHERE NOT (r = ANY(_ticked))
  LIMIT 1;

  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'required_acknowledgment_missing: %', _missing
      USING HINT = 'Every required item on the form must be agreed to '
                   'individually.';
  END IF;

  -- Either/or questions -----------------------------------------------------
  --
  -- A section offering two or more answers to one question takes exactly one,
  -- on the surface being signed. The desk once drew each pair as two separate
  -- boxes, and forms came back saying "may" and "may not" to the same thing.
  -- Photo consent is per child, so it is counted per child.
  FOR _section IN
    SELECT sec FROM jsonb_array_elements(_doc.body) AS sec
    WHERE sec->>'kind' IN ('choice', 'fields')
      AND jsonb_array_length(coalesce(sec->'options', '[]'::jsonb)) > 1
      AND coalesce(sec->>'surface', 'both') IN ('both', _source)
  LOOP
    SELECT array_agg(o->>'key') INTO _keys
    FROM jsonb_array_elements(_section->'options') AS o;

    IF _section->>'key' = 'photo_video' THEN
      FOREACH _child IN ARRAY _child_person_ids LOOP
        SELECT count(*) INTO _chosen FROM unnest(_keys) AS k
        WHERE (_per_child_answers -> (_child::TEXT) ->> k) IN ('true', 'yes', 'on');
        IF _chosen <> 1 THEN
          RAISE EXCEPTION 'choose_one_answer: %', _section->>'key'
            USING HINT = 'Each child needs one answer to the photo question.';
        END IF;
      END LOOP;
    ELSE
      SELECT count(*) INTO _chosen FROM unnest(_keys) AS k
      WHERE (_answers ->> k) IN ('true', 'yes', 'on');
      IF _chosen <> 1 THEN
        RAISE EXCEPTION 'choose_one_answer: %', _section->>'key'
          USING HINT = 'This question takes exactly one answer.';
      END IF;
    END IF;
  END LOOP;
  _child := NULL;

  _actor_name := coalesce(
    (SELECT full_name FROM public.profiles WHERE id = auth.uid()), 'Kids Ministry');

  -- Attribution. At a staffed desk the witness is the signed-in volunteer;
  -- on a registered device it is the device.
  IF _source = 'kiosk' AND _is_team THEN
    _witness_uid := auth.uid();
  ELSIF _source = 'kiosk' AND church.is_kiosk_session() THEN
    -- The unattended lobby kiosk (11 Dec 2026). resolve_actor gives a kiosk
    -- no station id, and production has no registered stations, so the
    -- witness is the kiosk's own account, named for what it is: nobody from
    -- the team was standing there.
    _witness_uid := auth.uid();
    _actor_name  := 'Self check-in kiosk (no volunteer present)';
  END IF;

  -- Supersede the household's previous live signature. PRESENTATIONAL: it
  -- does not remove coverage from anybody named on it. See the header.
  SELECT s.id INTO _superseded
  FROM church.consent_signatures s
  WHERE s.household_id = _household_id
    AND s.document_code = 'kids_parent_consent'
    AND s.revoked_at IS NULL
    AND s.superseded_by_signature_id IS NULL
  ORDER BY s.signed_at DESC
  LIMIT 1;

  INSERT INTO church.consent_signatures (
    organization_id, household_id, consent_document_id, document_code,
    document_version, document_sha256,
    signer_person_id, signer_printed_name, signer_relationship,
    answers, source,
    signer_auth_user_id, witness_volunteer_id, witness_station_id, witness_name,
    secondary_signer_person_id, secondary_signer_printed_name, secondary_signed_at,
    user_agent, client_ip_reported)
  VALUES (
    _organization_id, _household_id, _doc.id, _doc.code,
    _doc.version, _doc.body_sha256,
    _signer_person_id, btrim(_signer_printed_name), _signer_relationship,
    coalesce(_answers, '{}'::jsonb), _source,
    CASE WHEN _source = 'portal' THEN auth.uid() END,
    _witness_uid,
    CASE WHEN _source = 'kiosk' THEN _witness_station_id END,
    CASE WHEN _source = 'kiosk' AND _witness_uid IS NOT NULL THEN _actor_name END,
    _secondary_signer_person_id,
    nullif(btrim(coalesce(_secondary_printed_name, '')), ''),
    CASE WHEN nullif(btrim(coalesce(_secondary_printed_name, '')), '') IS NOT NULL
         THEN now() END,
    _user_agent, _client_ip_reported)
  RETURNING id INTO _sig;

  -- The named children, frozen as text.
  FOREACH _child IN ARRAY _child_person_ids LOOP
    INSERT INTO church.consent_children (
      consent_signature_id, organization_id, child_person_id,
      child_name_at_signing, child_dob_text, child_grade_text, per_child_answers)
    SELECT _sig, _organization_id, p.id,
           coalesce(p.preferred_name, p.first_name) || ' ' || p.last_name,
           CASE WHEN p.birth_year IS NOT NULL
                THEN p.birth_year::TEXT ||
                     coalesce('-' || lpad(p.birth_month::TEXT, 2, '0'), '') END,
           (SELECT g.display_name FROM church.school_grades g WHERE g.id = p.school_grade_id),
           coalesce(_per_child_answers->(p.id::TEXT), '{}'::jsonb)
    FROM church.people p
    WHERE p.id = _child AND p.organization_id = _organization_id
    ON CONFLICT (consent_signature_id, child_person_id) DO NOTHING;

    _named := _named + 1;
  END LOOP;

  IF _superseded IS NOT NULL THEN
    UPDATE church.consent_signatures
       SET superseded_by_signature_id = _sig
     WHERE id = _superseded;
  END IF;

  INSERT INTO church.check_in_audit (
    organization_id, action, outcome, actor_auth_user_id, actor_name, detail)
  VALUES (_organization_id, 'consent_signed', 'success', auth.uid(), _actor_name,
          jsonb_build_object('signature_id', _sig, 'household_id', _household_id,
                             'children', _named, 'source', _source,
                             'document_version', _doc.version,
                             'superseded', _superseded));

  RETURN QUERY SELECT _sig, _doc.version, _doc.body_sha256, _named, _superseded;
END;
$function$;
