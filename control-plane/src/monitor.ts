import Docker from "dockerode";
import { get } from "node:http";
import { pool } from "./database/connection.js";
import { Application, ApplicationRegistry } from "./applications/registry.js";
import { locked, validPath } from "./applications/lifecycle.js";
import { ContainerStatus, DockerControl } from "./docker/control.js";

const registry = new ApplicationRegistry();
const docker = new Docker({ timeout: 20000 });

export function probe(port: number, path: string): Promise<boolean> {
  if (!validPath(path) || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise(resolve => {
    // No redirects, connection reuse, proxy lookup or response body buffering.
    const request = get({ hostname: "127.0.0.1", port, path, agent: false, signal: AbortSignal.timeout(3000) }, response => {
      const code = response.statusCode ?? 0;
      response.destroy();
      resolve(code >= 200 && code < 300);
    });
    request.on("error", () => resolve(false));
    request.on("upgrade", (_response, socket) => { socket.destroy(); resolve(false); });
  });
}

export function eligible(streak: number, recent: number, elapsedMs: number) {
  return streak < 3 && recent < 3 && (streak === 0 || elapsedMs >= 60000 * 2 ** (streak - 1));
}

async function assess(app: Application, status: ContainerStatus) {
  if (!status.running) {
    if (app.desiredState === "stopped") return "stopped";
    return status.state === "exited" ? "crashed" : "unavailable";
  }
  if (status.state !== "running") return "unknown";
  if (status.startedAt && Date.now() - Date.parse(status.startedAt) < 30000) return "starting";
  if (!app.httpEnabled) return "runtime only";
  if (!status.published || !validPath(app.healthPath)) return "unavailable";
  return await probe(app.hostPort, app.healthPath) ? "healthy" : "unhealthy";
}

export async function check(id: string, client = docker) {
  await locked(id, async db => {
    const app = await registry.require(id, db);
    const control = new DockerControl({ ...app, imageName: app.image }, client);
    let status: ContainerStatus;
    try { status = await control.status(); }
    catch {
      await db.query(`UPDATE applications SET status='unknown', health_status='unknown',
        started_at=NULL, last_checked_at=clock_timestamp(), consecutive_failures=0 WHERE id=$1`, [id]);
      return;
    }
    const health = await assess(app, status);
    const failed = health === "crashed" || health === "unhealthy";
    const healthy = health === "healthy" || health === "runtime only";
    const failures = failed ? app.consecutiveFailures + 1 : 0;
    await db.query(`UPDATE applications SET status=$2, health_status=$3, started_at=$4,
      last_checked_at=clock_timestamp(), consecutive_failures=$5,
      attempt_streak=CASE WHEN $6 THEN 0 ELSE attempt_streak END WHERE id=$1`,
      [id, status.state, health, status.running ? status.startedAt : null, failures, healthy]);
    if (failures < 3 || !app.autoRecovery || app.desiredState !== "running") return;

    const { rows: [window] } = await db.query(`SELECT count(*)::int AS recent,
      extract(epoch FROM clock_timestamp()-max(attempted_at))*1000 AS elapsed
      FROM recovery_events WHERE application_id=$1 AND attempted_at > clock_timestamp()-interval '10 minutes'`, [id]);
    if (!eligible(app.attemptStreak, window.recent, Number(window.elapsed ?? Infinity))) return;

    // Charge the attempt before touching Docker, including if the server dies mid-restart.
    const { rows: [event] } = await db.query(`WITH charged AS (
      UPDATE applications SET attempt_streak=attempt_streak+1, consecutive_failures=0
      WHERE id=$1 AND auto_recovery AND desired_state='running' RETURNING id
    ) INSERT INTO recovery_events(application_id, reason) SELECT id, $2 FROM charged RETURNING id`, [id, health]);
    if (!event) return;
    let outcome = "failed";
    try {
      await control.recover(status);
      outcome = "restarted";
    } catch (error) {
      console.error("Recovery failed for", id, error instanceof Error ? error.message : error);
    }
    await db.query(`WITH recorded AS (
      UPDATE recovery_events SET outcome=$2 WHERE id=$1 RETURNING application_id
    ) UPDATE applications SET restart_count=restart_count+1, health_status='starting',
      status='unknown', started_at=NULL WHERE id IN (SELECT application_id FROM recorded) AND $2='restarted'`,
      [event.id, outcome]);
  }, true);
}

export class Monitor {
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;

  private readonly pending = new Set<string>();
  private readonly checks = new Map<string, Promise<void>>();

  private async sweep() {
    const { rows } = await pool.query<{ id: string }>("SELECT id FROM applications");
    if (!this.timer) return;
    for (const { id } of rows) {
      if (!this.checks.has(id)) this.pending.add(id);
    }
    this.drain();
  }

  // Slow restarts must not delay the next tick for unrelated applications.
  private drain() {
    while (this.timer && this.pending.size && this.checks.size < 5) {
      const id = this.pending.values().next().value!;
      this.pending.delete(id);
      const work = check(id).catch(error => console.error("Health check failed for", id, error))
        .finally(() => {
          this.checks.delete(id);
          this.drain();
        });
      this.checks.set(id, work);
    }
  }

  start() {
    if (this.timer) return;
    const tick = () => {
      if (!this.active) this.active = this.sweep().catch(error => console.error("Monitoring failed", error))
        .finally(() => { this.active = undefined; });
    };
    this.timer = setInterval(tick, 10000);
    tick();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.pending.clear();
    await this.active;
    await Promise.all(this.checks.values());
  }
}
