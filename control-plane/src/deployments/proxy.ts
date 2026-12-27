import { createServer } from "node:http";
import { once } from "node:events";
import { createProxyServer } from "http-proxy-3";
import { RegistryError } from "../applications/registry.js";

function listener() {
  const proxy = createProxyServer({ proxyTimeout: 30000 });
  let active: number | undefined;
  const pending = new Map<number, number>();
  function track(port: number, connection: NodeJS.EventEmitter) {
    pending.set(port, (pending.get(port) ?? 0) + 1);
    connection.once("close", () => {
      const count = pending.get(port)! - 1;
      if (count) pending.set(port, count);
      else pending.delete(port);
    });
    return { target: "http://127.0.0.1:" + port };
  }
  const server = createServer({requestTimeout: 30000}, (req, res) => {
    if (!active) return res.writeHead(503).end("Application unavailable");
    const failed = () => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end("Application did not respond");
    };
    try { proxy.web(req, res, track(active, res), failed); }
    catch { failed(); }
  });
  server.on("upgrade", (req, socket, head) => {
    if (!active || req.headers.upgrade?.toLowerCase() !== "websocket") return socket.destroy();
    socket.on("error", () => socket.destroy());
    try { proxy.ws(req, socket, head, track(active, socket), () => socket.destroy()); }
    catch { socket.destroy(); }
  });
  const sockets = new Set<import("node:net").Socket>();
  server.on("connection", socket => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return {
    server,
    route(port?: number) { active = port; },
    busy(port: number) { return pending.has(port); },
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    }
  };
}

const listeners = new Map<string, ReturnType<typeof listener>>();
export async function bind(id: string, port: number) {
  const existing = listeners.get(id);
  if (existing) return existing;
  const entry = listener();
  try {
    entry.server.listen(port, "127.0.0.1");
    await once(entry.server, "listening");
  } catch {
    entry.close();
    throw new RegistryError(`Host port ${port} is already in use or unavailable`, 409);
  }
  entry.server.on("error", error => console.error("Application proxy", id, error.message));
  listeners.set(id, entry);
  return entry;
}

export function route(id: string, port?: number) {
  listeners.get(id)?.route(port);
}

export function close(id: string) {
  listeners.get(id)?.close();
  listeners.delete(id);
}

export function closeAll() {
  for (const id of listeners.keys()) close(id);
}
