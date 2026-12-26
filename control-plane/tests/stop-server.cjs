const assert = require("node:assert/strict");
const { once } = require("node:events");

module.exports = async function stopServer(server) {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const done = once(server, "exit");
  server.kill("SIGTERM");
  const timer = setTimeout(() => server.kill("SIGKILL"), 10000);
  const [code, signal] = await done;
  clearTimeout(timer);
  // Windows terminates the child directly and reports the requested signal.
  if (process.platform === "win32" && code === null) assert.equal(signal, "SIGTERM");
  else assert.equal(code, 0, "Control plane should shut down gracefully");
};
