# MiniCloud

A self-hosted cloud deployment platform that can deploy and manage Docker applications through a TypeScript control plane.

## v0.9 interactive demo

Open [`docs/index.html`](docs/index.html) from a local checkout in a modern browser. Choose **Start Guided Demo** for a 37-second walkthrough of a GitHub deployment, monitoring, crash recovery and automatic rollback. You can skip or restart the tour at any time. It runs in a separate copy of the sample workspace.

The public demo is a static HTML, CSS and JavaScript site. It works offline with no installation, build step, Node.js, Docker or PostgreSQL. Repositories, containers, terminal output and metrics are simulated in the browser. The demo never clones a repository, executes submitted code or calls the control plane. The GitHub links open the public project when you follow them.

- **New deployment** builds a simulated app from a sample repository. **Applications** lets you stop, deploy, restart and delete apps, view logs or redeploy a new version.
- **Monitoring** shows resource use across apps or for one app. Select a time range, toggle series in the legend and hover, tap or use the arrow keys to inspect samples.
- **Reliability** lets you compare an unsuccessful readiness check before activation with a failure that triggers automatic rollback after activation. **Deployments** records each attempt and its logs.
- **Architecture** explains the real v0.8 control plane. **Engineering results** reports a historical local integration run with **339 of 339 HTTP requests successful, 0 failures and 4.65 ms P95 latency**. Those numbers are independent of the simulated readings.

Changes last only in the current tab. **Reset Demo** or reload to restore the three sample apps.

### Preview locally

1. Download and extract the repository or use an existing checkout.
2. Open the `docs` folder and double-click `index.html`. On Windows you can also run `Start-Process .\docs\index.html` in PowerShell from the repository root.
3. For an optional HTTP preview with Python 3, run `python -m http.server 8000 --bind 127.0.0.1 --directory docs` from the repository root and visit <http://127.0.0.1:8000/>. Stop the server with Ctrl+C.

### Publish through GitHub Pages

1. When ready to release, commit the demo files and push them to `main`. Confirm that `docs/index.html` and its sibling assets are present on GitHub.
2. In the GitHub repository, open **Settings → Pages**. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Choose **main** and **/docs**, then click **Save**. Only the contents of `docs/` belong on the public site. Keep local configuration and server files outside it.
4. Wait for the Pages deployment to finish in **Actions**. Open **Settings → Pages → Visit site**. The default project URL for this repository is `https://manav21313.github.io/mini-cloud/`. Confirm that the tour runs and that refreshing the Monitoring page preserves the route.

