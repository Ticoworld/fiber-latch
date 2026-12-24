-- Explicit host-applied migration. Dispatchers must execute external work only
-- after claim and mark completion only after their own idempotent side effect.
CREATE TABLE public.operation_outbox (
  operation_id text PRIMARY KEY CHECK (length(operation_id) > 0),
  operation_key text NOT NULL UNIQUE CHECK (length(operation_key) > 0),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  worker_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  completed_at timestamptz
);
CREATE INDEX operation_outbox_ready_idx ON public.operation_outbox (available_at, operation_id)
  WHERE status IN ('pending', 'processing');
