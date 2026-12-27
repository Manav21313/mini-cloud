import { Monitor } from "./monitor.js";
import { Collector } from "./metrics/collector.js";
import { dashboard, ranges } from "./metrics/analytics.js";
import { configure, manual } from "./applications/lifecycle.js";
import { sampleApplication } from "./database/config.js";
import { migrate, pool } from "./database/connection.js";
import { createReadStream } from "node:fs";
import { IncomingMessage, createServer, ServerResponse } from "node:http";
import { resolve } from "node:path";
import { Application, ApplicationRegistry, NewApplication, RegistryError } from "./applications/registry.js";
import { SourceDeployer } from "./deployments/source.js";
import { DockerControl } from "./docker/control.js";

import { Reconciler } from "./deployments/reconcile.js";
import { closeAll } from "./deployments/proxy.js";
import { history } from "./deployments/history.js";

const reconciler = new Reconciler();
const monitor = new Monitor();
const collector = new Collector();
const subscribers = new Set<ServerResponse>();
function notify() {
  for (const stream of subscribers) {
    if (!stream.write("data: refresh\n\n")) stream.destroy();
  }
}
const registry = new ApplicationRegistry();
const sourceDeployer = new SourceDeployer(registry);
const port = Number(process.env.CONTROL_PLANE_PORT ?? "8080");
const dashboardPath = resolve(__dirname, "..", "public", "index.html");

function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

function controlFor(application: Application): DockerControl {
  return new DockerControl({
    managedId: application.managedId,
    containerName: application.containerName,
    imageName: application.image,
    containerPort: application.containerPort,
    hostPort: application.hostPort
  });
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 1_000_000) throw new RegistryError("Request body is too large", 413);
    chunks.push(buffer);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected a JSON object");
    return body as Record<string, unknown>;
  } catch {
    throw new RegistryError("Request body must be valid JSON", 400);
  }
}

function newApplication(body: Record<string, unknown>): NewApplication {
  return {
    name: typeof body.name === "string" ? body.name.trim() : "",
    image: typeof body.image === "string" ? body.image.trim() : "",
    containerName: typeof body.containerName === "string" ? body.containerName.trim() : "",
    containerPort: Number(body.containerPort),
    hostPort: Number(body.hostPort)
  };
}

