-- Explicit host-applied migration for variable-unit allowances.
CREATE TABLE public.usage_grants (
  grant_id text PRIMARY KEY CHECK (length(grant_id) > 0),
  subject text NOT NULL CHECK (length(subject) > 0),
  resource_id text NOT NULL CHECK (length(resource_id) > 0),
  unit text NOT NULL CHECK (length(unit) > 0),
  allowance_units bigint NOT NULL CHECK (allowance_units BETWEEN 1 AND 9007199254740991),
  consumed_units bigint NOT NULL DEFAULT 0 CHECK (consumed_units BETWEEN 0 AND allowance_units),
  expires_at bigint NOT NULL CHECK (expires_at BETWEEN 0 AND 9007199254740991)
);
