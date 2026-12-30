"use strict";

// All projects, deployments, logs and samples are local to this tab.
const Simulation = (() => {
  const interval = 2000;
  const capacity = apps => 1024 * Math.max(1, apps.length);
  const projects = [
    { repo: "web-frontend", mark: "web", port: 80 },
    { repo: "api-gateway", mark: "node", port: 3000 },
    { repo: "analytics-api", mark: "stats", port: 4000 },
    { repo: "storefront", mark: "shop", port: 80 },
    { repo: "orders-api", mark: "node", port: 3000 },
    { repo: "docs-portal", mark: "web", port: 80 }
  ];

  function application(project, name, now) {
    return { ...project, name, state: "Stopped", version: 0, history: [], logs: [],
      restarts: 0, since: now, samples: [] };
  }

  function log(app, text, time = Date.now()) {
    app.logs.push({ time, text });
    if (app.logs.length > 80) app.logs.shift();
  }

  function seed(now) {
    return projects.slice(0, 3).map((project, i) => {
      const since = now - [18, 46, 132][i] * 60000;
      const app = application(project, project.repo, since);
      app.version = [10, 8, 6][i];
      app.state = "Running";
      for (let v = app.version; v > 0; v--) {
        const time = since - (app.version - v) * (i + 3) * 3600000;
        const result = i === 1 && v === 7 ? "Rolled back" : i === 2 && v === 5 ? "Failed" : "Successful";
        const detail = {
          "Rolled back": "Three stabilization checks failed. Verified and restored v6.",
          "Failed": "Readiness timed out. Traffic stayed on v4.",
          "Successful": "Three readiness checks passed. Proxy switched to v" + v + "."
        }[result];
        app.history.push({ version: v, time, result, lines: [
          "Cloned demo/" + app.repo + " · main", "Detected Dockerfile and built image", "Started v" + v, detail
        ] });
      }
      log(app, "v" + app.version + " listening on port " + app.port, since);
      log(app, "HTTP readiness passed • 3/3", since + 3000);
      log(app, "GET /health   200 OK", now - 5000);
      for (let n = 450; n >= 0; n--) sample(app, now - n * interval);
      return app;
    });
  }

  // Sample each container once. Cards, graphs and statistics read the same points.
  function sample(app, time) {
    const t = time / interval;
    const phase = app.port / 800;
    const wave = (period, offset = 0) => Math.sin(t / period + offset);
    const noise = () => Math.random() - 0.5;
    const load = Math.max(0, wave(6) + wave(2.4) * .45) ** 3;
    const cpu = Math.max(1, 8 + 2 * phase + 3 * wave(11, phase) + 2 * wave(2, phase)
      + load * 3.6 + noise() * 10);
    const memory = 214 + 22 * phase + 31 * wave(16, 1) + 21 * wave(5, 1)
      + 13 * wave(2.7, phase) + noise() * 30;
    const values = app.state === "Running" ? {
      cpu, memory: Math.round(memory), network: cpu * .21 + Math.random(),
      disk: Math.abs(wave(9, phase)) * 70 + Math.random() * 30 + load * 25
    } : null;
    const last = app.samples.at(-1);
    if (last && time - last.time < interval) app.samples.pop();
    app.samples.push({ time, values });
    if (app.samples.length > 451) app.samples.shift();
  }

  function advance(apps, time) {
    for (const app of apps) {
      const last = app.samples.at(-1);
      // A sleeping tab can miss intervals. Keep only the most recent 15 minutes.
      let next = last ? last.time + interval : time;
      next = Math.max(time - interval * 450, next);
      for (; next <= time; next += interval) sample(app, next);
      if (app.state === "Running" && time - app.logs.at(-1).time >= 10000)
        log(app, "GET /health   200 OK", time);
    }
  }

  function series(apps, minutes, end) {
    // Ignore time before the first selected app existed. A stopped app still
    // has samples and contributes zero to the workspace totals.
    const available = apps.reduce((n, app) => Math.max(n, app.samples.length), 0);
    const steps = Math.min(minutes * 60000 / interval, Math.max(0, available - 1));
    const points = Array.from({ length: steps + 1 }, (_, i) => ({
      time: end - (steps - i) * interval, cpu: 0, memory: 0, network: 0, disk: 0
    }));
    for (const app of apps) {
      for (const {time, values} of app.samples) {
        const p = points[steps - Math.floor((end - time) / interval)];
        if (!p || !values) continue;
        for (const key of Object.keys(values)) p[key] += values[key];
      }
    }
    const limit = capacity(apps);
    for (const p of points) p.percent = 100 * p.memory / limit;
    return points;
  }

  function stats(data) {
    const sorted = [...data].sort((a, b) => a - b);
    const mean = data.reduce((a, b) => a + b, 0) / data.length;
    const variance = data.reduce((a, b) => a + (b - mean) ** 2, 0) / (data.length - 1);
    const index = (data.length - 1) * .95;
    const low = sorted[Math.floor(index)];
    return { mean, sd: data.length > 1 ? Math.sqrt(variance) : null,
      p95: low + (sorted[Math.ceil(index)] - low) * (index % 1) };
  }

  // Each event runs against a draft. Cancelling discards the whole attempt.
  function operation(app, kind) {
    const old = app.version;
    const version = (app.history[0]?.version || 0) + 1;
    const events = [];
    function add(message, apply, tone = "") {
      events.push({ message, apply, tone });
    }
    function start(target) {
      app.version = target;
      app.state = "Running";
      app.since = Date.now();
    }
    if (kind === "crash") {
      add("Container exited unexpectedly • exit code 1", () => app.state = "Crashed", "red");
      for (let i = 1; i <= 3; i++) add("Monitor detected unexpected exit • " + i + "/3", null, "amber");
      add("Desired state is running. Auto-recovery restarting v" + old, () => {
        app.restarts++;
        app.state = "Starting";
      });
      add("GET /health → 200 OK • automatic recovery complete", () => start(old), "green");
    } else if (kind === "restart" || kind === "start") {
      if (kind === "restart") add("Gracefully stopping v" + old, () => {
        app.restarts++;
        app.state = "Stopped";
      });
      add("Starting saved image v" + old, () => app.state = "Starting");
      add("GET /health → 200 OK • container ready", () => start(old), "green");
    } else {
      add("Cloning demo/" + app.repo + " from GitHub • main");
      add("Detected Dockerfile in repository root");
      add("Building Docker image • " + app.name + ":v" + version);
      add("Image built • starting container on port " + app.port, () => {
        if (!old) app.state = "Starting";
      });
      if (kind === "readiness") {
        for (let i = 1; i <= 3; i++) add("GET /health → 503 • readiness retry " + i, null, "amber");
        add("Readiness timed out • candidate removed, v" + old + " still serving", null, "red");
      } else {
        for (let i = 1; i <= 3; i++) add("GET /health → 200 OK • readiness " + i + "/3", null, "green");
        add("Active version saved • proxy switched to v" + version, () => start(version));
        if (kind === "rollback") {
          for (let i = 1; i <= 3; i++) add("GET /health → 503 • stabilization failure " + i + "/3",
            () => app.state = "Unhealthy", "red");
          add("Verifying previous version v" + old + " → 200 OK", null, "green");
          const originalStart = app.since;
          add("Automatic rollback complete • restored v" + old, () => {
            start(old);
            app.since = originalStart;
          }, "green");
        } else {
          add("Deployment complete • v" + version + " is healthy", null, "green");
        }
      }
    }
    const result = { readiness: "Failed", rollback: "Rolled back", deploy: "Successful" }[kind];
    return { events, old, candidate: result ? version : null, result,
      finish() {
        if (result) app.history.unshift({ version, result, time: Date.now(), lines: events.map(e => e.message) });
      }
    };
  }

  return { projects, application, log, seed, sample, advance, series, stats, operation, capacity };
})();
