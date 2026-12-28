REVOKE ALL ON FUNCTION :"app".allow_repair(uuid, uuid, text, text) FROM PUBLIC;

-- The runtime needs column UPDATE rights to acquire leases and park on the
-- tenth return. Once parked, only the owner's privileged routine may resume it.
CREATE FUNCTION :"app".guard_parked() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_user = TG_TABLE_SCHEMA THEN
    RAISE EXCEPTION 'Parked intent requires audited repair' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION :"app".guard_parked() FROM PUBLIC;
CREATE TRIGGER guard_parked BEFORE UPDATE ON :"app".outbox FOR EACH ROW
  WHEN (OLD.parked_at IS NOT NULL) EXECUTE FUNCTION :"app".guard_parked();

-- The restricted operator supplies a reviewed sender ID and SHA-256 of the
-- original bytes. It cannot supply an envelope, change a fact or clear a flag.
CREATE FUNCTION :"app".repair(ticket uuid, original uuid, intent text, expected bytea)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER STRICT
SET search_path = pg_catalog, :"app", pg_temp AS $$
DECLARE
  prior repair_audit%ROWTYPE;
  candidate outbox%ROWTYPE;
  body jsonb;
  replacement uuid;
  decision text := 'DENIED';
  allowed boolean;
BEGIN
  IF intent NOT IN ('RESUME','RETIRE','REISSUE') OR octet_length(expected) <> 32 THEN
    RAISE EXCEPTION 'Invalid repair request';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(ticket::text, 63));
  SELECT * INTO prior FROM repair_audit WHERE request_id=ticket;
  IF FOUND THEN
    IF prior.actor=session_user AND prior.old_id=original AND prior.action=intent AND prior.digest=expected THEN
      RETURN prior.outcome;
    END IF;
    RETURN 'DENIED';
  END IF;

  -- Inspect immutable identity first. Ordering must lock order and saga
  -- before locking the outbox. Recheck eligibility after all waits.
  SELECT * INTO candidate FROM outbox WHERE message_id=original;
  IF FOUND AND sha256(convert_to(candidate.envelope, 'UTF8'))=expected
      AND (candidate.attempts=10 OR (intent='REISSUE' AND candidate.sent_at IS NOT NULL)) THEN
    body := candidate.envelope::jsonb;
    allowed := body->>'messageId'=original::text AND body->>'opId'=candidate.op_id::text
      AND body->>'producer'=current_database() AND body->>'type' || '.v1'=candidate.route
      AND body->>'correlationId'=body->>'orderId' AND body->>'schemaVersion'='1'
      AND allow_repair((body->>'orderId')::uuid, candidate.op_id, candidate.route, intent);
    SELECT * INTO candidate FROM outbox WHERE message_id=original FOR UPDATE;
    IF allowed AND candidate.retired_at IS NULL AND candidate.lease_token IS NULL
        AND allow_repair((body->>'orderId')::uuid, candidate.op_id, candidate.route, intent)
        AND sha256(convert_to(candidate.envelope, 'UTF8'))=expected
        AND candidate.created_at >= clock_timestamp() - interval '30 days'
        AND NOT EXISTS (SELECT FROM outbox WHERE op_id=candidate.op_id
          AND created_at < clock_timestamp() - interval '30 days') THEN
      IF candidate.parked_at IS NOT NULL AND candidate.attempts=10 AND candidate.sent_at IS NULL THEN
        IF intent='RESUME' THEN
          UPDATE outbox SET parked_at=NULL, attempts=0, due_at=clock_timestamp() WHERE message_id=original;
          replacement := original;
          decision := 'RESUMED';
        ELSIF intent='RETIRE' THEN
          UPDATE outbox SET retired_at=clock_timestamp() WHERE message_id=original;
          decision := 'RETIRED';
        END IF;
      ELSIF intent='REISSUE' AND candidate.sent_at IS NOT NULL
          AND NOT EXISTS (SELECT FROM outbox WHERE op_id=candidate.op_id AND retired_at IS NULL
            AND (sent_at IS NULL OR sent_at>clock_timestamp()-interval '15 seconds')) THEN
        replacement := gen_random_uuid();
        INSERT INTO outbox(message_id,op_id,route,envelope)
          VALUES (replacement,candidate.op_id,candidate.route,
            (body || jsonb_build_object('messageId',replacement,'causationId',ticket,
              'occurredAt',to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))::text);
        decision := 'REISSUED';
      END IF;
    END IF;
  END IF;
  INSERT INTO repair_audit(request_id,actor,action,old_id,new_id,digest,outcome)
    VALUES(ticket,session_user,intent,original,replacement,expected,decision);
  RETURN decision;
END $$;
REVOKE ALL ON FUNCTION :"app".repair(uuid,uuid,text,bytea) FROM PUBLIC;
GRANT USAGE ON SCHEMA :"app" TO :"replay_role";
GRANT EXECUTE ON FUNCTION :"app".repair(uuid,uuid,text,bytea) TO :"replay_role";
INSERT INTO foundation.migrations(version, checksum) VALUES (:version, :'checksum');
COMMIT;
