-- Separate from the original pet_companion schema. No original objects are changed.
CREATE SCHEMA IF NOT EXISTS silicon_genesis;
CREATE TABLE IF NOT EXISTS silicon_genesis.schema_version (
  version integer PRIMARY KEY, installed_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO silicon_genesis.schema_version(version) VALUES (1) ON CONFLICT DO NOTHING;
-- Preserve the physical row and all existing FK targets on a v1 upgrade.
DO $$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('silicon_genesis:writer',0)) THEN
    RAISE EXCEPTION '应用正在使用存档，请退出后再更新存储';
  END IF;
  IF to_regclass('silicon_genesis.life_state_base') IS NULL
     AND to_regclass('silicon_genesis.life_state') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_class WHERE oid='silicon_genesis.life_state'::regclass
      AND (relrowsecurity OR relacl IS NOT NULL)) THEN
      RAISE EXCEPTION '存档有自定义访问控制，需要在升级时同步这些权限';
    END IF;
    ALTER TABLE silicon_genesis.life_state RENAME TO life_state_base;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS silicon_genesis.life_state_base (
  pet_id text PRIMARY KEY,
  version bigint NOT NULL CHECK (version >= 0),
  payload jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (payload->>'petId' = pet_id),
  CHECK ((payload->>'version')::bigint = version),
  CHECK (jsonb_typeof(payload->'legacy') = 'object'),
  CHECK (jsonb_typeof(payload->'humanity') = 'object'),
  CHECK (jsonb_typeof(payload->'life') = 'object')
);
-- Keep fast-changing fields in a bounded overlay and retain prior chat overlays.
ALTER TABLE silicon_genesis.life_state_base ADD COLUMN IF NOT EXISTS chat_patch jsonb;
ALTER TABLE silicon_genesis.life_state_base ADD COLUMN IF NOT EXISTS base_generation uuid;

CREATE OR REPLACE FUNCTION silicon_genesis.mark_life_base_write() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.base_generation := gen_random_uuid();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS life_base_write ON silicon_genesis.life_state_base;
CREATE TRIGGER life_base_write BEFORE INSERT OR UPDATE OF payload ON silicon_genesis.life_state_base
FOR EACH ROW EXECUTE FUNCTION silicon_genesis.mark_life_base_write();

