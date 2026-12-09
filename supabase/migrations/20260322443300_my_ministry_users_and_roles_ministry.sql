-- My Ministry: the login a ministry is set to on Users & roles is on its team.
--
-- WHY (Mulu, 9 Dec 2026). Admins tagged ministries on Administration >
-- Ministries, and their leaders still saw no My Ministry. The team was ONLY
-- church.ministry_assignments (Members > person > Serving), which needs a
-- member record linked to the login. The ministries' leaders are logins whose
-- "Ministry" is set on Users & roles (profiles.ministry_name), and on
-- production none of them had a linked member record or an assignment. The
-- real Visitation ministry ("ALIC Visiting") is also not a serving ministry,
-- so it could not be picked on Members > Serving at all.
--
-- WHAT. church.my_care_ministries() also returns a tagged, active ministry
-- when the caller's Users & roles Ministry is that ministry's name AND the
-- caller belongs to that ministry's branch (public.user_organizations). The
-- existing rule (current Serving assignment) is unchanged.
--
-- GUARD (section 2 below). Until now any signed-in user could change their
-- own profiles.ministry_name. A trigger now lets only an admin of that
-- login's branch, or the server, change it.
--
-- Every My Ministry rule goes through this one function (my_care_workspaces,
-- is_care_team, my_care_orgs, can_manage_group, my_home_cell_orgs), so the
-- nav item, the page and RLS all agree. Users & roles is admin-only, so only
-- an admin can put someone on a team this way.
--
-- Matching: the same case- and space-insensitive name match the Users & roles
-- dropdown and the finance forms rely on. Names are unique per branch.
--
-- Down: docs/rollback-dec4/20260322443300_my_ministry_users_and_roles_ministry.down.sql restores the 441900 body.

CREATE OR REPLACE FUNCTION church.my_care_ministries(_care_type TEXT)
RETURNS SETOF UUID
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = church, public
AS $$
  -- Serving in it now (Members > person > Serving). Unchanged from 441900.
  SELECT m.id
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
  UNION
  -- Set to it on Users & roles, in that ministry's branch (9 Dec 2026).
  SELECT m.id
  FROM public.profiles pr
  JOIN budget.ministries m
    ON lower(btrim(m.name)) = lower(btrim(pr.ministry_name))
  JOIN public.user_organizations uo
    ON uo.user_id = pr.id AND uo.organization_id = m.organization_id
  WHERE pr.id = auth.uid()
    AND pr.ministry_name IS NOT NULL
    AND btrim(pr.ministry_name) <> ''
    AND m.is_active
    AND m.care_type IS NOT NULL
    AND (_care_type IS NULL OR m.care_type = _care_type)
$$;

COMMENT ON FUNCTION church.my_care_ministries(TEXT) IS
  'Care ministries the caller is on the team of: a current Serving assignment '
  '(Members > Serving), or their Users & roles Ministry in that branch '
  '(20260322443300). NULL = every care type.';

GRANT EXECUTE ON FUNCTION church.my_care_ministries(TEXT) TO authenticated;

-- ---------------------------------------------------------------------------
-- Guard: only an admin of the person's branch (or the server) may change a
-- login's Ministry.
-- ---------------------------------------------------------------------------
-- The "Users can update own profile" policy covers every column, so until now
-- any signed-in user could set their own profiles.ministry_name. With the rule
-- above that would put them on a care team (directory, visit notes, member
-- edits). The only writers in the app are admin screens (Users & roles edit,
-- Ministries rename) and the create-user / import-users functions (service
-- role), so this refuses nobody the app relies on. It also closes the same
-- self-assignment for budget requests.
CREATE OR REPLACE FUNCTION public.guard_profile_ministry_name()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.ministry_name IS NOT DISTINCT FROM OLD.ministry_name THEN
    RETURN NEW;
  END IF;
  -- Server-side writers: service role, SQL editor, migrations, triggers
  -- without a signed-in user.
  IF auth.uid() IS NULL OR coalesce(auth.role(), '') = 'service_role' THEN
    RETURN NEW;
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.user_organizations uo
        WHERE uo.user_id = NEW.id
          AND uo.organization_id IN (SELECT church.my_admin_orgs())) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Only an administrator can change which ministry a login belongs to'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS guard_profile_ministry_name ON public.profiles;
CREATE TRIGGER guard_profile_ministry_name
  BEFORE UPDATE OF ministry_name ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_ministry_name();