async function runAction(application: Application, action: string): Promise<unknown> {
  const control = controlFor(application);
  try {
    if (action === "logs") return { application, logs: await control.logs() };
    if (action === "status") {
      const status = await control.status();
      Object.assign(application, await registry.setStatus(application.id, status.state));
      return { application, status };
    }
    if (action === "deploy" || action === "stop" || action === "restart") {
      return await manual(application, control, action);
    }
  } catch (error) {
    await registry.setStatus(application.id, "error");
    throw error;
  }
  throw new RegistryError("Route not found", 404);
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);

    if (request.method === "GET" && url.pathname === "/") {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      createReadStream(dashboardPath).on("error", (error) => json(response, 500, { error: error.message })).pipe(response);
      return;
    }

    if (request.method === "GET" && ["/metrics.js", "/chart.js"].includes(url.pathname)) {
      const file = url.pathname === "/metrics.js" ? "public/metrics.js" : "node_modules/chart.js/dist/chart.umd.min.js";
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      createReadStream(resolve(__dirname, "..", file)).on("error", () => response.destroy()).pipe(response);
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/metrics/events") {
      if (closing) return response.end();
      response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
      response.write("retry: 3000\ndata: refresh\n\n");
      subscribers.add(response);
      response.on("close", () => subscribers.delete(response));
      return;
    }
    if (request.method === "GET" && url.pathname === "/api/metrics") {
      const minutes = Number(url.searchParams.get("minutes") ?? 5);
      if (!ranges.has(minutes)) return json(response, 400, { error: "Unsupported range" });
      response.setHeader("cache-control", "no-store");
      try {
        return json(response, 200, await dashboard(collector, url.searchParams.get("app") || null, minutes));
      } catch {
        return json(response, 503, { error: "Metrics unavailable" });
      }
    }

    if (request.method === "POST" && url.pathname === "/api/deploy/github") {
      return json(response, 201, await sourceDeployer.deploy(await readJson(request)));
    }

    if (request.method === "GET" && url.pathname === "/api/apps") return json(response, 200, await registry.list());
    if (request.method === "POST" && url.pathname === "/api/apps") {
      const application = await registry.create(newApplication(await readJson(request)));
      return json(response, 201, application);
    }

    const appRoute = url.pathname.match(/^\/api\/apps\/([^/]+)(?:\/([^/]+))?$/);
    if (appRoute) {
      const application = await registry.require(decodeURIComponent(appRoute[1]));
      const action = appRoute[2];
      if (request.method === "GET" && !action) return json(response, 200, application);
      if (request.method === "GET" && action === "deployments")
        return json(response,200,await history(application.id));
      if (request.method === "POST" && action === "redeploy")
        return json(response,200,await sourceDeployer.replace(application.id));
      if (request.method === "POST" && action === "rollback") {
        const { version } = await readJson(request);
        if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1)
          throw new RegistryError("Specify a positive integer version",400);
        return json(response,200,await sourceDeployer.replace(application.id,version));
      }
      if (request.method === "DELETE" && !action) {
        return json(response, 200, await manual(application, controlFor(application), "remove"));
      }
      if (request.method === "PATCH" && action === "monitoring") {
        return json(response, 200, await configure(application.id, await readJson(request)));
      }
      if ((request.method === "POST" && ["deploy", "stop", "restart"].includes(action)) ||
          (request.method === "GET" && ["status", "logs"].includes(action))) {
        return json(response, 200, await runAction(application, action));
      }
    }

    // V0.1 compatibility routes continue to operate on the seeded sample application.
    const legacyAction = url.pathname.slice(1);
    if ((request.method === "POST" && ["deploy", "stop", "restart"].includes(legacyAction)) ||
        (request.method === "GET" && ["status", "logs"].includes(legacyAction))) {
      const application = await registry.require(sampleApplication.id);
      const result = await runAction(application, legacyAction) as Record<string, unknown>;
      if (legacyAction === "logs") return json(response, 200, { logs: result.logs });
      if (legacyAction === "status") return json(response, 200, result.status);
      const { application: _application, ...legacyResult } = result;
      return json(response, 200, legacyResult);
    }

    json(response, 404, { error: "Route not found" });
  } catch (error) {
    const status = error instanceof RegistryError ? error.statusCode : 500;
    json(response, status, { error: error instanceof Error ? error.message : String(error) });
  }
});

async function start(): Promise<void> {
  await migrate();
  await reconciler.start();
  const applications = await registry.list();
  for (const application of applications) {
    try {
      const status = await controlFor(application).status();
      await registry.setStatus(application.id, status.state);
    } catch (error) {
      // A failed Docker inspection is not evidence that the container is stopped.
      await registry.setStatus(application.id, "unknown");
      console.error(`Could not inspect ${application.containerName}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  server.listen(port, "127.0.0.1", () => {
    monitor.start();
    collector.start(notify);
    console.log(`MiniCloud dashboard: http://localhost:${port}`);
  });
}

let closing = false;
function shutdown(): void {
  if (closing) return;
  closing = true;
  for (const stream of subscribers) stream.end();
  const stopped = Promise.all([monitor.stop(), collector.stop(), reconciler.stop()]);
  server.close(() => {
    stopped.then(() => { closeAll(); return pool.end(); }).catch((error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
server.on("error", (error) => {
  console.error(`Control-plane error: ${error.message}`);
  process.exitCode = 1;
  shutdown();
});
start().catch(async (error: unknown) => {
  console.error(`Control-plane startup failed: ${error instanceof Error ? error.message : String(error)}`);
  await reconciler.stop();
  closeAll();
  await pool.end();
  process.exitCode = 1;
});
