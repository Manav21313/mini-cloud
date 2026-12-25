ALTER TABLE applications
  ADD desired_state text NOT NULL DEFAULT 'stopped' CHECK (desired_state IN ('running','stopped')),
  ADD health_status text NOT NULL DEFAULT 'unknown',
  ADD last_checked_at timestamptz,
  ADD started_at timestamptz,
  ADD health_path text NOT NULL DEFAULT '/',
  ADD http_enabled boolean NOT NULL DEFAULT true,
  ADD auto_recovery boolean NOT NULL DEFAULT false,
  ADD consecutive_failures integer NOT NULL DEFAULT 0,
  ADD restart_count integer NOT NULL DEFAULT 0,
  ADD attempt_streak integer NOT NULL DEFAULT 0;

UPDATE applications SET desired_state='running' WHERE status='running';

CREATE TABLE recovery_events (
  id bigserial PRIMARY KEY,
  application_id text NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  outcome text NOT NULL DEFAULT 'requested',
  reason text NOT NULL
);
CREATE INDEX recovery_history ON recovery_events(application_id, attempted_at DESC);
