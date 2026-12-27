import { rm } from "node:fs/promises";
import { PoolClient } from "pg";
import { Application, ApplicationRegistry } from "../applications/registry.js";
import { locked } from "../applications/lifecycle.js";
import { pool } from "../database/connection.js";
import { probe } from "../applications/probe.js";
import { checkoutDirectory, Deployment, fail, version } from "./history.js";
import { bind, close } from "./proxy.js";
import { backend, removeOwned, rollback, runtime } from "./rollout.js";
import { drain, retain } from "./settings.js";

const registry = new ApplicationRegistry();

async function cleanup(db: PoolClient, app: Application, active?: Deployment) {
  const id = app.id;
  const {rows} = await db.query<Deployment & {expired:boolean,cleanup_pending:boolean}>(`
    SELECT *,status <> 'failed' AND row_number() OVER
      (ORDER BY (status='active') DESC, activated_at DESC NULLS LAST) > $2 AS expired
    FROM deployments WHERE application_id=$1 AND
      (status IN ('active','retired','rolled_back') OR cleanup_pending)`,[id,retain]);
  for (const d of rows) {
    if (d.status === "active" || (!d.cleanup_pending && !d.expired)) continue;
    if (active && d.status !== "failed") {
      if (active.stabilize_until && d.version === active.previous_version) continue;
      if (d.backend_port && (await bind(id,app.hostPort)).busy(d.backend_port)) {
        const {rows:[{elapsed}]} = await db.query("SELECT extract(epoch FROM clock_timestamp()-activated_at)*1000 AS elapsed FROM deployments WHERE id=$1",[active.id]);
        if (elapsed < drain) continue;
      }
    }
    await removeOwned(d,d.expired || d.status === "failed");
    await db.query(`UPDATE deployments SET cleanup_pending=false,
      status=CASE WHEN $2 THEN 'expired' ELSE status END WHERE id=$1`,[d.id,d.expired]);
  }
}

// A session holding the advisory lock is the only possible owner of a live candidate.
export async function reconcile(id: string) {
  await locked(id,async db=>{
    const app = await registry.require(id,db);
    const interrupted = await db.query(`SELECT id FROM deployments WHERE application_id=$1
      AND status IN ('cloning','building','starting','checking')`,[id]);
    for (const row of interrupted.rows) {
      await fail(db,row.id,"Interrupted before activation",app.proxied);
      if (app.proxied) await rm(checkoutDirectory(row.id),{recursive:true,force:true})
        .catch(error=>console.warn("Checkout cleanup failed",error));
    }
    if (!app.proxied) return;
    if (!app.activeVersion) {
      await cleanup(db,app);
      await db.query("DELETE FROM applications WHERE id=$1 AND active_version IS NULL",[id]);
      close(id);
      return;
    }
    const active = await version(db,id,app.activeVersion);
    const entry = await bind(id,app.hostPort);
    if (app.desiredState === "stopped") {
      entry.route();
      await db.query("UPDATE deployments SET stabilize_until=NULL WHERE id=$1 AND stabilize_until IS NOT NULL",[active.id]);
      await cleanup(db,app);
      return;
    }
    const info = await runtime.getContainer(active.container_id!).inspect().catch(error=>{
      if (error.statusCode !== 404) throw error;
      return undefined;
    });
    const port = info && backend(info,app,active);
    entry.route(port);
    if (port && active.backend_port !== port)
      await db.query("UPDATE deployments SET backend_port=$2 WHERE id=$1",[active.id,port]);

    if (active.stabilize_until && active.previous_version) {
      const failures = port && await probe(port,app.healthPath) ? 0 : active.failures+1;
      if (failures >= 3) {
        try {
          await rollback(db,app,active.previous_version,true);
          return;
        } catch (error) {
          // The target was not safe. Leave the route alone and resume normal crash recovery.
          console.error("Automatic rollback failed",id,error);
          await db.query("UPDATE deployments SET stabilize_until=NULL,failure_reason=$2 WHERE id=$1",[active.id,String(error)]);
          return;
        }
      }
      await db.query(`UPDATE deployments SET failures=$2,stabilize_until=
        CASE WHEN $2=0 AND stabilize_until<=clock_timestamp() THEN NULL ELSE stabilize_until END WHERE id=$1`,
        [active.id,failures]);
    }
    await cleanup(db,app,active);
  },true);
}

export class Reconciler {
  private timer?: NodeJS.Timeout;
  private tasks = new Map<string,Promise<void>>();
  private sweep?: Promise<void>;

  private async tick() {
    const {rows} = await pool.query(`SELECT id FROM applications WHERE proxied OR EXISTS (
      SELECT 1 FROM deployments WHERE application_id=applications.id AND status='starting')`);
    for (const {id} of rows) {
      if (this.tasks.has(id)) continue;
      this.tasks.set(id,reconcile(id).catch(error=>console.warn("Deployment reconciliation",id,error.message))
        .finally(()=>{this.tasks.delete(id);}));
    }
  }

  async start() {
    await this.tick();
    await Promise.all(this.tasks.values());
    this.timer = setInterval(()=>{
      if (!this.sweep) this.sweep = this.tick().catch(error=>console.warn("Deployment sweep",error.message))
        .finally(()=>{this.sweep=undefined;});
    },1000);
  }

  async stop() {
    clearInterval(this.timer);
    await this.sweep;
    await Promise.all(this.tasks.values());
  }
}