See [GitHub's publishing source instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site) for repository permissions and availability. The setup instructions below apply to the self-hosted platform.

## Current features

- Deploy existing Docker images and manage multiple applications.
- Start (Deploy), stop, restart, and delete containers; inspect status and logs; open applications in the browser.
- Version deployments and redeploy stateless GitHub apps behind a localhost reverse proxy. Inspect build history and restore retained versions from the dashboard.
- Persist application registrations and deployment metadata in PostgreSQL.
- Deploy from public GitHub repositories using an existing root Dockerfile.
- Automatically detect supported Vite and basic Node.js projects without a Dockerfile, generating temporary build configuration.
- Use Docker-based application isolation and configurable host/container port mappings.
- Monitor application health, recover crashed containers, and explore live resource use and historical statistics.

## Architecture

```text
Browser dashboard
    -> TypeScript control plane
        -> PostgreSQL for deployment metadata
        -> Docker for building/running containers
Browser on a new GitHub app's stable localhost port
    -> MiniCloud HTTP proxy -> active container's dynamic loopback port
```

The dashboard is plain HTML, CSS, and JavaScript served by a Node HTTP server; there is no separate frontend build. PostgreSQL remembers registrations across restarts. Docker is the source of truth for runtime state: startup inspects registered containers and reconciles stored status. Startup does not automatically start stopped containers. Failed Docker inspections are recorded as `unknown`.

### Tech stack

TypeScript, Node.js, PostgreSQL (`pg` with parameterized SQL), Docker (Dockerode), and Git/GitHub.

### Important files

| Path | Purpose |
| --- | --- |
| `control-plane/public/index.html` | Dashboard and forms |
| `control-plane/src/server.ts` | HTTP server and application API |
| `control-plane/src/applications/registry.ts` | PostgreSQL registration, validation, and status updates |
| `control-plane/src/database/` | Environment loading, connection pool, and migration runner |
| `control-plane/migrations/` | Versioned SQL schema |
| `control-plane/src/docker/control.ts` | Docker container lifecycle and logs |
| `control-plane/src/deployments/source.ts` | Public GitHub cloning, builds, registration, and cleanup |
| `control-plane/src/deployments/rollout.ts` | Readiness, activation, rollback and ownership checks |
| `control-plane/src/deployments/proxy.ts` | HTTP and WebSocket routing |
| `control-plane/src/deployments/reconcile.ts` | Stabilization, restart repair and cleanup |
| `control-plane/src/deployments/projects.ts` | Project detection and temporary Dockerfile generation |
| `control-plane/tests/` | Detection tests and live integration tests |
| `compose.yaml` | PostgreSQL container and persistent volume |
| `sample-app/` | Small Node HTTP app and Dockerfile |

## Local setup

Install Node.js **22 or newer**, npm, Git, Docker Engine, and Docker Compose. On macOS, start Docker Desktop. Confirm the tools work:

```sh
node --version
npm --version
git --version
docker info
docker compose version
```

Clone this repository and run the following commands from its root:

```sh
npm --prefix control-plane ci
```

### Environment variables

If `.env` does not already exist, copy the template:

```sh
cp .env.example .env
```

Edit `.env` and set your own database password before starting PostgreSQL. Keep an existing `.env` rather than overwriting it. The example below contains placeholders only:

```dotenv
PGHOST=127.0.0.1
PGPORT=5432
PGDATABASE=minicloud
PGUSER=minicloud
PGPASSWORD=replace-with-your-own-local-password
CONTROL_PLANE_PORT=8080
```

`PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and `PGPASSWORD` are required by the control plane. `CONTROL_PLANE_PORT` defaults to 8080. Compose reads the root `.env`; the web control plane also loads it regardless of working directory. Explicit environment variables take precedence. Real environment files are ignored; `.env.example` is tracked.

Optional `MINICLOUD_IMAGE`, `MINICLOUD_CONTAINER`, and `MINICLOUD_PORT` configure the initial sample registration and the single-container CLI. Their defaults are `minicloud-sample`, `minicloud-sample`, and `3000`. Changes do not overwrite saved registrations.

### Start PostgreSQL and run migrations

```sh
docker compose up -d --wait postgres
npm --prefix control-plane run migrate
```

PostgreSQL is bound to loopback and stores data in the named `minicloud_postgres_data` Docker volume. The migration runner applies versioned SQL transactionally and records versions in `schema_migrations`. The first migration seeds the sample registration once. Server startup also runs pending migrations.

```sh
docker compose stop postgres
docker compose up -d --wait postgres
```

These commands preserve data. `docker compose down` preserves the volume too; **`docker compose down -v` deletes database data**. Initialization credentials apply when the volume is first created; editing `.env` alone does not change an existing database password.

### Build the sample app and start MiniCloud

```sh
docker build -t minicloud-sample ./sample-app
npm --prefix control-plane start
```

The start command compiles TypeScript and keeps the server running. Open <http://localhost:8080>. For development, use `npm --prefix control-plane run dev` instead. Stop the control plane with Ctrl+C; application containers remain independent of that process. Proxied URLs require a running control plane.

Deploy the seeded sample through the dashboard's **Deploy** button, or:

```sh
curl --fail-with-body -X POST http://localhost:8080/api/apps/minicloud-sample/deploy
```

Open <http://localhost:3000>. To deploy another container, use **Deploy New App** with name `Second Sample`, image `minicloud-sample`, container name `minicloud-sample-2`, container port `3000`, and host port `3001`. Then open <http://localhost:3001>. Application names, container names, and host ports must be unique.

### Docker connection

MiniCloud uses Dockerode's cross-platform connection defaults, including Docker Desktop's local socket on macOS. It also supports `DOCKER_HOST` and Docker TLS environment settings. It does not automatically select Docker CLI contexts. For an alternate local Unix-socket context:

```sh
DOCKER_HOST="$(docker context inspect --format '{{.Endpoints.docker.Host}}')" npm --prefix control-plane start
```

Browser URLs use localhost. Both the control plane and published application ports bind to loopback in this version.

## Deploy from public GitHub

Use **Deploy from GitHub** with an application name, public repository URL, branch (default `main`), container port, and host port.

Two example repositories:

| Application | Repository | Branch | Container port | Host port |
| --- | --- | --- | --- | --- |
| GitHub Hello World (existing Dockerfile) | https://github.com/crccheck/docker-hello-world | master | 8000 | 3005 |
| FocusFlow (automatic Vite build) | https://github.com/Manav21313/FocusFlow | main | 80 | 3006 |

These are public repository examples, not credentials or private endpoints. Repository contents and availability may change. After deployment, use **Open Application** or the selected localhost host port. If an example is already registered, use its existing actions or select a different name and unused port.

Equivalent FocusFlow request:

```sh
curl --fail-with-body -X POST http://localhost:8080/api/deploy/github \
  -H 'Content-Type: application/json' \
  -d '{"name":"FocusFlow","repositoryUrl":"https://github.com/Manav21313/FocusFlow","branch":"main","containerPort":80,"hostPort":3006}'
```

### Deployment flow

```text
Validate public URL, branch, name, and ports
    -> Check registration/container/host-port conflicts
    -> Verify public visibility through the unauthenticated GitHub API
    -> Shallow-clone into a unique system temporary directory
    -> Use the existing Dockerfile OR detect a supported npm project
    -> Build minicloud-source:<unique UUID> through Docker
    -> Start the candidate on a Docker-assigned loopback port
    -> Require three successful HTTP probes and commit activation in PostgreSQL
    -> Send incoming traffic from the selected host port to the active container
    -> Remove the temporary checkout and refresh dashboard cards
```

An existing regular root Dockerfile always takes precedence and is unchanged. Without one:

- **Vite:** requires a Vite dependency or recognized React plugin, a build script invoking `vite build`, and root `index.html`. Node 22 installs dependencies (`npm ci` with an npm lockfile, otherwise `npm install`) and runs the build. nginx serves `dist/`, including SPA route fallback, on the supplied container port.
- **Node.js:** supports `npm start` using `node <existing JavaScript file>` (optionally `--enable-source-maps`), or npm's default root `server.js`. Node 22 installs production dependencies and runs `npm start` as a non-root user. The app must honor `PORT` and listen on a container-accessible interface; MiniCloud also sets `HOST=0.0.0.0`.

Generated Dockerfiles and nginx configuration exist only in the temporary checkout; nothing is committed or pushed to the source repository. Generated builds exclude local dependencies, Git metadata, environment files, npm configuration, logs, and prior build output. Existing Dockerfile builds retain the repository's own ignore rules, while Git metadata is excluded from the context.

Detection reads files as data. Git runs with a fixed argument list and disabled user configuration, credential helpers, and hooks. Repository installation scripts and builds run inside Docker, not directly on the control-plane host. Docker isolation does not make arbitrary untrusted code safe; use repositories you trust.

Unsupported or ambiguous projects fail clearly:

> MiniCloud could not automatically determine how to containerize this repository. Add a Dockerfile manually.

Clone/build/start/save failures return useful errors and attempt to remove the new container and image tag; temporary checkouts are removed afterward. Failed builds do not create normal application registrations. Docker may retain base images and build cache.

Successful source deployments store repository URL, branch, deployment timestamp, build status, and the generated image tag. The detected project type appears in the response/Output panel. Existing container actions continue working. **Deploy** starts the saved image; it does not fetch new source. Use **Redeploy** to fetch the branch again on a proxied app. Delete removes the container and database record, but retains successful images.

## Tests and checks

Safe local checks (no live application/database changes):

```sh
npm --prefix control-plane run build
npm --prefix control-plane run test:projects
git diff --check
```

Detection tests use temporary local fixtures. They require the database environment variables to be configured, but do not connect to PostgreSQL or build Docker images.

Live integration tests require PostgreSQL and Docker; source tests also need GitHub access. Use a development database and available test ports:

```sh
npm --prefix control-plane run test:persistence
npm --prefix control-plane run test:source
npm --prefix control-plane run test:auto
```

- `test:persistence`: uses control-plane port 8082, sample ports 3002–3004, and leaves Pineapple running and Banana stopped. Requires the sample image.
- `test:source`: uses control-plane port 8083 and application ports 3010–3011; checks existing Dockerfile deployment, validation, cleanup, persistence, and lifecycle actions. Removes its disposable registrations/resources.
- `test:auto`: uses control-plane port 8084 and application ports 3006, 3015–3016; tests FocusFlow/Vite, a public Node backend, unsupported projects, build/install errors, cleanup, and restart persistence. Leaves FocusFlow registered at port 3006; reuses it on subsequent runs.

Integration tests submit the dashboard's actual JavaScript form handler using a minimal test DOM; they are not full browser tests. Do not run integration suites concurrently against the same registry.

## V0.6 monitoring and recovery

Server startup applies migration 003. Existing registrations marked running initially have a running target. Other registrations stay stopped until you use Deploy or Restart. Automatic recovery starts off for every app. Use **Save monitoring** on a card to apply its settings, or send a JSON PATCH to `/api/apps/{id}/monitoring` with any of `healthPath`, `httpEnabled` and `autoRecovery`.

Docker supplies runtime state and start time. Every 10 seconds MiniCloud checks each available app, skipping work already in progress. The dashboard polls every five seconds. After 30 seconds of startup grace, the default HTTP probe expects a 2xx response within three seconds at `/`. Choose a safe read-only path such as `/health`. Only the registered published TCP port on 127.0.0.1 is used. Redirects fail. Disable HTTP checks for non-HTTP apps to monitor runtime alone.

Three consecutive failed probes or observed unexpected exits trigger an automatic restart when enabled. The next two attempts wait at least one and two minutes respectively. All attempts count toward a rolling limit of three in ten minutes, including failed Docker requests. Three attempts without a healthy check pause recovery until a healthy check, manual lifecycle action or settings save resets the streak. The rolling limit still applies. A restart event records Docker accepting the operation. Check health separately to confirm recovery.

Use MiniCloud Stop to persist a stopped target. Stopping a container outside MiniCloud can look like a crash. Missing containers require manual deployment. A Docker outage produces unknown health and no automatic start. Configured CLI lifecycle commands use PostgreSQL to record intent, so start the database first.

To try it safely, deploy a disposable app with image `minicloud-sample`, container name `mc-recovery-demo`, container port 3000 and an unused host port. Enable recovery, save, wait for healthy, then run `docker kill mc-recovery-demo`. Watch the failures, event history, restart count and health. Use Stop to verify it stays down, then delete the demo.

Run `npm --prefix control-plane run test:monitor` for local tests. With Docker running and images `postgres:17-alpine` and `node:22-bookworm-slim` available, run `npm --prefix control-plane run test:monitor:live`. This suite creates its own database and app containers on dynamically selected local ports and removes them afterward.

## V0.7 resource monitoring

Keep your existing root `.env`. From the repository root, with Docker running, install the locked dependencies including Chart.js and apply migration 004.

```sh
npm --prefix control-plane ci
docker compose up -d --wait postgres
npm --prefix control-plane run migrate
npm --prefix control-plane start
```

Use `npm.cmd` in Windows PowerShell if execution policy blocks `npm.ps1`. Startup also applies pending migrations. Use the supplied PostgreSQL 17 service or PostgreSQL 14+ for `date_bin`. Run one control plane per database.

Open <http://localhost:8080> and select **Monitoring**. Deploy a registered app from **Applications** if none are running. Allow two five-second samples for rates. Select an app and a range, hover to compare values and click legend items to hide or show a line. Stop one of two running apps and confirm its current readings disappear while its history remains. Restart MiniCloud and check the same range again.

### What the numbers mean

- The control plane reads Docker Engine one-shot stats for registered running containers. Five concurrent readers share a five-second schedule. A slow sweep skips overlapping ticks. The collector never changes health, desired state or recovery counters.
- CPU is the change in container CPU time divided by the change in system CPU time, multiplied by online CPUs and 100. One busy core is 100%. Memory is Docker's raw usage in decimal MB, including cache. Docker may report the VM or host limit for an unrestricted container. Memory percentage requires a positive limit.
- Network counters sum interfaces and block I/O counters sum device reads and writes. Rates are bytes per elapsed second. Uptime starts at Docker's latest start time. A reset, restart, missing counter or long gap breaks the affected rate series. Unsupported disk counters may stay blank. A dash or chart gap indicates missing data.
- Cards show current counts and totals for available samples. Unhealthy includes crashes. Starting, stopped, runtime-only and unknown states are outside the healthy/unhealthy counts. Recovery attempts include all recorded outcomes in the selected range.
- Charts average selected observations in 5, 10, 20 or 480 second intervals, respectively, for 5 minutes, 30 minutes, an hour or a day. Each series has at most 180 points. Dashed lines average three adjacent nonempty buckets. For all apps, the charts pool observations across containers. Select a single app to isolate its trend.
- PostgreSQL computes mean, maximum, sample standard deviation and interpolated 95th percentile on individual non-null observations before chart aggregation. Standard deviation requires two values. No history is collected while the control plane is offline.

### Settings and storage

Optional integer settings in the root `.env` take effect after restart.

| Setting | Default | Meaning |
| --- | ---: | --- |
| `METRICS_RETENTION_DAYS` | 7 | Keep 1–3650 days. Cleanup runs at startup and hourly in batches of 5,000. |
| `METRICS_CPU_WARN_PCT` | 90 | CPU threshold, 1–100000 |
| `METRICS_MEMORY_WARN_PCT` | 85 | Memory threshold, 1–100 |
| `METRICS_WARN_SAMPLES` | 6 | Consecutive high readings required, 2–120 |

Warnings clear on a low or missing reading. Streaks reset on restart. Warnings have no effect on scaling or recovery. At five seconds per sample, allow up to 120,960 rows per continuously running app each week. Deleting a registration removes its history.

`GET /api/metrics?minutes=30&app=minicloud-sample` returns status, current measurements, thresholds, range statistics and chart buckets. Omit `app` for all registrations. `GET /api/metrics/events` sends a refresh signal on connection and after each sweep. EventSource reconnects and reloads the selected window. Chart.js is served locally. Docker and PostgreSQL access stay on the server.

### Tests

```sh
npm --prefix control-plane run test:metrics
npm --prefix control-plane run test:metrics:live
npm --prefix control-plane run test:monitor:live
```

Both live tests require the Docker images listed in the V0.6 section. They use disposable PostgreSQL and application containers. To include browser checks, make `playwright-core` available to Node and set `METRICS_BROWSER` to the path of a Chromium-based browser executable. The metrics suite checks live charts, filters and reconnection when this option is enabled.

## V0.8 deployment versioning and rollback

Keep the current root `.env`. Run these commands from the project root. Windows PowerShell users can use `npm.cmd` for each npm command.

```sh
npm --prefix control-plane ci
docker compose up -d --wait postgres
npm --prefix control-plane run migrate
npm --prefix control-plane start
```

Migration 005 adds `deployments`, a routing flag and the active version number. Pre-existing registrations keep their direct Docker port. There is no synthetic commit history for old containers. A direct **Deploy** records the inspected image and container IDs. On a proxied app **Deploy** starts the selected version, **Redeploy** builds a new version and rollback reactivates an existing one. Stop and restart are lifecycle actions. Failed initial registrations return their errors and leave no application behind. Subsequent attempts retain their numbers and failure logs. A clone failure has no commit or image ID, and a failed build has no runnable image.

### Migration and operation

- For an existing direct GitHub application choose **Set up proxy copy**. Check the prefilled form, choose a different name and unused host port, then deploy. Check the copy with **Open Application** before directing clients to its URL. The old app continues to own its direct port until you explicitly stop it. Keep the original registration until satisfied. New proxy deployments keep the copy's URL.
- Use one control plane per database. Docker and the control plane must share localhost networking. Each new GitHub app gets a listener on 127.0.0.1 using `http-proxy-3`. Each request or WebSocket upgrade selects the current backend. The HTTP upstream idle timeout is 30 seconds. WebSocket clients may need to reconnect when draining ends.
- Use a safe HTTP GET path returning 2xx without redirects. Deployment probes always run, even if regular HTTP monitoring is disabled. Checks run about one second apart with a three-second request limit. A failed readiness probe resets the count. Only the active version participates in routine health recovery and metrics collection. The per-app lock excludes competing lifecycle changes during builds.
- The previous container stays available through stabilization. Three consecutive failures trigger a check of the previous deployment. MiniCloud switches back only after that check succeeds. If verification fails the current route stays selected, the error is logged and normal recovery resumes. A manual rollback can recreate a retired container using its immutable image ID. The UI requires confirmation. Rollbacks record the reason and activation time in history. A rollback does not initiate another automatic rollback cycle.
- The database transaction selects the active version before the in-memory route changes. On startup MiniCloud rechecks Docker identities and bindings, fails interrupted candidates, restores routes and resumes pending cleanup. An occupied proxy port is retried. Failed Docker inspection is not evidence of a crash. The proxy is unavailable during control-plane downtime. Check the server console for reconciliation errors.
- Only use stateless HTTP services that tolerate two instances running together. Use backward-compatible schema changes. **Rollback does not restore application data or undo migrations.** Build logs can contain application output. Keep the unauthenticated dashboard local.

Optional root `.env` settings take effect after restarting MiniCloud.

| Setting | Default | Meaning |
| --- | ---: | --- |
| DEPLOY_GRACE_SECONDS | 2 | Delay before readiness checks, including on a recreated rollback target |
| DEPLOY_TIMEOUT_SECONDS | 90 | Candidate startup and readiness budget. Git clone and Docker build have separate 120 s and 600 s limits |
| DEPLOY_STABILIZATION_SECONDS | 60 | Watch the new version closely before releasing Blue |
| DEPLOY_DRAIN_SECONDS | 30 | Time after the switch allowed for in-flight connections. Stabilization may keep Blue longer |
| DEPLOY_RETAIN | 5 | Successful images per app ordered by latest activation, including the active version. Minimum 2 |

Retired containers are removed after stabilization and draining. Expired deployment records stay visible. Cleanup targets MiniCloud-owned tagged images and containers. Docker may retain layers, other tags, or build cache. Deleting an app removes its history and managed containers and preserves the retained successful images.

| API | Action |
| --- | --- |
| `GET /api/apps/{id}/deployments` | History, newest version first, with bounded logs and duration in milliseconds |
| `POST /api/apps/{id}/redeploy` | Fetch and deploy the configured GitHub branch |
| `POST /api/apps/{id}/rollback` | Send JSON `{"version":1}` to restore a retained version |

### Manual verification with a disposable public repository

1. Use an independent test repository containing a basic npm project with a start script of `node server.js`. Use `{"name":"demo","version":"1.0.0","scripts":{"start":"node server.js"}}` as `package.json`. Save the following code as `server.js` and publish both files on the test branch. Use a fresh application name and an unused port such as 18085.

```js
const version = 1;
const started = Date.now();
require("node:http").createServer((req, res) => {
  if (req.url === "/ready" && (version === 3 || (version === 4 && Date.now() - started > 12000))) {
    res.statusCode = 503;
  }
  res.end("Version " + version);
}).listen(Number(process.env.PORT || 3000), "0.0.0.0");
```

2. Open <http://localhost:8080>. Choose **Deploy from GitHub**, the published branch, container port 3000, host port 18085 and readiness path `/ready`. Check Version 1 at <http://localhost:18085> and compare the SHA in **Deployment History** with GitHub.
3. Publish a change to `version = 2` on the same test branch. Click **Redeploy**. Refresh the original URL during the build and after activation. Wait for **Stabilizing** to clear.
4. Publish Version 3 and redeploy. Wait for the readiness timeout, inspect the failure and logs, and verify that Version 2 is still served.
5. Choose **Roll back to v1** and confirm. Verify Version 1. Publish Version 4, redeploy, then watch it pass readiness before failing during stabilization. Check the automatic return to Version 1 and the recorded reason. Use the default timing settings for this example.
6. Restart MiniCloud and check the same URL, version history and **Monitoring**. Enable auto-recovery on the disposable app, save, and run `docker kill <active-test-container-name>` using only its current name from the card. Wait for three monitoring failures and check the restart count and URL. Stop and delete the disposable app when done.

### Automated checks

```sh
npm --prefix control-plane run test:deployments
docker pull postgres:17-alpine
docker pull node:22-bookworm-slim
docker pull busybox:latest
npm --prefix control-plane run test:deployments:live
npm --prefix control-plane run test:github:isolated
```

The live suite uses temporary Git commits, isolated PostgreSQL, Docker and real loopback traffic. A test-only preload supplies the checkout. It exercises a two-image retention limit and shortened deployment timers, an interrupted candidate and a rejected database activation. Set `METRICS_BROWSER` with `playwright-core` available for browser checks. The separate public GitHub suite uses 8083 and app ports 18310–18311 by default. Run the suites sequentially.

Traffic sampling targets a 50 ms interval during each rollout and checks HTTP success and expected response bodies. The report includes request totals, mean and p95 latency, elapsed wall time and time from each first failed sample to the next success. Zero observed interruption cannot exclude shorter gaps between samples. The deliberate process restart and crash recovery are checked separately.

## Current limitations

- Local, unauthenticated dashboard; no production access-control system.
- Public HTTPS GitHub repositories only; no tokens, private repositories, SSH, GitHub Enterprise, redirects, Git LFS, or submodule checkout.
- Root build context only. Automatic builds support npm, static Vite with default `dist/` output, and basic JavaScript Node backends. Monorepos, SSR, custom output directories, TypeScript backend compilation, and other frameworks need a Dockerfile.
- No application environment-variable management, build secrets, build arguments, Compose application deployment, or automatic redeployment. Applications such as FocusFlow still require their own service configuration for features that depend on Firebase/Spotify.
- Docker Engine's default API builder is used; BuildKit-only features are unsupported by this build path.
- Build requests are synchronous. One new registration runs at a time and redeployments are serialized per application. Competing registration requests return 409. GitHub rate limits apply; public verification, clone, and build have timeouts.
- Docker and PostgreSQL cannot share a transaction. Cleanup compensates for ordinary failures; abrupt process/machine crashes or ambiguous commits can require manual resource cleanup. Successful image tags and Docker build cache are retained.

## Future roadmap — NOT YET IMPLEMENTED

Possible future milestones include application environment-variable configuration, authentication/private repository access, background workers and scheduling, and scaling/load balancing. Redis, autoscaling, and Kubernetes are not implemented. These are ideas, not current capabilities or delivery commitments.
