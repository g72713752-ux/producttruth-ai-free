-- ProductTruth AI — Non-blocking signup profile bootstrap
-- Wraps handle_new_user() so a non-critical profile/user_roles bootstrap failure
-- is logged and does not roll back auth.users creation.

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  BEGIN
    INSERT INTO public.profiles (id, email, full_name)
    VALUES (
      NEW.id,
      COALESCE(NEW.email, ''),
      COALESCE(NEW.raw_user_meta_data->>'full_name', NULL)
    )
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.user_roles (user_id, role)
    VALUES (NEW.id, 'user')
    ON CONFLICT (user_id, role) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    -- Best-effort audit log; logging must never block user creation either.
    BEGIN
      INSERT INTO public.audit_logs (
        actor_user_id,
        action,
        target_type,
        target_id,
        details
      )
      VALUES (
        NEW.id,
        'PROFILE_BOOTSTRAP_FAILED',
        'auth_user',
        NEW.id::TEXT,
        jsonb_build_object('sqlstate', SQLSTATE, 'error', SQLERRM)
      );
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;

    RAISE WARNING 'handle_new_user failed for user %: % (%)', NEW.id, SQLERRM, SQLSTATE;
  END;

  RETURN NEW;
END;
$$;

-- Preserve the least-privilege grants established by migration 0005.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO postgres, service_role;
