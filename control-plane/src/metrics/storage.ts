import { pool } from "../database/connection.js";
import type { measure } from "./measure.js";

export async function record(id: string, data: ReturnType<typeof measure>) {
  await pool.query(`INSERT INTO container_metrics
    SELECT m.* FROM jsonb_populate_record(NULL::container_metrics, $1) m
    JOIN applications a ON a.id=m.application_id
    WHERE NOT a.proxied OR EXISTS (SELECT 1 FROM deployments d
      WHERE d.application_id=a.id AND d.version=a.active_version AND d.container_id=m.container_id)
    ON CONFLICT DO NOTHING`, [{ application_id: id, ...data }]);
}

export async function prune(days: number) {
  // Commit small batches so a long outage doesn't require one large transaction.
  let result;
  do {
    result = await pool.query(`DELETE FROM container_metrics WHERE ctid IN (
      SELECT ctid FROM container_metrics WHERE sampled_at < now() - $1 * interval '1 day'
      ORDER BY sampled_at LIMIT 5000)`, [days]);
  } while (result.rowCount === 5000);
}
