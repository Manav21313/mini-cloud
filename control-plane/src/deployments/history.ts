import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { PoolClient } from "pg";
import type { Application } from "../applications/registry.js";
import { pool } from "../database/connection.js";

// Database UUIDs give interrupted builds an exact disposable checkout path.
export function checkoutDirectory(id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("Invalid deployment id");
  return join(tmpdir(),"minicloud-build-"+id);
}

export interface Deployment {
  id: string;
  application_id: string;
  version: number;
  status: string;
  image_id: string | null;
  container_id: string | null;
  backend_port: number | null;
  previous_version: number | null;
  stabilize_until: Date | null;
  failures: number;
}

export async function transaction<T>(db: PoolClient, work: () => Promise<T>) {
  await db.query("BEGIN");
  try {
    const result = await work();
    await db.query("COMMIT");
    return result;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function history(id: string) {
  return (await pool.query(`SELECT * FROM deployments WHERE application_id=$1 ORDER BY version DESC`, [id])).rows;
}

export async function version(db: PoolClient, id: string, number: number) {
  return (await db.query<Deployment>("SELECT * FROM deployments WHERE application_id=$1 AND version=$2",
    [id, number])).rows[0];
}

// The application's session advisory lock covers allocation through activation or failure.
export async function begin(db: PoolClient, app: Application, id = randomUUID()) {
  return (await db.query<Deployment>(`INSERT INTO deployments
      (id,application_id,version,repository_url,branch,status)
    SELECT $1,$2,coalesce(max(version),0)+1,$3,$4,$5 FROM deployments WHERE application_id=$2
    RETURNING *`, [id,app.id,app.repositoryUrl,app.branch,app.proxied ? "cloning" : "starting"])).rows[0];
}

export const duration = "round(extract(epoch FROM clock_timestamp()-created_at)*1000)";

export async function fail(db: PoolClient, id: string, reason: string, cleanup: boolean) {
  return (await db.query(`UPDATE deployments SET status='failed', duration_ms=${duration},
    failure_reason=$2, logs=right(logs || E'\\n' || $2,24000), cleanup_pending=$3
    WHERE id=$1 AND status IN ('cloning','building','starting','checking')`,
    [id,reason.replaceAll("\0","").slice(-16000),cleanup])).rowCount;
}

export async function recordDirect(db: PoolClient, d: Deployment, imageId: string, containerId: string) {
  await transaction(db, async () => {
    await db.query("UPDATE deployments SET status='retired' WHERE application_id=$1 AND status='active'",[d.application_id]);
    await db.query(`UPDATE deployments SET image_id=$2,container_id=$3,status='active',
      logs='Direct Docker deployment',activated_at=clock_timestamp(),duration_ms=${duration} WHERE id=$1`,
      [d.id,imageId,containerId]);
    await db.query("UPDATE applications SET active_version=$2 WHERE id=$1",[d.application_id,d.version]);
  });
}
