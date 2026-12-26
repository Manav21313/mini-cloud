CREATE TABLE container_metrics (
  application_id text NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  container_id text NOT NULL,
  sampled_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  uptime_seconds double precision NOT NULL CHECK (uptime_seconds >= 0),
  cpu_pct double precision,
  memory_mb double precision,
  memory_limit_mb double precision,
  memory_pct double precision,
  rx_bytes bigint,
  tx_bytes bigint,
  read_bytes bigint,
  write_bytes bigint,
  rx_bps double precision,
  tx_bps double precision,
  read_bps double precision,
  write_bps double precision,
  PRIMARY KEY (application_id, sampled_at)
);
CREATE INDEX container_metrics_time ON container_metrics(sampled_at);
