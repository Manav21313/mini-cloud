import { PoolClient } from "pg";
import { pool } from "../database/connection.js";
import { ApplicationRegistry, Application, RegistryError } from "./registry.js";
import { DockerControl } from "../docker/control.js";

const registry = new ApplicationRegistry();

// Session lock spans separate committed writes so intent survives a process crash.
export async function locked<T>(id: string, work: (db: PoolClient) => Promise<T>, skipBusy = false): Promise<T | undefined> {
  const db = await pool.connect();
  let acquired = false;
  let discard = false;
  try {
    const lock = skipBusy ? "pg_try_advisory_lock" : "pg_advisory_lock";
    const result = await db.query(`SELECT ${lock}(738106, hashtext($1)) AS ok`, [id]);
    if (skipBusy && !result.rows[0].ok) return;
    acquired = true;
    return await work(db);
  } finally {
    if (acquired) {
      try { await db.query("SELECT pg_advisory_unlock(738106, hashtext($1))", [id]); }
      catch { discard = true; }
    }
    db.release(discard);
  }
}

export function validPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 512 && /^\/[A-Za-z0-9._~/-]*$/.test(path)
    && !path.includes("//") && !path.split("/").some(part => part === "." || part === "..");
}

export async function configure(id: string, body: Record<string, unknown>) {
  return locked(id, async db => {
    const app = await registry.require(id, db);
    const { healthPath = app.healthPath, httpEnabled = app.httpEnabled, autoRecovery = app.autoRecovery } = body;
    if (!validPath(healthPath) || typeof httpEnabled !== "boolean" || typeof autoRecovery !== "boolean")
      throw new RegistryError("Use a local path like /health and boolean monitoring settings", 400);
    await db.query(`UPDATE applications SET health_path=$2, http_enabled=$3, auto_recovery=$4,
      health_status='unknown', consecutive_failures=0, attempt_streak=0 WHERE id=$1`,
      [id, healthPath, httpEnabled, autoRecovery]);
    return registry.require(id, db);
  });
}

export type Action = "deploy" | "restart" | "stop" | "remove";

export async function manual(app: Application, control: DockerControl, action: Action) {
  return locked(app.id, async db => {
    await registry.require(app.id, db);
    // Suppress automatic starts even if deletion or deployment is interrupted.
    await db.query(`UPDATE applications SET desired_state='stopped', health_status='unknown',
      consecutive_failures=0, attempt_streak=0 WHERE id=$1`, [app.id]);
    if (action === "remove") {
      await control.remove();
      await db.query("DELETE FROM applications WHERE id=$1", [app.id]);
      return { message: `${app.name} deleted.` };
    }
    const result = await control[action]();
    const { state, running, startedAt } = result.status;
    await db.query(`UPDATE applications SET desired_state=$2, status=$3, started_at=$4,
      health_status=$5 WHERE id=$1`, [app.id, action === "stop" ? "stopped" : "running",
      state, running ? startedAt : null, running ? "starting" : "stopped"]);
    return { application: await registry.require(app.id, db), ...result };
  });
}
