-- Down for 20260322443300: put church.my_care_ministries back exactly as production had it
-- (snapshot taken from production 9 Dec 2026, identical to 20260322441900).
BEGIN;
CREATE OR REPLACE FUNCTION church.my_care_ministries(_care_type text)
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'church', 'public'
AS $function$
  SELECT DISTINCT m.id
  FROM church.people p
  JOIN church.ministry_assignments a
    ON a.person_id = p.id AND a.organization_id = p.organization_id
  JOIN budget.ministries m
    ON m.id = a.ministry_id AND m.organization_id = a.organization_id
  WHERE p.profile_id = auth.uid()
    AND p.merged_into_person_id IS NULL
    AND p.is_active
    AND a.start_date <= CURRENT_DATE
    AND (a.end_date IS NULL OR a.end_date >= CURRENT_DATE)
    AND m.is_active
    AND m.care_type IS NOT NULL
    AND (_care_type IS NULL OR m.care_type = _care_type)
$function$

;
COMMENT ON FUNCTION church.my_care_ministries(TEXT) IS NULL;
DELETE FROM supabase_migrations.schema_migrations WHERE version = '20260322443300';
DROP TRIGGER IF EXISTS guard_profile_ministry_name ON public.profiles;
DROP FUNCTION IF EXISTS public.guard_profile_ministry_name();
COMMIT;
