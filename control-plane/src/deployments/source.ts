import Docker from "dockerode";
import { PoolClient } from "pg";
import { locked, validPath } from "../applications/lifecycle.js";
import { begin, checkoutDirectory, Deployment, fail, transaction } from "./history.js";
import { bind, close } from "./proxy.js";
import { activate, launch, removeOwned, rollback, tag } from "./rollout.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { Application, ApplicationRegistry, NewApplication, RegistryError } from "../applications/registry.js";
import { prepareProject } from "./projects.js";
import { DockerControl } from "../docker/control.js";

const exec = promisify(execFile);

export interface SourceInput {
  name: string;
  repositoryUrl: string;
  branch: string;
  containerPort: number;
  hostPort: number;
}

export function sourceInput(body: Record<string, unknown>): SourceInput {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 100) throw new RegistryError("Application name is required and must be at most 100 characters", 400);
  const rawUrl = typeof body.repositoryUrl === "string" ? body.repositoryUrl.trim() : "";
  // A strict allowlist excludes credentials, SSH, local paths, query strings, redirects, and arbitrary hosts.
  const match = rawUrl.match(/^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})\/?$/);
  if (!match) throw new RegistryError("Use a public repository URL like https://github.com/owner/repository (HTTPS only)", 400);
  const repository = match[2].replace(/\.git$/, "");
  if (!repository || repository === "." || repository === "..") throw new RegistryError("Invalid GitHub repository name", 400);
  if (body.branch !== undefined && typeof body.branch !== "string") throw new RegistryError("Branch must be a string", 400);
  const branch = typeof body.branch === "string" && body.branch.trim() ? body.branch.trim() : "main";
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch) ||
      branch.includes("..") || branch.includes("//") || branch.endsWith(".") ||
      branch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock"))) {
    throw new RegistryError("Invalid branch name", 400);
  }
  for (const value of [body.containerPort, body.hostPort]) {
    if (!(typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value)))) {
      throw new RegistryError("containerPort and hostPort must be integer port numbers", 400);
    }
  }
  const containerPort = Number(body.containerPort), hostPort = Number(body.hostPort);
  if (![containerPort, hostPort].every(port => Number.isInteger(port) && port >= 1 && port <= 65535)) {
    throw new RegistryError("containerPort and hostPort must be integers from 1 to 65535", 400);
  }
  return { name, repositoryUrl: `https://github.com/${match[1]}/${repository}`, branch, containerPort, hostPort };
}

export function sourceContainerName(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  if (!slug) throw new RegistryError("Application name must contain at least one letter or number", 400);
  return `minicloud-source-${slug}`;
}

export async function clonePublicRepository(input: SourceInput, directory: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`https://api.github.com/repos/${input.repositoryUrl.slice("https://github.com/".length)}`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "MiniCloud/0.8" },
      redirect: "error", signal: AbortSignal.timeout(15000)
    });
  } catch {
    throw new RegistryError("Could not verify the public GitHub repository. Check connectivity and the repository URL.", 502);
  }
  if (response.status === 403 || response.status === 429) throw new RegistryError("GitHub public API rate limit reached. Try again later.", 502);
  if (!response.ok) throw new RegistryError("Public GitHub repository not found. Private repositories and redirected URLs are unsupported.", 400);
  const metadata = await response.json() as { private?: boolean; visibility?: string };
  if (metadata.private !== false || metadata.visibility !== "public") throw new RegistryError("Only public GitHub repositories are supported", 400);

  const checkout = join(directory, "repository");
  const hooks = join(directory, "empty-hooks");
  await mkdir(hooks);
  // Git for Windows cannot read Node's null device as a config file.
  const emptyConfig = join(directory, "empty.gitconfig");
  await writeFile(emptyConfig, "", { flag: "wx", mode: 0o600 });
  try {
    // Fixed executable/argument list, no shell, hooks, credential helpers, filters, or user Git configuration.
    await exec("git", ["-c", "credential.helper=", "-c", `core.hooksPath=${hooks}`,
      "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "http.followRedirects=false",
      "clone", "--depth", "1", "--single-branch", "--no-tags", "--no-recurse-submodules",
      `--template=${hooks}`, "--branch", input.branch, "--", `${input.repositoryUrl}.git`, checkout], {
      env: { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: emptyConfig,
        GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_COUNT: "0", GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "" },
      timeout: 120000, maxBuffer: 1024 * 1024
    });
  } catch (error) {
    const stderr = typeof error === "object" && error !== null && "stderr" in error ? String(error.stderr ?? "").trim() : "";
    throw new RegistryError(`Git clone failed: ${(stderr || message(error)).slice(-2000)}`, 422);
  }
  return checkout;
}

export async function commitSha(checkout: string) {
  const { stdout } = await exec("git", ["-C", checkout, "rev-parse", "--verify", "HEAD^{commit}"], {
    env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(checkout, "..", "empty.gitconfig") },
    timeout: 10000
  });
  const sha = stdout.trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha)) throw new RegistryError("Could not identify the Git commit", 422);
  return sha;
}