CREATE OR REPLACE FUNCTION silicon_genesis.apply_archive_delta(source jsonb, delta jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  result jsonb;
  target_length integer;
  retained_length integer;
  change record;
  added jsonb;
BEGIN
  IF delta ? 'set' THEN
    RETURN delta->'set';
  ELSIF delta ? 'items' THEN
    target_length := (delta->>'length')::integer;
    retained_length := LEAST(jsonb_array_length(source), target_length);
    IF target_length = 0 THEN RETURN '[]'::jsonb; END IF;
    result := source;
    IF retained_length < jsonb_array_length(source) THEN
      result := jsonb_path_query_array(source, '$[0 to $last]', jsonb_build_object('last', retained_length-1));
    END IF;
    -- The overlay is bounded. Iterate its edits without sorting the stored array.
    FOR change IN SELECT key, value FROM jsonb_each(delta->'items') WHERE key::integer < retained_length LOOP
      result := jsonb_set(result, ARRAY[change.key],
        silicon_genesis.apply_archive_delta(result->(change.key::integer), change.value), false);
    END LOOP;
    IF target_length = retained_length THEN RETURN result; END IF;
    SELECT jsonb_agg(silicon_genesis.apply_archive_delta(NULL, delta->'items'->slot::text) ORDER BY slot)
    INTO added FROM generate_series(retained_length, target_length-1) AS slot;
    RETURN result || added;
  END IF;
  SELECT COALESCE(jsonb_object_agg(key, silicon_genesis.apply_archive_delta(source->key, patch)), '{}'::jsonb)
  INTO result FROM jsonb_each(delta->'fields') AS changes(key,patch);
  RETURN (source - ARRAY(SELECT jsonb_array_elements_text(delta->'remove'))) || result;
END $$;

CREATE OR REPLACE VIEW silicon_genesis.life_state AS
SELECT pet_id, COALESCE((chat_patch->>'version')::bigint,version) AS version,
  CASE WHEN chat_patch IS NULL THEN payload
  WHEN chat_patch ? 'delta' THEN silicon_genesis.apply_archive_delta(payload,chat_patch->'delta')
    || jsonb_build_object('version',chat_patch->'version')
  ELSE
    payload || jsonb_build_object('version',chat_patch->'version',
      'legacy',(payload->'legacy') || (chat_patch->'legacy') ||
        CASE WHEN chat_patch->'turns'='{}'::jsonb THEN '{}'::jsonb ELSE jsonb_build_object(
          'chatTurns',COALESCE(payload#>'{legacy,chatTurns}','{}'::jsonb) || (chat_patch->'turns')) END,
      'life',(payload->'life') || (chat_patch->'life') ||
        jsonb_build_object('events',(payload#>'{life,events}') || (chat_patch->'events')))
  END AS payload,updated_at
FROM silicon_genesis.life_state_base;
ALTER VIEW silicon_genesis.life_state ALTER COLUMN updated_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION silicon_genesis.write_life_state() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    INSERT INTO silicon_genesis.life_state_base(pet_id,version,payload,updated_at)
      VALUES(NEW.pet_id,NEW.version,NEW.payload,COALESCE(NEW.updated_at,now()));
  ELSIF TG_OP='UPDATE' THEN
    UPDATE silicon_genesis.life_state_base SET pet_id=NEW.pet_id,version=NEW.version,
      payload=NEW.payload,updated_at=NEW.updated_at,chat_patch=NULL
      WHERE pet_id=OLD.pet_id AND COALESCE((chat_patch->>'version')::bigint,version)=OLD.version;
    IF NOT FOUND THEN RAISE serialization_failure USING MESSAGE='life state changed'; END IF;
  ELSE
    DELETE FROM silicon_genesis.life_state_base WHERE pet_id=OLD.pet_id
      AND COALESCE((chat_patch->>'version')::bigint,version)=OLD.version;
    IF NOT FOUND THEN RAISE serialization_failure USING MESSAGE='life state changed'; END IF;
    RETURN OLD;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS life_state_write ON silicon_genesis.life_state;
CREATE TRIGGER life_state_write INSTEAD OF INSERT OR UPDATE OR DELETE ON silicon_genesis.life_state
FOR EACH ROW EXECUTE FUNCTION silicon_genesis.write_life_state();
INSERT INTO silicon_genesis.schema_version(version) VALUES (5) ON CONFLICT DO NOTHING;
INSERT INTO silicon_genesis.schema_version(version) VALUES (6) ON CONFLICT DO NOTHING;
ALTER TABLE IF EXISTS silicon_genesis.memory_index_status
  ADD COLUMN IF NOT EXISTS indexed_version bigint,
  ADD COLUMN IF NOT EXISTS document_fingerprint text;
INSERT INTO silicon_genesis.schema_version(version) VALUES (7) ON CONFLICT DO NOTHING;
-- Immutable migration material. It is deliberately not interpreted as a new
-- active state until the legacy stores have an audited mapping and cutover.
CREATE TABLE IF NOT EXISTS silicon_genesis.legacy_import (
  source_key text PRIMARY KEY,
  source_revision bigint NOT NULL,
  source_checksum text NOT NULL,
  snapshot jsonb NOT NULL,
  records jsonb NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS silicon_genesis.legacy_document (
  source_key text NOT NULL REFERENCES silicon_genesis.legacy_import(source_key),
  name text NOT NULL,
  content text NOT NULL,
  PRIMARY KEY(source_key, name)
);
CREATE TABLE IF NOT EXISTS silicon_genesis.outbox (
  action_id text PRIMARY KEY,
  pet_id text NOT NULL REFERENCES silicon_genesis.life_state_base(pet_id),
  action_type text NOT NULL,
  payload jsonb NOT NULL,
  state text NOT NULL CHECK (state IN ('pending','dispatched','completed','failed','cancelled','unknown')),
  receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS silicon_genesis_outbox_pending ON silicon_genesis.outbox(created_at) WHERE state = 'pending';
-- Queue bookkeeping, not a second copy of pet state.
CREATE TABLE IF NOT EXISTS silicon_genesis.wake_state (
  pet_id text PRIMARY KEY REFERENCES silicon_genesis.life_state_base(pet_id),
  processed_count bigint NOT NULL DEFAULT 0 CHECK (processed_count >= 0),
  next_wake_at timestamptz NOT NULL DEFAULT 'epoch',
  lease_token text,
  lease_until timestamptz,
  claimed_count bigint,
  CHECK ((lease_token IS NULL AND lease_until IS NULL AND claimed_count IS NULL) OR
         (lease_token IS NOT NULL AND lease_until IS NOT NULL AND claimed_count IS NOT NULL))
);
