# MiniCloud V0.8 deployment lab

This folder contains an independent Node app and test tools. It uses no npm dependencies in the app. Only the files inside `app/` belong in an app repository. The dashboard launcher uses the existing MiniCloud test checkout adapter, a new temporary Git directory, a new temporary PostgreSQL container, and the compiled control plane. The regular dashboard and its database stay separate.

| App version | GET / | GET /health | Expected routing |
| --- | --- | --- | --- |
| 1 | MiniCloud Version 1 | 200 | First deployment |
| 2 | MiniCloud Version 2 | 200 | Replaces 1 on the same URL |
| 3 | MiniCloud Broken Version 3 | 503 | Never receives traffic through the proxy |
| 4 | MiniCloud Version 4 | 200 until the test button is pressed, then 503 | Activates, then rolls back to 2 |

All four versions keep serving HTTP 200 at `/`. Use **/health** for readiness. If you use the default path `/`, Version 3 will look healthy. The app listens on container port 3000. The Dockerfile runs as the unprivileged Node user. The version and failure mode are stored in `scenario.json`. The selector writes only that file. The four allowed pairs are 1/healthy, 2/healthy, 3/broken and 4/switchable.

## Run without publishing

Open a terminal in the MiniCloud project root. Have Docker Desktop running, Git installed and Node 22 or newer available. The existing MiniCloud installation needs its dependencies and compiled output. For a fresh checkout only, first run `npm --prefix control-plane ci` and `npm --prefix control-plane run build`. Use `npm.cmd` on Windows if needed. Have the images available locally with `docker pull postgres:17-alpine` and `docker pull node:22-bookworm-slim` if missing.

### Terminal A — start a separate dashboard

```sh
node deployment-lab/dashboard.cjs
```

Leave it running. The launcher checks ports 18088 and 3020 and prints a **new temporary directory**. Each run gets a fresh local repository with no remote. The launcher creates no commits. Use a single session for all four versions.

### Terminal B — prepare the first local snapshot

Open a second terminal. Copy the exact `cd` command from Terminal A. Check that `git rev-parse --show-toplevel` ends in the printed `minicloud-v08-lab-...` directory. **Never run the following Git steps in the MiniCloud repository.** The lab adapter clones the latest commit on main. If you want to avoid making any commits yourself, skip the dashboard workflow and use the smoke test below.

```sh
git add Dockerfile .dockerignore server.cjs scenario.json select.cjs
git -c user.name=Lab -c user.email=lab@example.invalid commit -m v1
```

These commands are for you to run locally. They need no GitHub account and make no network requests. Keep Terminal B in this same directory.

### Test 1 — establish a working version

Open **http://127.0.0.1:18088** and use **Deploy from GitHub**.

| Field | Value |
| --- | --- |
| Application name | MiniCloud Rollout Lab |
| Public GitHub repository URL | `https://github.com/fixture/local-lab` |
| Branch | `main` |
| Container port | `3000` |
| Host port | `3020` |
| HTTP readiness path | `/health` |

The URL above is a placeholder accepted only for this procedure. This isolated process directs all source checkouts to the local Git folder via MiniCloud's existing `tests/fixture-source.cjs`. Do not use this placeholder on the regular dashboard. Leave **Auto-recovery** off. The deployment rollback policy operates independently.

