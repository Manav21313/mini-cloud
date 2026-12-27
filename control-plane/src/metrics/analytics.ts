import { pool } from "../database/connection.js";
import type { Collector } from "./collector.js";
import { thresholds } from "./settings.js";

export const ranges = new Map([[5,5],[30,10],[60,20],[1440,480]]);

// Pool observations across selected applications. Compute statistics before bucketing.
export async function history(id: string | null, minutes: number) {
  const width = ranges.get(minutes);
  if (!width) throw Error("Unsupported range");
  const { rows: [result] } = await pool.query(`
    WITH bounds AS (
      SELECT now() - $1 * interval '1 minute' AS first, $2 * interval '1 second' AS step
    ), samples AS (
      SELECT date_bin(step,sampled_at,first) AS t, cpu_pct, memory_mb,
             rx_bps, tx_bps, read_bps, write_bps
      FROM container_metrics CROSS JOIN bounds
      WHERE sampled_at >= first AND sampled_at < now()
        AND ($3::text IS NULL OR application_id=$3)
    ), summary AS (
      SELECT count(cpu_pct)::int AS cpu_count, count(memory_mb)::int AS memory_count,
        avg(cpu_pct) AS cpu_mean, max(cpu_pct) AS cpu_peak,
        stddev_samp(cpu_pct) AS cpu_sd,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY cpu_pct) AS cpu_p95,
        avg(memory_mb) AS memory_mean, max(memory_mb) AS memory_peak,
        stddev_samp(memory_mb) AS memory_sd,
        percentile_cont(0.95) WITHIN GROUP (ORDER BY memory_mb) AS memory_p95
      FROM samples
    ), buckets AS (
      SELECT t, avg(cpu_pct) AS cpu, avg(memory_mb) AS memory,
        avg(rx_bps) AS rx, avg(tx_bps) AS tx, avg(read_bps) AS disk_read, avg(write_bps) AS disk_write
      FROM samples GROUP BY t
    ), points AS (
      SELECT t, cpu, memory, rx, tx, disk_read, disk_write,
        CASE WHEN count(cpu) OVER w=3 THEN avg(cpu) OVER w END AS cpu_avg,
        CASE WHEN count(memory) OVER w=3 THEN avg(memory) OVER w END AS memory_avg
      FROM bounds CROSS JOIN LATERAL generate_series(first,now()-step,step) series(t)
      LEFT JOIN buckets USING(t)
      WINDOW w AS (ORDER BY t ROWS BETWEEN 2 PRECEDING AND CURRENT ROW)
    )
    SELECT summary.*, (SELECT json_agg(points ORDER BY t) FROM points) AS points,
      (SELECT count(*)::int FROM recovery_events, bounds
       WHERE attempted_at>=first AND ($3 IS NULL OR application_id=$3)) AS attempts
    FROM summary`, [minutes,width,id]);
  return result;
}

async function loadDashboard(collector: Collector, id: string | null, minutes: number) {
  const { rows } = await pool.query(`SELECT a.id,a.name,a.status,a.health_status,d.container_id AS managed_id
    FROM applications a LEFT JOIN deployments d ON a.proxied AND d.application_id=a.id AND d.version=a.active_version
    WHERE NOT a.proxied OR d.container_id IS NOT NULL ORDER BY a.name`);
  const apps = rows.map(({managed_id,...app}) => ({ ...app,
    latest: app.status === "running" ? collector.latest(app.id,managed_id) : null }));
  return { apps, thresholds, seconds: ranges.get(minutes), history: await history(id, minutes) };
}

// Tabs notified by the same event can share an in-flight range query.
const pending = new Map<string, ReturnType<typeof loadDashboard>>();
export function dashboard(collector: Collector, id: string | null, minutes: number) {
  const key = JSON.stringify([minutes, id]);
  const existing = pending.get(key);
  if (existing) return existing;
  const request = loadDashboard(collector, id, minutes).finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}
