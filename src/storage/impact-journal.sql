CREATE TABLE IF NOT EXISTS silicon_genesis.pending_body_observation (
  pet_id text PRIMARY KEY,
  base_version bigint NOT NULL CHECK (base_version >= 0),
  patch jsonb NOT NULL CHECK (jsonb_typeof(patch) = 'object')
);
