import { get } from "node:http";

export function validPath(path: unknown): path is string {
  return typeof path === "string" && path.length <= 512 && /^\/[A-Za-z0-9._~/-]*$/.test(path)
    && !path.includes("//") && !path.split("/").some(part => part === "." || part === "..");
}

export function probe(port: number, path: string, timeout = 3000): Promise<boolean> {
  if (!validPath(path) || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.resolve(false);
  return new Promise(resolve => {
    // No redirects, connection reuse, proxy lookup or response body buffering.
    const request = get({ hostname: "127.0.0.1", port, path, agent: false, signal: AbortSignal.timeout(timeout) }, response => {
      const code = response.statusCode ?? 0;
      response.destroy();
      resolve(code >= 200 && code < 300);
    });
    request.on("error", () => resolve(false));
    request.on("upgrade", (_response, socket) => { socket.destroy(); resolve(false); });
  });
}
