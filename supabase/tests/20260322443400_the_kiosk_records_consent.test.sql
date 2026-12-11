-- Assertions for 20260322443400, inside BEGIN/ROLLBACK.
--
-- The lobby kiosk may record a consent signature. Group 1 is what is new;
-- group 2 is everything that must still be refused; group 3 is the desk,
-- unchanged.

CREATE TEMP TABLE t AS
SELECT 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'::UUID AS md,
       'b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22'::UUID AS va,
       (SELECT u.id FROM auth.users u
          JOIN public.user_organizations uo ON uo.user_id = u.id
         WHERE u.raw_app_meta_data->>'account_type' = 'kiosk'
           AND uo.organization_id = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11'
         LIMIT 1) AS kiosk_u;

-- Act as a signed-in account; _kiosk puts the kiosk flag in the JWT claims
-- the way GoTrue does from app_metadata.
CREATE FUNCTION pg_temp.act_as(_uid UUID, _kiosk BOOLEAN) RETURNS VOID
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', _uid::TEXT, true);
  PERFORM set_config('request.jwt.claims', json_build_object(
    'sub', _uid, 'role', 'authenticated',
    'app_metadata', CASE WHEN _kiosk THEN json_build_object('account_type', 'kiosk')
                         ELSE '{}'::json END)::TEXT, true);
END $$;

-- Every answer the current MD form asks for, built the way sign_kids_consent
-- checks it: each required acknowledgment true, and the first option of each
-- either/or question shown on the kiosk (per child for photo_video).
CREATE FUNCTION pg_temp.full_answers(_org UUID, _children UUID[])
RETURNS TABLE (answers JSONB, per_child JSONB)
LANGUAGE plpgsql AS $$
DECLARE _doc RECORD; _a JSONB := '{}'; _pc JSONB := '{}'; _s JSONB; _c UUID; _first TEXT;
BEGIN
  SELECT * INTO _doc FROM church.consent_documents d
   WHERE d.organization_id = _org AND d.code = 'kids_parent_consent'
     AND d.retired_at IS NULL AND d.effective_from <= now()
   ORDER BY d.version DESC LIMIT 1;
  SELECT coalesce(jsonb_object_agg(k, true), '{}') INTO _a
    FROM unnest(_doc.required_acknowledgments) k;
  FOR _s IN SELECT sec FROM jsonb_array_elements(_doc.body) sec
             WHERE sec->>'kind' IN ('choice', 'fields')
               AND jsonb_array_length(coalesce(sec->'options', '[]')) > 1
               AND coalesce(sec->>'surface', 'both') IN ('both', 'kiosk') LOOP
    _first := _s->'options'->0->>'key';
    IF _s->>'key' = 'photo_video' THEN
      FOREACH _c IN ARRAY _children LOOP
        _pc := _pc || jsonb_build_object(_c::TEXT, jsonb_build_object(_first, true));
      END LOOP;
    ELSE
      _a := _a || jsonb_build_object(_first, true);
    END IF;
  END LOOP;
  RETURN QUERY SELECT _a, _pc;
END $$;

DO $setup$
DECLARE _md UUID; _h UUID; _mum UUID; _kid UUID;
BEGIN
  SELECT md INTO _md FROM t;
  IF (SELECT kiosk_u FROM t) IS NULL THEN
    RAISE EXCEPTION 'FAIL 0: no kiosk account in MD to test with';
  END IF;
  INSERT INTO church.households (organization_id, name)
    VALUES (_md, 'ZZ Kiosk Consent Family') RETURNING id INTO _h;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child)
    VALUES (_md, 'ZZKMum', 'Kiosk', false) RETURNING id INTO _mum;
  INSERT INTO church.people (organization_id, first_name, last_name, is_child)
    VALUES (_md, 'ZZKKid', 'Kiosk', true) RETURNING id INTO _kid;
  INSERT INTO church.household_members (organization_id, household_id, person_id, household_role, is_primary_household)
    VALUES (_md, _h, _mum, 'head', true), (_md, _h, _kid, 'child', true);
  ALTER TABLE t ADD COLUMN h UUID; ALTER TABLE t ADD COLUMN mum UUID; ALTER TABLE t ADD COLUMN kid UUID;
  UPDATE t SET h = _h, mum = _mum, kid = _kid;
  RAISE NOTICE 'PASS 0: setup';
END $setup$;

