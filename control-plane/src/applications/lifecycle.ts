import { PoolClient } from "pg";
import { pool } from "../database/connection.js";
import { ApplicationRegistry, Application, RegistryError } from "./registry.js";
import { validPath } from "./probe.js";
import { DockerControl } from "../docker/control.js";

import { begin, Deployment, fail, recordDirect } from "../deployments/history.js";
import { close, route } from "../deployments/proxy.js";
import { removeOwned } from "../deployments/rollout.js";

const registry = new ApplicationRegistry();

// Session lock spans separate committed writes so intent survives a process crash.
export async function locked<T>(id: string, work: (db: PoolClient) => Promise<T>, skipBusy = false): Promise<T | undefined> {
  const db = await pool.connect();
  const disconnected = (error: Error) => {
    discard = true;
    console.warn("Lost application lock",id,error.message);
  };
  db.on("error",disconnected);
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
    db.off("error",disconnected);
    db.release(discard);
  }
}

export { validPath } from "./probe.js";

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
    app = await registry.require(app.id, db);
    if (app.proxied) {
      if (!app.managedId) throw new RegistryError("No active deployment",409);
      control = new DockerControl({ ...app,imageName:app.image });
    }
    // Suppress automatic starts even if deletion or deployment is interrupted.
    await db.query(`UPDATE applications SET desired_state='stopped', health_status='unknown',
      consecutive_failures=0, attempt_streak=0 WHERE id=$1`, [app.id]);
    if (action === "remove") {
      if (app.proxied) {
        close(app.id);
        const {rows} = await db.query<Deployment>("SELECT * FROM deployments WHERE application_id=$1 AND (status='active' OR cleanup_pending)",[app.id]);
        for (const d of rows) await removeOwned(d,d.status==="failed");
      } else await control.remove();
      await db.query("DELETE FROM applications WHERE id=$1", [app.id]);
      return { message: `${app.name} deleted.` };
    }
    const deployment = action === "deploy" && !app.proxied ? await begin(db,app) : undefined;
    let result;
    try {
      result = await control[action]();
      if (deployment) await recordDirect(db,deployment,result.status.imageId!,result.status.containerId!);
    } catch (error) {
      if (deployment) await fail(db,deployment.id,String(error),false);
      throw error;
    }
    if (app.proxied) route(app.id,result.status.backendPort);
    const { state, running, startedAt } = result.status;
    await db.query(`UPDATE applications SET desired_state=$2, status=$3, started_at=$4,
      health_status=$5 WHERE id=$1`, [app.id, action === "stop" ? "stopped" : "running",
      state, running ? startedAt : null, running ? "starting" : "stopped"]);
    return { application: await registry.require(app.id, db), ...result };
  });
}
