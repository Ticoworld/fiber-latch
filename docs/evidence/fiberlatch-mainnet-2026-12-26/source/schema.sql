CREATE TABLE report_grants (
  id uuid PRIMARY KEY,
  mode text NOT NULL CHECK (mode IN ('sql', 'sdk')),
  merchant text NOT NULL,
  network text NOT NULL,
  provider text NOT NULL,
  purchase text NOT NULL,
  line_item text NOT NULL,
  payment text NOT NULL,
  customer text NOT NULL,
  issued_at integer NOT NULL,
  deadline integer NOT NULL CHECK (deadline > issued_at),
  budget integer NOT NULL CHECK (budget > 0),
  used integer NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND budget),
  revoked boolean NOT NULL DEFAULT false,
  receipt_id text UNIQUE,
  CHECK ((mode = 'sdk') = (receipt_id IS NOT NULL)),
  UNIQUE (mode, merchant, network, provider, purchase, line_item),
  UNIQUE (mode, merchant, network, provider, payment)
);

CREATE TABLE report_jobs (
  id uuid PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES report_grants (id),
  retry_key text NOT NULL,
  topic text NOT NULL,
  result text,
  UNIQUE (grant_id, retry_key)
);