-- 1. THE KIOSK MAY SIGN, and the record says it was the unattended kiosk.
DO $one$
DECLARE _r RECORD; _ans RECORD; _sig RECORD;
BEGIN
  SELECT * INTO _r FROM t;
  SELECT * INTO _ans FROM pg_temp.full_answers(_r.md, ARRAY[_r.kid]);
  PERFORM pg_temp.act_as(_r.kiosk_u, true);
  SELECT * INTO _sig FROM church.station_sign_consent(
    _r.h, ARRAY[_r.kid], _r.mum, 'ZZKMum Kiosk', _ans.answers, _ans.per_child, 'Mother', NULL);
  IF _sig.signature_id IS NULL THEN RAISE EXCEPTION 'FAIL 1a: no signature'; END IF;
  RAISE NOTICE 'PASS 1a: the kiosk signed through station_sign_consent';

  PERFORM 1 FROM church.consent_signatures s
   WHERE s.id = _sig.signature_id AND s.source = 'kiosk'
     AND s.witness_volunteer_id = _r.kiosk_u AND s.witness_station_id IS NULL
     AND s.witness_name = 'Self check-in kiosk (no volunteer present)'
     AND s.signer_person_id = _r.mum;
  IF NOT FOUND THEN RAISE EXCEPTION 'FAIL 1b: attribution is not the kiosk'; END IF;
  RAISE NOTICE 'PASS 1b: witness is the kiosk account, named as unattended';

  IF (SELECT g.state FROM church.kids_consent_gate(_r.kid, NULL) g) <> 'covered' THEN
    RAISE EXCEPTION 'FAIL 1c: the child is not covered after signing';
  END IF;
  RAISE NOTICE 'PASS 1c: the child is covered';
END $one$;

-- 2. STILL REFUSED.
DO $two$
DECLARE _r RECORD; _ans RECORD; _member UUID;
BEGIN
  SELECT * INTO _r FROM t;
  SELECT * INTO _ans FROM pg_temp.full_answers(_r.md, ARRAY[_r.kid]);

  -- 2a. The kiosk signing for another branch.
  PERFORM pg_temp.act_as(_r.kiosk_u, true);
  BEGIN
    PERFORM church.sign_kids_consent(_r.va, _r.h, ARRAY[_r.kid], _r.mum, 'ZZKMum Kiosk',
      'kiosk', _ans.answers, _ans.per_child);
    RAISE EXCEPTION 'FAIL 2a: the kiosk signed for another branch';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS 2a: another branch is refused';
  END;

  -- 2b. The kiosk account WITHOUT the kiosk flag (a plain session).
  PERFORM pg_temp.act_as(_r.kiosk_u, false);
  BEGIN
    PERFORM church.sign_kids_consent(_r.md, _r.h, ARRAY[_r.kid], _r.mum, 'ZZKMum Kiosk',
      'kiosk', _ans.answers, _ans.per_child);
    RAISE EXCEPTION 'FAIL 2b: a session without the kiosk flag signed in person';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS 2b: no kiosk flag, no in-person signature';
  END;

  -- 2c. An ordinary member with no kids grant and not this household's adult.
  SELECT uo.user_id INTO _member FROM public.user_organizations uo
   WHERE uo.organization_id = _r.md AND uo.role = 'member'
     AND NOT EXISTS (SELECT 1 FROM church.module_grants g WHERE g.user_id = uo.user_id)
     AND uo.user_id <> _r.kiosk_u
   LIMIT 1;
  PERFORM pg_temp.act_as(_member, false);
  BEGIN
    PERFORM church.sign_kids_consent(_r.md, _r.h, ARRAY[_r.kid], _r.mum, 'ZZKMum Kiosk',
      'kiosk', _ans.answers, _ans.per_child);
    RAISE EXCEPTION 'FAIL 2c: an ordinary member signed in person for another family';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'PASS 2c: an ordinary member is refused';
  END;

  -- 2d. The kiosk, but the signer is not an adult of the household.
  PERFORM pg_temp.act_as(_r.kiosk_u, true);
  BEGIN
    PERFORM church.station_sign_consent(_r.h, ARRAY[_r.kid], _r.kid, 'ZZKKid Kiosk',
      _ans.answers, _ans.per_child, NULL, NULL);
    RAISE EXCEPTION 'FAIL 2d: a child signed for themselves';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%signer_not_an_adult_of_this_household%' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 2d: the signer must be an adult of the household';
  END;

  -- 2e. The kiosk with an answer missing.
  BEGIN
    PERFORM church.station_sign_consent(_r.h, ARRAY[_r.kid], _r.mum, 'ZZKMum Kiosk',
      '{}'::JSONB, '{}'::JSONB, NULL, NULL);
    RAISE EXCEPTION 'FAIL 2e: signed with nothing answered';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM NOT LIKE '%required_acknowledgment_missing%' THEN RAISE; END IF;
    RAISE NOTICE 'PASS 2e: every required answer is still checked';
  END;
END $two$;
