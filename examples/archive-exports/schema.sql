CREATE TABLE archive_grants (
  purchase text PRIMARY KEY,
  customer text NOT NULL,
  deadline bigint NOT NULL,
  remaining integer NOT NULL DEFAULT 1 CHECK (remaining BETWEEN 0 AND 1),
  revoked boolean NOT NULL DEFAULT false
);

CREATE TABLE archive_operations (
  id uuid PRIMARY KEY,
  purchase text NOT NULL REFERENCES archive_grants,
  retry_key text NOT NULL,
  digest text NOT NULL,
  archive text NOT NULL,
  UNIQUE (purchase, retry_key)
);

CREATE TABLE archive_results (
  id uuid PRIMARY KEY,
  customer text NOT NULL,
  digest text NOT NULL,
  result jsonb NOT NULL
);
