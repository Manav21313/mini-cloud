const { createServer } = require('node:http');
const { version, mode } = require('./scenario.json');
const modes = ['healthy', 'healthy', 'broken', 'switchable'];
if (!Number.isInteger(version) || version < 1 || version > 4 || modes[version - 1] !== mode) {
  throw Error('Choose one of the four documented version and mode combinations.');
}

const title = 'MiniCloud ' + (version === 3 ? 'Broken ' : '') + 'Version ' + version;
let healthy = mode !== 'broken';

const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-MiniCloud-Test-Version', String(version));
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  if (req.method === 'GET' && req.url === '/') return res.end(title);
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(healthy ? 200 : 503, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ version, mode, healthy }));
  }
  if (mode === 'switchable' && req.method === 'GET' && req.url === '/test') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' });
    return res.end(`<!doctype html><html lang="en"><meta charset="utf-8">
      <title>MiniCloud Version 4</title>
      <main style="font:18px system-ui;max-width:36rem;margin:10vh auto;padding:1rem">
        <h1>MiniCloud Version 4</h1>
        <p>Check that the dashboard shows Version 4 as active and stabilizing.</p>
        <button style="font:inherit;padding:.6em" id="fail">Make /health return 503</button>
        <p id="result" role="status"></p><a href="/">Check the current version</a>
      </main><script>
        document.querySelector('#fail').onclick = async function () {
          this.disabled = true;
          const result = document.querySelector('#result');
          try {
            const response = await fetch('/test/fail', {method:'POST', headers:{'X-Lab-Action':'fail-v4'}});
            result.textContent = await response.text();
          } catch { result.textContent = 'Request failed. Recheck the active version.'; }
        };
      </script></html>`);
  }
  if (mode === 'switchable' && req.method === 'POST' && req.url === '/test/fail'
      && req.headers['x-lab-action'] === 'fail-v4') {
    healthy = false;
    console.log('Version 4 health changed to HTTP 503 by the test operator.');
    return res.end('Health now returns 503. Watch the dashboard for the rollback decision.');
  }
  res.writeHead(404).end('No test control on this route. Check the current version at /.');
});

server.listen(3000, '0.0.0.0', () => console.log(title, mode));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
