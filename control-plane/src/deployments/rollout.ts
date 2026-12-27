import Docker from "dockerode";
import { PoolClient } from "pg";
import { setTimeout as wait } from "node:timers/promises";
import { Application, RegistryError } from "../applications/registry.js";
import { DockerControl } from "../docker/control.js";
import { probe } from "../applications/probe.js";
import { Deployment, duration, transaction, version } from "./history.js";
import { bind } from "./proxy.js";
import { grace, stabilize, timeout } from "./settings.js";

export const runtime = new Docker({ timeout: 15000 });
export const tag = (d: Deployment) => "minicloud-source:" + d.id;
const labels = (d: Deployment) => ({ "minicloud.application": d.application_id, "minicloud.deployment": d.id });

export function backend(info: Docker.ContainerInspectInfo, app: Application, d: Deployment) {
  if (info.Image !== d.image_id || info.Id !== d.container_id ||
      info.Config.Labels?.["minicloud.application"] !== app.id || info.Config.Labels?.["minicloud.deployment"] !== d.id)
    throw Error("Deployment container identity mismatch");
  const bindings = info.NetworkSettings.Ports?.[app.containerPort + "/tcp"];
  if (info.State.Status !== "running" || bindings?.length !== 1 || bindings[0].HostIp !== "127.0.0.1") return;
  return Number(bindings[0].HostPort) || undefined;
}

// Lookup by both labels also covers a crash between Docker create and saving its ID.
export async function removeOwned(d: Deployment, image: boolean) {
  const label = Object.entries(labels(d)).map(([key,value]) => key + "=" + value);
  const matches = await runtime.listContainers({all:true, filters:{ label }});
  for (const item of matches) {
    if (item.Labels["minicloud.application"] !== d.application_id || item.Labels["minicloud.deployment"] !== d.id)
      throw Error("Unexpected container ownership");
    if (item.ImageID !== d.image_id) throw Error("Unexpected image on deployment container");
    await runtime.getContainer(item.Id).remove({force:true, v:true});
  }
  if (!image) return;
  const ref = runtime.getImage(tag(d));
  try {
    const info = await ref.inspect();
    if ((d.image_id && info.Id !== d.image_id) || info.Config.Labels?.["minicloud.deployment"] !== d.id)
      throw Error("Refusing to remove a changed image tag");
    await ref.remove({noprune:true});
  } catch (error) {
    if ((error as {statusCode?:number}).statusCode !== 404) throw error;
  }
}

export async function ready(check: () => Promise<boolean>, deadline: number, sleep = wait) {
  let consecutive = 0;
  await sleep(grace);
  while (Date.now() < deadline) {
    consecutive = await check() ? consecutive + 1 : 0;
    if (consecutive === 3 && Date.now() < deadline) return;
    await sleep(Math.min(1000, Math.max(0, deadline - Date.now())));
  }
  throw new RegistryError("Timed out waiting for three consecutive successful HTTP readiness checks", 422);
}

export async function launch(db: PoolClient, app: Application, d: Deployment, rollback = false) {
  const deadline = Date.now() + timeout;
  if (!d.image_id) throw Error("Missing deployment image");
  const name = d.version === 1 && !rollback ? app.containerName : "mc-" + d.id;
  const control = new DockerControl({ ...app, managedId:undefined, containerName:name, imageName:d.image_id, labels:labels(d) }, runtime);
  if (rollback) await db.query("UPDATE deployments SET cleanup_pending=true WHERE id=$1",[d.id]);
  const result = await control.deployNew(async container => {
    d.container_id = container.id;
    await db.query("UPDATE deployments SET container_id=$2 WHERE id=$1",[d.id,container.id]);
  });
  await db.query(`UPDATE deployments SET status=CASE WHEN $2 THEN status ELSE 'checking' END,
    logs=right(logs || $3,24000) WHERE id=$1`,[d.id,rollback,"\nChecking " + app.healthPath]);
  const container = runtime.getContainer(d.container_id!);
  await ready(async () => {
    const info = await container.inspect();
    const port = backend(info, app, d);
    if (!port) throw new RegistryError("Candidate exited or lost its loopback binding",422);
    return probe(port,app.healthPath,Math.max(1,Math.min(3000,deadline-Date.now())));
  }, deadline);
  return result.status;
}

export async function activate(db: PoolClient, app: Application, d: Deployment, reason?: string) {
  const entry = await bind(app.id,app.hostPort);
  const info = await runtime.getContainer(d.container_id!).inspect();
  const port = backend(info,app,d);
  if (!port) throw new RegistryError("Target stopped before activation",422);
  await transaction(db, async () => {
    await db.query(`UPDATE deployments SET status=$2,stabilize_until=NULL,cleanup_pending=true,
      failure_reason=coalesce($3,failure_reason), logs=right(logs || $4,24000)
      WHERE application_id=$1 AND status='active'`,[app.id,reason ? "rolled_back" : "retired",reason,
        "\n" + (reason ?? "Replaced") + " → v" + d.version]);
    await db.query(`UPDATE deployments SET status='active',backend_port=$2,activated_at=clock_timestamp(),
      previous_version=$3,failures=0,cleanup_pending=false,
      stabilize_until=CASE WHEN $4 THEN clock_timestamp()+$5 * interval '1 millisecond' END,
      duration_ms=coalesce(duration_ms,${duration}),logs=right(logs || $6,24000) WHERE id=$1`,
      [d.id,port,app.activeVersion,Boolean(app.activeVersion && !reason),stabilize,
        "\n" + new Date().toISOString() + " Activated. " + (reason ?? "Readiness passed.")]);
    await db.query(`UPDATE applications SET active_version=$2,docker_image=$3,container_name=$4,
      desired_state='running',status='running',started_at=$5,last_deployed_at=clock_timestamp(),
      health_status='starting',consecutive_failures=0,attempt_streak=0,last_checked_at=NULL WHERE id=$1`,
      [app.id,d.version,tag(d),info.Name.slice(1),info.State.StartedAt]);
  });
  // Commit first. Reconciliation can replay this pointer change after a process failure.
  entry.route(port);
}

export async function rollback(db: PoolClient, app: Application, number: number, automatic=false) {
  const target = await version(db,app.id,number);
  if (!target || !["retired","rolled_back"].includes(target.status) || !target.image_id)
    throw new RegistryError("Choose a retained, previously successful version",409);
  const reason = automatic ? "Automatic rollback after three consecutive health failures" : "Manual rollback";
  try {
    const info = target.container_id ? await runtime.getContainer(target.container_id).inspect().catch(error => {
      if (error.statusCode !== 404) throw error;
      return undefined;
    }) : undefined;
    const port = info && backend(info,app,target);
    if (port) {
      if (!await probe(port,app.healthPath))
        throw new RegistryError("Previous version is unhealthy",422);
    } else {
      await removeOwned(target,false);
      await launch(db,app,target,true);
    }
    await activate(db,app,target,reason);
  } catch (error) {
    const detail = reason + " to v" + number + " failed. " + String(error);
    await db.query(`UPDATE deployments SET logs=right(logs || $2,24000)
      WHERE application_id=$1 AND (status='active' OR version=$3)`,[app.id,"\n"+detail,number]);
    throw new RegistryError(detail,422);
  }
}