Click **Deploy from GitHub** and then **Open Application**. Confirm [Version 1](http://127.0.0.1:3020/) and [healthy status](http://127.0.0.1:3020/health). Expand **Deployment History**. The SHA should match `git rev-parse HEAD` in Terminal B.

### Terminal C — start the traffic verifier

In a third terminal at the MiniCloud root run the following once Version 1 is serving.

```sh
node deployment-lab/verify.cjs
```

Keep it running through tests 2–4. It requests the stable URL every 500 ms, without following redirects. Every sample records UTC time, HTTP status (null for a connection failure), response time in ms, identifier, version and success flags. The allowed sequence is 1 → 2 → 4 → 2, including repeats within each phase. A 200 response from Version 3 is a failure. Unknown replies or out-of-order versions also count as unexpected. Timeout is 2.5 seconds. Ctrl+C saves the summary in the timestamped JSON Lines file in `deployment-lab/results/`.

For a single test use `node deployment-lab/verify.cjs 2`, `3` or `4` before the respective redeploy. The allowed sequences are 1 → 2, only 2, and 2 → 4 → 2. An optional second argument selects a different port. Check the dashboard history alongside the log. Sampled traffic alone cannot prove that readiness failed or a rollback was automatic.

### Test 2 — blue-green switch

In Terminal B run these commands.

```sh
node select.cjs 2
git -c user.name=Lab -c user.email=lab@example.invalid commit -m v2 -- scenario.json
```

Click **Redeploy** on **MiniCloud Rollout Lab**, once. Watch the history while refreshing the app URL. Expect Version 1 until Version 2 passes three consecutive checks, then Version 2. Wait for **Stabilizing** to disappear before proceeding. This takes about 60 seconds by default. If another redeploy is rejected during stabilization, wait until it clears.

### Test 3 — reject a broken candidate

In Terminal B run these commands.

```sh
node select.cjs 3
git -c user.name=Lab -c user.email=lab@example.invalid commit -m v3 -- scenario.json
```

Click **Redeploy** once. Version 3 returns 503 on its private health endpoint. Expect about 90 seconds of readiness checks after the build, followed by an error. Inspect the failed deployment and logs. The active version must still be 2. The stable URL's health endpoint should remain healthy. The traffic log must contain no responses from Version 3.

### Test 4 — fail after activation and verify automatic rollback

In Terminal B run these commands.

```sh
node select.cjs 4
git -c user.name=Lab -c user.email=lab@example.invalid commit -m v4 -- scenario.json
```

1. Click **Redeploy**. Wait until the app URL and Terminal C both show Version 4. Check for **Active** and **Stabilizing**.
2. Immediately open [the Version 4 test control](http://127.0.0.1:3020/test). Click **Make /health return 503** once, ideally within the first 10 seconds after activation.
3. The button sends a same-origin POST to `/test/fail` with the header `X-Lab-Action: fail-v4`. It changes an in-memory health flag only. There is no rollback request, timer, process exit or version change in the app.
4. Leave the dashboard controls alone. With three consecutive failed stabilization checks about one second apart, MiniCloud should verify Version 2 and switch traffic back to it. The app must return Version 2 again. History should show Version 4 as rolled back with an **Automatic rollback** reason. Confirm that Version 2 is active. If the window has already closed, repeat the Version 4 redeploy and trigger earlier.
5. Stop Terminal C with Ctrl+C. Check the summary, saved file and history. Deployment numbers count attempts. If you retry, match the app text and commit SHA instead of relying on deployment numbers.

### Finish

In the **18088** dashboard delete only **MiniCloud Rollout Lab** if you want to discard the test. Do this before stopping Terminal A so the lab can remove its own app containers. Ctrl+C in Terminal A stops the test dashboard and the existing disposable database helper removes its own temporary database container. The local Git folder and verifier results remain available. Normal MiniCloud app deletion keeps successful image tags. Do not prune Docker globally.

## No-commit smoke test

With 3020 free and the lab dashboard stopped, run from the MiniCloud root.

```sh
node deployment-lab/smoke.cjs
```

The script builds all four images from temporary copies and calls the real MiniCloud readiness, activation, reverse proxy and reconciliation code against a new disposable database. It checks the active version, the failed attempt's missing activation timestamp and the automatic rollback reason. It never invokes manual rollback. This lower-level run skips Git checkout and the dashboard. It uses the current deployment timing settings, creates no Git commits and removes only the Docker resources created for this run. Allow several minutes with default settings.

## Optional regular dashboard workflow

For the normal MiniCloud GitHub pipeline, create a new **public** repository on GitHub with a README and default branch `main`. Use **Add file → Upload files**. Upload `Dockerfile`, `server.cjs`, `scenario.json`, `select.cjs` and `.dockerignore` directly at the repository root. Enable hidden files to select `.dockerignore`. Do not upload the enclosing MiniCloud project, test tools, results or environment files. Review and commit through GitHub only if you choose to publish. Use the actual repository URL in the regular dashboard with a new app name and an unused port. For subsequent versions edit `scenario.json` on GitHub to exactly `{"version":2,"mode":"healthy"}`, then `{"version":3,"mode":"broken"}`, then `{"version":4,"mode":"switchable"}`. Commit each change to main separately and complete its test before editing the next version. The local dashboard workflow needs no public repository.
