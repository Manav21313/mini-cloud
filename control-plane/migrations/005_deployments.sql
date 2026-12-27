ALTER TABLE applications
  ADD proxied boolean NOT NULL DEFAULT false,
  ADD active_version integer;

CREATE TABLE deployments (
  id uuid PRIMARY KEY,
  application_id text NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  commit_sha text,
  repository_url text,
  branch text,
  image_id text,
  container_id text,
  backend_port integer CHECK (backend_port BETWEEN 1 AND 65535),
  status text NOT NULL CHECK (status IN
    ('cloning','building','starting','checking','active','retired','failed','rolled_back','expired')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  duration_ms bigint,
  failure_reason text,
  activated_at timestamptz,
  logs text NOT NULL DEFAULT '',
  previous_version integer,
  stabilize_until timestamptz,
  failures integer NOT NULL DEFAULT 0,
  cleanup_pending boolean NOT NULL DEFAULT false,
  UNIQUE (application_id, version)
);
CREATE UNIQUE INDEX one_active_version ON deployments(application_id) WHERE status='active';
CREATE UNIQUE INDEX one_candidate ON deployments(application_id)
  WHERE status IN ('cloning','building','starting','checking');
