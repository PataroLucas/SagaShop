BEGIN;
SET LOCAL ROLE identity_migrator;
CREATE SCHEMA auth;
REVOKE ALL ON SCHEMA auth FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE auth.users (
  subject uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email_normalized text UNIQUE NOT NULL,
  salt bytea NOT NULL CHECK (octet_length(salt) = 16),
  password_hash bytea NOT NULL CHECK (octet_length(password_hash) = 32),
  password_scheme text NOT NULL DEFAULT 'argon2id-v1' CHECK (password_scheme = 'argon2id-v1'),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'DISABLED')),
  credential_version integer NOT NULL DEFAULT 1,
  role_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE auth.grants (
  subject uuid REFERENCES auth.users,
  permission text CHECK (permission IN ('catalog.write', 'inventory.write')),
  granted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (subject, permission)
);
CREATE TABLE auth.sessions (
  token_digest bytea PRIMARY KEY CHECK (octet_length(token_digest) = 32),
  subject uuid NOT NULL REFERENCES auth.users,
  issued_at timestamptz NOT NULL,
  last_seen_at timestamptz NOT NULL,
  absolute_end timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_subject ON auth.sessions(subject) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry ON auth.sessions(absolute_end);
CREATE TABLE auth.login_limits (
  bucket_digest bytea PRIMARY KEY,
  window_start timestamptz NOT NULL,
  attempts smallint NOT NULL CHECK (attempts BETWEEN 1 AND 5)
);
CREATE INDEX limits_expiry ON auth.login_limits(window_start);

-- Serialize new buckets only. Bound both retained rows and denial work for nonexistent accounts.
CREATE FUNCTION auth.admit(bucket bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM auth.login_limits WHERE bucket_digest = bucket) THEN
    PERFORM pg_advisory_xact_lock(21001);
    DELETE FROM auth.login_limits WHERE window_start <= clock_timestamp() - interval '1 minute';
    IF (SELECT count(*) FROM auth.login_limits) >= 4096 THEN RETURN false; END IF;
  END IF;
  INSERT INTO auth.login_limits AS l VALUES (bucket, clock_timestamp(), 1)
  ON CONFLICT (bucket_digest) DO UPDATE SET
    attempts = CASE WHEN l.window_start <= excluded.window_start - interval '1 minute'
                    THEN 1 ELSE l.attempts + 1 END,
    window_start = CASE WHEN l.window_start <= excluded.window_start - interval '1 minute'
                        THEN excluded.window_start ELSE l.window_start END
  WHERE l.attempts < 5 OR l.window_start <= excluded.window_start - interval '1 minute';
  RETURN FOUND;
END $$;

CREATE TABLE auth.grant_audit (
  request_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_name name NOT NULL DEFAULT session_user,
  subject uuid NOT NULL,
  permission text NOT NULL,
  action text NOT NULL,
  decision text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION auth.invalidate() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.password_hash <> OLD.password_hash OR NEW.salt <> OLD.salt THEN
    NEW.credential_version := OLD.credential_version + 1;
  END IF;
  IF (NEW.status, NEW.credential_version, NEW.role_version) IS DISTINCT FROM
     (OLD.status, OLD.credential_version, OLD.role_version) THEN
    UPDATE auth.sessions SET revoked_at = clock_timestamp()
      WHERE subject = OLD.subject AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invalidate BEFORE UPDATE ON auth.users
FOR EACH ROW EXECUTE FUNCTION auth.invalidate();

CREATE PROCEDURE auth.change_grant(target uuid, capability text, operation text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE changed boolean;
BEGIN
  IF target IS NULL OR capability IS NULL OR capability NOT IN ('catalog.write', 'inventory.write')
      OR operation IS NULL OR operation NOT IN ('grant', 'revoke') THEN
    RAISE EXCEPTION 'Invalid grant request';
  END IF;
  PERFORM 1 FROM auth.users WHERE subject = target FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown subject'; END IF;
  IF operation = 'grant' THEN
    INSERT INTO auth.grants(subject, permission) VALUES (target, capability) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM auth.grants WHERE subject = target AND permission = capability;
  END IF;
  changed := FOUND;
  IF changed THEN
    UPDATE auth.users SET role_version = role_version + 1 WHERE subject = target;
  END IF;
  INSERT INTO auth.grant_audit(subject, permission, action, decision)
    VALUES (target, capability, operation, CASE WHEN changed THEN 'changed' ELSE 'unchanged' END);
END $$;

-- The password check finishes before this statement starts. Recheck under the user lock.
CREATE FUNCTION auth.issue(target uuid, verified_version integer, digest bytea) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE issued timestamptz;
BEGIN
  PERFORM 1 FROM auth.users
    WHERE subject = target AND status = 'ACTIVE' AND credential_version = verified_version FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  issued := clock_timestamp();
  INSERT INTO auth.sessions VALUES (digest, target, issued, issued, issued + interval '12 hours', NULL);
  RETURN issued + interval '12 hours';
END $$;

-- The hot read does not take a row lock. Only an overdue touch or logout locks a session.
CREATE FUNCTION auth.inspect(digest bytea, logout boolean)
RETURNS TABLE(subject uuid, permissions text[], absolute_end timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE touch boolean;
BEGIN
  SELECT u.subject, ARRAY(SELECT g.permission FROM auth.grants g WHERE g.subject = u.subject ORDER BY 1),
         s.absolute_end, s.last_seen_at <= clock_timestamp() - interval '60 seconds'
    INTO subject, permissions, absolute_end, touch
    FROM auth.sessions s JOIN auth.users u ON u.subject = s.subject
   WHERE s.token_digest = digest AND u.status = 'ACTIVE' AND s.revoked_at IS NULL
     AND s.absolute_end > clock_timestamp() AND s.last_seen_at > clock_timestamp() - interval '30 minutes';
  IF NOT FOUND THEN RETURN; END IF;
  IF logout OR touch THEN
    PERFORM 1 FROM auth.sessions s WHERE s.token_digest = digest FOR UPDATE;
    UPDATE auth.sessions s SET
      revoked_at = CASE WHEN logout THEN clock_timestamp() END,
      last_seen_at = CASE WHEN logout THEN s.last_seen_at ELSE clock_timestamp() END
    WHERE s.token_digest = digest AND s.revoked_at IS NULL
      AND s.absolute_end > clock_timestamp() AND s.last_seen_at > clock_timestamp() - interval '30 minutes'
      AND (logout OR s.last_seen_at <= clock_timestamp() - interval '60 seconds');
    IF NOT FOUND THEN
      IF NOT logout THEN
        RETURN QUERY SELECT * FROM auth.inspect(digest, false);
      END IF;
      RETURN;
    END IF;
  END IF;
  RETURN NEXT;
END $$;

REVOKE EXECUTE ON ALL ROUTINES IN SCHEMA auth FROM PUBLIC;
GRANT USAGE ON SCHEMA auth TO identity, identity_operator;
GRANT INSERT (email_normalized, salt, password_hash),
      SELECT (subject, email_normalized, salt, password_hash, credential_version) ON auth.users TO identity;
GRANT EXECUTE ON FUNCTION auth.admit(bytea), auth.issue(uuid, integer, bytea),
  auth.inspect(bytea, boolean) TO identity;
GRANT EXECUTE ON PROCEDURE auth.change_grant(uuid, text, text) TO identity_operator;
INSERT INTO foundation.migrations(version) VALUES (2);
COMMIT;