async function buildImage(docker: Docker, checkout: string, image: string, attempt: string) {
  let dockerfile;
  try { dockerfile = await lstat(join(checkout, "Dockerfile")); } catch { /* handled below */ }
  if (!dockerfile?.isFile()) throw new RegistryError("Repository must contain a regular Dockerfile at its root", 422);
  const ignorePath = join(checkout, ".dockerignore");
  const ignore = await lstat(ignorePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return undefined;
  });
  if (ignore && !ignore.isFile()) throw new RegistryError(".dockerignore must be a regular file", 422);
  // Exclude Git metadata. Dockerode packages the checkout and applies its .dockerignore.
  const entries = (await readdir(checkout)).filter(entry => entry !== ".git");
  let output = "";
  try {
    const stream = await docker.buildImage({ context: checkout, src: entries }, {
      t: image, rm: true, forcerm: true,
      labels: { "minicloud.source": "github", "minicloud.deployment": attempt },
      abortSignal: AbortSignal.timeout(600000)
    });
    await new Promise<void>((resolve, reject) => {
      docker.modem.followProgress(stream, error => error ? reject(error) : resolve(), event => {
        output = (output + (event.stream ?? event.error ?? "")).slice(-12000);
      });
    });
    const info = await docker.getImage(image).inspect();
    if (info.Config.Labels?.["minicloud.deployment"] !== attempt) throw Error("Build image ownership changed");
    return { buildOutput: output, imageId: info.Id };
  } catch (error) {
    throw new RegistryError(`Docker build failed: ${message(error)}\n${output}`, 422);
  }
}

export class SourceDeployer {
  constructor(
    private readonly registry: ApplicationRegistry,
    private readonly docker = new Docker(),
    private readonly clone = clonePublicRepository
  ) {}

  async deploy(body: Record<string, unknown>): Promise<unknown> {
    const input = sourceInput(body);
    const attempt = randomUUID();
    const image = `minicloud-source:${attempt}`;
    const application: NewApplication = { name: input.name, image, containerName: sourceContainerName(input.name),
      containerPort: input.containerPort, hostPort: input.hostPort };
    const healthPath = body.healthPath ?? "/";
    if (!validPath(healthPath)) throw new RegistryError("Invalid health path",400);
    const id = randomUUID();
    // Hold the existing registration lock while a separate session records durable progress.
    return this.registry.withRegistration(application, async () => locked(id, async db => {
      const existing = await this.docker.listContainers({all:true});
      if (existing.some(item => item.Names.includes("/"+application.containerName) ||
          item.Ports.some(port => port.PublicPort === input.hostPort)))
        throw new RegistryError("Docker container or host port already in use",409);
      await bind(id,input.hostPort);
      try {
        const { app, d } = await transaction(db, async () => {
          const app = await this.registry.insert(application,db,{...input,id,healthPath,status:"building"});
          return { app, d:await begin(db,app,attempt) };
        });
        return await this.build(db,app,d);
      } catch (error) {
        // Keep an interrupted reservation for reconciliation if Docker/SQL is unavailable.
        close(id);
        await db.query(`DELETE FROM applications WHERE id=$1 AND active_version IS NULL
          AND NOT EXISTS (SELECT 1 FROM deployments WHERE application_id=$1 AND cleanup_pending)`,[id]);
        throw error;
      }
    }));
  }

  private readonly busy = new Set<string>();

  async replace(id: string, target?: number) {
    if (this.busy.has(id)) throw new RegistryError("Deployment already in progress",409);
    this.busy.add(id);
    try {
      return await locked(id, async db => {
        const app = await this.registry.require(id,db);
        if (!app.proxied || !app.activeVersion || !app.repositoryUrl)
          throw new RegistryError("Migrate this direct-port app to a new proxy registration first",409);
        if (app.desiredState !== "running") throw new RegistryError("Start the application first",409);
        await bind(id,app.hostPort);
        if (target !== undefined) {
          await rollback(db,app,target);
          return { application:await this.registry.require(id,db), message:"Rolled back to v"+target };
        }
        const stabilizing = await db.query("SELECT 1 FROM deployments WHERE application_id=$1 AND stabilize_until IS NOT NULL",[id]);
        if (stabilizing.rowCount) throw new RegistryError("The active version is still stabilizing. Wait for the health checks to finish.",409);
        return this.build(db,app,await begin(db,app));
      });
    } finally { this.busy.delete(id); }
  }

  private async build(db: PoolClient, app: Application, d: Deployment) {
    let directory: string | undefined;
    try {
      const input = sourceInput({...app});
      const path = checkoutDirectory(d.id);
      await mkdir(path,{mode:0o700});
      directory = path;
      const checkout = await this.clone(input,directory);
      const sha = await commitSha(checkout);
      await db.query("UPDATE deployments SET commit_sha=$2,status='building',logs=$3 WHERE id=$1",
        [d.id,sha,"Checked out "+sha]);
      const project = await prepareProject(checkout,input.containerPort);
      const { buildOutput,imageId } = await buildImage(this.docker,checkout,tag(d),d.id);
      d.image_id = imageId;
      await db.query("UPDATE deployments SET status='starting',image_id=$2,logs=logs || $3 WHERE id=$1",
        [d.id,imageId,"\n"+project.projectType+"\n"+buildOutput.replaceAll("\0","")]);
      await rm(directory,{recursive:true,force:true});
      directory = undefined;
      const status = await launch(db,app,d);
      await activate(db,app,d);
      return { application:await this.registry.require(app.id,db),status,buildOutput,...project,
        message:"Activated v"+d.version };
    } catch (error) {
      let detail = message(error);
      if (d.container_id) {
        const control = new DockerControl({ ...app, managedId:d.container_id },this.docker);
        detail += "\n" + await control.logs(30).catch(() => "");
      }
      // Never clean up an active deployment, including an ambiguous COMMIT.
      if (await fail(db,d.id,detail,true)) {
        try {
          await removeOwned(d,true);
          await db.query("UPDATE deployments SET cleanup_pending=false WHERE id=$1",[d.id]);
        } catch (cleanup) { console.error("Deployment cleanup deferred",d.id,cleanup); }
      }
      if (error instanceof RegistryError) throw error;
      throw new RegistryError(detail,/already allocated|address already in use|Conflict.*container name/i.test(detail) ? 409 : 500);
    } finally {
      if (directory) await rm(directory,{recursive:true,force:true}).catch(error=>console.warn("Checkout cleanup failed",error));
    }
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
