import Docker from "dockerode";
import { pool } from "../database/connection.js";
import { advance, snapshot, Current } from "./measure.js";
import { retentionDays, thresholds } from "./settings.js";
import { prune, record } from "./storage.js";

export class Collector {
  private docker = new Docker({ timeout: 3500 });
  private current = new Map<string, Current>();
  private timer?: NodeJS.Timeout;
  private active?: Promise<void>;
  private cleanup?: Promise<void>;
  private nextCleanup = 0;

  latest(id: string, managedId?: string) {
    const item = this.current.get(id);
    if (!item || (managedId && item.snapshot.id !== managedId) || Date.now() - item.snapshot.time > 12000) return null;
    return { ...item.data, cpuWarning: item.cpu >= thresholds.samples,
      memoryWarning: item.memory >= thresholds.samples };
  }

  private async collect() {
    const { rows } = await pool.query<{id:string; container_name:string; managed_id:string|null}>(`
      SELECT a.id, a.container_name, d.container_id AS managed_id
      FROM applications a LEFT JOIN deployments d ON a.proxied AND d.application_id=a.id AND d.version=a.active_version
      WHERE NOT a.proxied OR d.container_id IS NOT NULL`);
    const next = new Map<string, Current>();
    const worker = async () => {
      while (this.timer && rows.length) {
        const { id, container_name, managed_id } = rows.pop()!;
        try {
          const info = await this.docker.getContainer(managed_id ?? container_name).inspect();
          if (info.State.Status !== "running" || info.Name !== "/" + container_name) continue;
          const container = this.docker.getContainer(info.Id);
          const stats = await container.stats({ stream: false, "one-shot": true });
          const s = snapshot(stats, info.Id, info.State.StartedAt);
          if (!s) continue;
          // A restart during stats invalidates both uptime and the counter baseline.
          const { State } = await container.inspect();
          if (State.Status !== "running" || State.StartedAt !== s.start) continue;
          const item = advance(s, this.current.get(id), thresholds);
          await record(id, item.data);
          next.set(id, item);
        } catch (error) {
          if ((error as {statusCode?: number}).statusCode !== 404)
            console.warn("Resource sample unavailable for", id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(rows.length, 5) }, worker));
    this.current = next;
  }

  start(notify: () => void) {
    if (this.timer) return;
    const tick = () => {
      if (!this.cleanup && Date.now() >= this.nextCleanup) {
        this.nextCleanup = Date.now() + 3600000;
        this.cleanup = prune(retentionDays).catch(() => console.warn("Metric cleanup failed"))
          .finally(() => { this.cleanup = undefined; });
      }
      if (this.active) {
        // A slow Docker sweep must still allow the dashboard to expire stale readings.
        notify();
        return;
      }
      this.active = this.collect().catch(() => {
        this.current.clear();
        console.warn("Resource collection unavailable");
      }).finally(() => {
        this.active = undefined;
        if (this.timer) notify();
      });
    };
    this.timer = setInterval(tick, 5000);
    tick();
  }

  async stop() {
    clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([this.active, this.cleanup]);
    this.current.clear();
  }
}
