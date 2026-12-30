"use strict";

const $ = selector => document.querySelector(selector);
const main = $("main");
const modal = $("dialog");
const pages = {
  overview: "Overview", applications: "Applications", deployments: "Deployments",
  monitoring: "Monitoring", reliability: "Reliability", architecture: "Architecture",
  results: "Engineering results"
};
const scenarios = {
  crash: ["Container crash", "Simulate crash", "Kill the active container. Watch the monitor detect three failures and restart the same version."],
  deploy: ["Blue-green deployment", "Deploy version", "Start a second container and switch traffic only after three successful HTTP checks."],
  readiness: ["Failed readiness checks", "Fail readiness", "Return HTTP 503 before activation. The candidate times out while the current version keeps serving."],
  rollback: ["Automatic rollback", "Trigger rollback", "Fail three checks after activation. Verify the previous version and route traffic back to it."]
};
const colors = { Successful: "green", Failed: "red", "Rolled back": "amber" };
const compact = matchMedia("(max-width: 900px)");
let tick = Date.now();
let apps = Simulation.seed(tick);
let page, focusApp = "", range = 5;
let noticeTimer, playback, watching;

const findApp = name => apps.find(a => a.name === name);
const active = a => a.state === "Running";
const historyOf = list => list.flatMap(a => a.history.map(h => ({ ...h, app: a }))).sort((a,b) => b.time - a.time);
const avatar = a => `<span class="avatar ${a.mark}">${icon(a.mark, 20)}</span>`;
const go = (target, label) => `<a class="link" href="#${target}">${label} ${icon("right", 16)}</a>`;
const button = (action, label, symbol, type = "", data = "") =>
  `<button data-action="${action}" class="${type}" ${data}>${symbol ? icon(symbol, 16) : ""}${label}</button>`;
const deployButton = () => button("new", "New deployment", "plus", "primary");
const badge = (state, color) => `<span class="badge ${color}"><i></i>${state}</span>`;
const status = a => badge(a.state, active(a) ? "green" : a.state === "Stopped" ? "" : "red");
const noApps = () => `<div class="empty">No applications yet. Deploy a sample repository to get started.${deployButton()}</div>`;
const relative = ms => {
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return minutes + "m ago";
  if (minutes < 1440) return Math.floor(minutes / 60) + "h ago";
  return Math.floor(minutes / 1440) + "d ago";
};
const age = time => `<time data-time="${time}" title="${new Date(time).toLocaleString()}">${relative(time)}</time>`;
const title = (actions = "", intro = "") => `<div class="heading"><div><h1>${pages[page]}</h1>${intro ? `<p>${intro}</p>` : ""}</div>
  <div class="actions">${actions}</div></div>`;

function notify(text) {
  clearTimeout(noticeTimer);
  $("#notice").textContent = text;
  $("#notice").hidden = false;
  noticeTimer = setTimeout(() => $("#notice").hidden = true, 3000);
}

function navigation() {
  $("nav").innerHTML = Object.entries(pages).map(([id,label], i) =>
    (i === 0 ? "<h3>Workspace</h3>" : i === 5 ? "<h3>Project</h3>" : "") +
    `<a href="#${id}" ${page === id ? 'aria-current="page"' : ""}>${icon(id)}${label}</a>`).join("");
  $("#crumb").innerHTML = icon("next", 14) + pages[page];
  document.title = pages[page] + " • MiniCloud Demo";
}

function toggleSidebar(open) {
  const visible = open ?? !($("#toggle").getAttribute("aria-expanded") === "true");
  document.body.classList.toggle("collapsed", !compact.matches && !visible);
  document.body.classList.toggle("expanded", compact.matches && visible);
  $("#toggle").setAttribute("aria-expanded", visible);
  $("#sidebar").inert = !visible;
  $("#workspace").inert = compact.matches && visible;
  if (visible && compact.matches) $('nav [aria-current]').focus();
}

function rangeSelect() {
  return `<select id="range" aria-label="Chart time range">${[1, 5, 15].map(n =>
    `<option value="${n}" ${range === n ? "selected" : ""}>Last ${n} min</option>`).join("")}</select>`;
}

function appSelect(list, all = true) {
  return `<select id="scope" aria-label="Application">${all ? '<option value="">All applications</option>' : ""}
    ${list.map(a => `<option ${a.name === focusApp ? "selected" : ""}>${a.name}</option>`).join("")}</select>`;
}

function cards(points) {
  const count = apps.filter(active).length;
  const latest = points.at(-1);
  const outOf = `<small> / ${apps.length}</small>`;
  const data = [
    ["applications", "blue", "Running apps", count + outOf],
    ["check", "green", "Healthy containers", count + outOf],
    ["cpu", "blue", "CPU utilization", latest.cpu.toFixed(1) + "<em>%</em>", "cpu"],
    ["memory", "purple", "Memory usage", latest.memory + "<em> MB</em>", "memory"]
  ];
  return data.map(([symbol, color, label, number, key]) =>
    `<section class="panel stat"><div><span class="${color}">${icon(symbol, 18)}</span>${label}</div>
    <strong>${number}</strong>${key ? Charts.spark(points, key) : ""}</section>`).join("");
}

function deployments() {
  const entries = historyOf(apps);
  const total = entries.length;
  let offset = 0;
  const outcomes = Object.entries(colors).map(([label, color]) => {
    const count = entries.filter(h => h.result === label).length;
    const size = total ? 100 * count / total : 0;
    const gap = size === 100 ? 0 : Math.min(1.2, size / 3);
    const circle = size ? `<circle cx="60" cy="60" r="52" pathLength="100" stroke="currentColor"
      class="${color}" stroke-dasharray="${size - gap} 100" stroke-dashoffset="-${offset}"/>` : "";
    offset += size;
    return { circle, item: `<div><i class="${color}"></i>${label}<b>${count}</b></div>` };
  });
  return `<section class="panel breakdown">
    <div class="row"><h2>Deployments</h2>${total ? '<span class="muted">All time</span>' : ""}</div>
    <div class="distribution">
      <div class="ring"><svg viewBox="0 0 120 120" aria-hidden="true" fill="none" stroke-width="11">
      <circle cx="60" cy="60" r="52" stroke="#252932"/>${outcomes.map(o => o.circle).join("")}</svg>
      <strong>${total}</strong><span>Total</span></div>
      <div class="counts">${outcomes.map(o => o.item).join("")}</div>
    </div>
    ${go("deployments", "View deployment history")}
  </section>`;
}

function appTable() {
  return `<section class="panel table-panel">
    <div class="row"><h2>Applications <span class="count">${apps.length}</span></h2>${go("applications", "View all")}</div>
    ${!apps.length ? noApps() : `<div class="table apps">
    <div class="line labels"><span>Application</span><span>Status</span><span>Health</span><span>CPU</span><span>Memory</span><span>Last deployed</span></div>
    ${apps.slice(0, 5).map(a => `<button class="line bare" data-action="details" data-app="${a.name}" aria-label="Manage ${a.name}">
      <span class="identity">${avatar(a)}<b>${a.name}</b></span>
      ${status(a)}<span class="health">${active(a) ? icon("check", 15) + "Healthy" : "—"}</span>
      <span data-current="${a.name}" data-key="cpu"></span><span data-current="${a.name}" data-key="memory"></span>
      ${age(a.history.find(h => h.version === a.version).time)}${icon("next", 16)}</button>`).join("")}</div>`}
    </section>`;
}

function overview() {
  return title(button("guide", "Start Guided Demo", "play") + deployButton()) +
    `<div class="cards"></div><div class="overview-grid">
    ${Charts.frame("overview", 'Resource usage <span class="live"><i></i>Live</span>', rangeSelect())}
    ${deployments()}</div>` + appTable();
}

function controls(a) {
  return `<div class="actions" data-app="${a.name}">
    ${active(a) ? button("deploy", "Redeploy", "deploy") + button("stop", "Stop", "stop") +
      button("restart", "Restart", "restart") : button("start", "Deploy", "play", "primary")}
    ${button("logs", "Logs", "logs")}${button("delete", "Delete", "delete", "danger")}
  </div>`;
}

function appInfo(a) {
  return `<div class="row"><h2>${avatar(a)}${a.name}</h2>${status(a)}</div>
    <p class="meta">${icon("github", 16)} demo/${a.repo} ${icon("branch", 14)} main</p>
    <div class="facts">
      <div>Version<b>v${a.version}</b></div><div>Health<b>${active(a) ? "Healthy" : "—"}</b></div>
      <div>CPU<b data-current="${a.name}" data-key="cpu"></b></div>
      <div>Memory<b data-current="${a.name}" data-key="memory"></b></div>
      <div>Restarts<b>${a.restarts}</b></div>
    </div>${controls(a)}`;
}

function applications() {
  return title(deployButton()) + (apps.length ? `<div class="app-list">${apps.map(a =>
    `<section class="panel app">${appInfo(a)}</section>`).join("")}</div>` : noApps());
}

function historyTable() {
  const entries = historyOf(focusApp ? [findApp(focusApp)] : apps);
  return `<div class="panel table-panel">
    <div class="row"><h2>Deployment history</h2>${appSelect(apps)}</div>
    <div class="table history">
      <div class="line labels"><span>Application</span><span>Version</span><span>Outcome</span><span>Deployed</span></div>
      ${entries.map(h => `<button class="line bare" data-action="history" data-app="${h.app.name}" data-version="${h.version}">
        <span class="identity">${avatar(h.app)}<b>${h.app.name}</b></span>
        <span>v${h.version}${h.app.version === h.version ? (active(h.app) ? " · Active" : " · Stopped") : ""}</span>
        ${badge(h.result, colors[h.result])}${age(h.time)}${icon("next", 16)}</button>`).join("")}
    </div></div>`;
}

function monitoring() {
  const limit = Simulation.capacity(apps);
  return title(appSelect(apps) + rangeSelect()) +
    (apps.length ? `<div class="monitor-grid">
      ${Charts.frame("cpu", "CPU utilization")}${Charts.frame("memory", "Memory consumption")}
      ${Charts.frame("network", "Network throughput")}${Charts.frame("disk", "Disk activity")}
    </div><p>Simulated totals sampled every two seconds. Stopped apps contribute zero. Statistics use the selected window and sample standard deviation. Overview memory is a share of ${limit.toLocaleString("en-US")} MB.</p>` : noApps());
}

function reliability() {
  const list = apps.filter(active);
  return title(list.length ? appSelect(list, false) : "", "Run an accelerated failure or rollout on a running application.") +
    (list.length ? `<div class="monitor-grid" id="scenarios">${Object.entries(scenarios).map(([key, [name, action, copy]]) =>
      `<section class="panel scenario"><h2>${icon(key, 21)}${name}</h2><p>${copy}</p>
        ${button(key, action, key === "deploy" ? "deploy" : "play")}</section>`).join("")}</div>
      <p>Auto-recovery is enabled for all demo apps. ${go("deployments", "View deployment history")}</p>` :
      `<div class="empty">Start an application to run a scenario. ${go("applications", "Manage applications")}</div>`);
}

function architecture() {
  const node = (symbol, name, desc) => `<div class="component">${icon(symbol, 22)}<strong>${name}</strong><span>${desc}</span></div>`;
  return title("", "How the real, self-hosted MiniCloud v0.8 platform works.") +
    `<section class="panel diagram">
      <h2>System architecture</h2>
      <div class="flow">
        ${node("overview", "Dashboard", "Browser UI")}<span>→</span>
        ${node("cpu", "TypeScript control plane", "Node.js HTTP API")}<span>↔</span>
        <div class="stack">${node("database", "PostgreSQL", "State, versions & metrics")}
          ${node("applications", "Docker Engine", "Builds & container lifecycle")}</div>
      </div>
      <div class="flow">
        ${node("branch", "Client traffic", "HTTP & WebSocket")}<span>→</span>
        ${node("deploy", "Reverse proxy", "Stable localhost port")}<span>→</span>
        ${node("applications", "Application containers", "Active version on loopback")}
      </div>
      <p>The control plane runs the reverse proxy for new GitHub apps. Docker assigns each candidate a private loopback port. Direct image deployments keep their own port mappings.</p>
    </section>
    <section class="panel story">
      <h2>From GitHub to live traffic</h2>
      <ol>
        <li><strong>Validate and clone</strong><p>MiniCloud checks names, ports, branch and public repository visibility, then shallow-clones the branch into a temporary directory and records the commit.</p></li>
        <li><strong>Build and start</strong><p>Docker builds the root Dockerfile. For supported Vite or Node.js projects without one, the control plane generates temporary build files. The current container stays available while its replacement starts.</p></li>
        <li><strong>Gate the switch</strong><p>Three consecutive HTTP 2xx responses are required. If readiness times out, the candidate is removed. On success, PostgreSQL commits the active version before the proxy routes new requests to it.</p></li>
        <li><strong>Stabilize or roll back</strong><p>During stabilization, three consecutive failures trigger verification of the previous version. If healthy, it receives traffic again. Otherwise the route stays unchanged. Rollback does not undo data migrations.</p></li>
      </ol>
      <p>Docker supplies runtime state and resource counters. MiniCloud stores samples in PostgreSQL every five seconds. A separate health monitor can restart a crashed container when auto-recovery is enabled.</p>
      ${go("reliability", "Simulate a failure")}
    </section>`;
}

function results() {
  return title("", "Historical measurements from a verified local MiniCloud v0.8 integration test.") +
    `<section class="panel story"><h2>${icon("check", 20)} Local HTTP rollout test</h2>
      <div class="figures">
        <div><strong>339 / 339</strong>Successful HTTP requests</div>
        <div><strong>0</strong>Failed requests</div>
        <div><strong>4.65 ms</strong>P95 latency</div>
      </div>
      <p>These fixed results describe one local test run. They are independent of the simulated charts and actions in this demo.</p>
    </section>
    <section class="panel story"><h2>How to interpret the result</h2>
      <p>The integration harness sends HTTP requests through the stable local proxy during a rollout. It checks both the HTTP status and the response body against the expected versions.</p>
      <p>All 339 sampled requests succeeded. The 95th percentile of measured request latency was 4.65 ms. Sampling can miss gaps between requests, and local loopback latency does not predict public internet performance.</p>
      <a class="link" rel="noopener noreferrer" target="_blank" href="https://github.com/Manav21313/mini-cloud/blob/main/control-plane/tests/rollout-live.cjs">Inspect the integration test ${icon("up", 16)}</a>
    </section>`;
}

function refresh() {
  const scope = page === "monitoring" && focusApp ? [findApp(focusApp)] : apps;
  if (main.querySelector(".graph")) {
    const points = Simulation.series(scope, range, tick);
    if ($(".cards")) $(".cards").innerHTML = cards(points);
    main.querySelectorAll(".graph").forEach(el => Charts.draw(el, points));
  }
  document.querySelectorAll("[data-current]").forEach(el => {
    const {current, key} = el.dataset;
    const data = findApp(current)?.samples.at(-1)?.values;
    el.textContent = data ? Charts.value(data[key], key) : "—";
  });
  main.querySelectorAll("time").forEach(el => el.textContent = relative(+el.dataset.time));
  if (watching) showLogs();
}

function render() {
  if (!findApp(focusApp)) focusApp = "";
  const views = { overview, applications, monitoring, reliability, architecture, results,
    deployments: () => title(deployButton()) + (apps.length ? historyTable() : noApps()) };
  main.innerHTML = views[page]();
  refresh();
}

function navigate() {
  dismiss();
  const id = location.hash.slice(1);
  page = Object.hasOwn(pages, id) ? id : "overview";
  focusApp = "";
  navigation();
  if (compact.matches) toggleSidebar(false);
  render();
  window.scrollTo(0, 0);
  main.focus({ preventScroll: true });
}

function dismiss() {
  clearInterval(playback);
  watching = null;
  modal.close();
  modal.replaceChildren();
}

function dialog(heading, body, footer = "") {
  watching = null;
  modal.innerHTML = `<div class="row"><h2 id="dialog-title">${heading}</h2>
    ${button("close", "", "close", "bare", 'aria-label="Close"')}</div>
    <div class="body">${body}</div>${footer ? '<footer>' + footer + '</footer>' : ""}`;
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}

function newDeployment() {
  dialog(icon("github", 21) + "Deploy from GitHub", `
    <p>Choose a simulated repository. All build steps run as an animation in your browser.</p>
    <form id="deploy-form">
      <label>Sample repository<select id="repo">${[3,4,5,0,1,2].map(i =>
        `<option value="${i}">demo/${Simulation.projects[i].repo} · main</option>`).join("")}</select></label>
      <label>Application name<input id="name" required maxlength="28" pattern="[a-z0-9][a-z0-9\\-]{0,27}" autocomplete="off"
        title="Use lowercase letters, numbers and hyphens. Start with a letter or number."></label>
      <p class="muted">Use 1–28 lowercase letters, digits or hyphens.</p>
      <footer>${button("close", "Cancel", null, "", 'type="button"')}<button class="primary" type="submit">${icon("deployments", 17)} Deploy</button></footer>
    </form>`);
  const input = $("#name");
  const project = () => Simulation.projects[$("#repo").value];
  $("#repo").onchange = () => {
    const name = project().repo;
    let suffix = 2;
    input.value = name;
    while (findApp(input.value)) input.value = name + "-" + suffix++;
    input.setCustomValidity("");
  };
  $("#repo").onchange();
  input.oninput = () => input.setCustomValidity("");
  $("#deploy-form").onsubmit = e => {
    e.preventDefault();
    // Only slugs from this allowlist ever enter HTML or simulated log messages.
    if (!/^[a-z0-9][a-z0-9-]{0,27}$/.test(input.value) || findApp(input.value)) {
      input.setCustomValidity("Choose a unique application name using lowercase letters, digits and hyphens.");
      input.reportValidity();
      return;
    }
    run(Simulation.application(project(), input.value, Date.now()), "deploy");
  };
}

function showLogs() {
  const consoleEl = $("#logs");
  if (consoleEl.childElementCount && consoleEl.lastElementChild.dataset.time === String(watching.logs.at(-1).time)) return;
  const follow = consoleEl.scrollHeight - consoleEl.scrollTop <= consoleEl.clientHeight + 8;
  consoleEl.innerHTML = watching.logs.map(({text, time}) =>
    `<div data-time="${time}"><span>${Charts.time(time)}</span> ${text}</div>`).join("");
  if (follow) consoleEl.scrollTop = consoleEl.scrollHeight;
}

function change(a, action) {
  dismiss();
  if (action === "remove") {
    apps = apps.filter(app => app !== a);
    notify(a.name + " deleted");
  } else {
    a.state = "Stopped";
    Simulation.log(a, "Manual stop • automatic recovery suppressed");
    Simulation.sample(a, tick);
    notify(a.name + " stopped");
  }
  render();
}

function run(app, kind, guided = false) {
  clearInterval(playback);
  const draft = structuredClone(app);
  const operation = Simulation.operation(draft, kind);
  const name = { start: "Deploy saved image", restart: "Restart container" }[kind] ||
    (!draft.version ? "Deploy from GitHub" : scenarios[kind][0]);
  const footer = guided ? button("guide", "Restart tour", "reset") + button("close", "Skip tour") :
    button("close", "Cancel simulation");
  dialog(guided ? "Guided demo" : name, `
    <div id="stage" aria-live="polite"></div>
    <progress value="0" max="1" aria-label="Simulation progress"></progress>
    <div class="row" id="route"></div><div id="traffic"></div>
    <div id="play"></div>`, footer);
  const start = performance.now();
  let step = -1, event = 0, current = operation, lastSample = 0;
  const stages = [
    ["Deploy from GitHub", "Build web-frontend and wait for three HTTP checks before switching traffic."],
    ["Monitor the release", "Compare CPU utilization with its moving average as the new version serves traffic."],
    ["Simulate a container crash", "Three failed checks trigger an automatic restart of the same image."],
    ["Trigger automatic rollback", "A new release passes readiness, then fails during stabilization. Watch the proxy restore the verified version."]
  ];
  const boundaries = [0, 9500, 16500, 23500, 37000];
  const duration = guided ? boundaries.at(-1) : current.events.length * 780;

  function next(index) {
    step = index;
    event = 0;
    if (guided) {
      $("#stage").innerHTML = `<strong>${step + 1} / 4 · ${stages[step][0]}</strong><p>${stages[step][1]}</p>`;
      current = step === 0 ? operation : step === 1 ? null :
        Simulation.operation(draft, step === 2 ? "crash" : "rollback");
    }
    $("#play").innerHTML = current ? '<div class="terminal" role="log"></div>' : Charts.frame("cpu", "CPU utilization");
    if (!current) lastSample = 0;
    route();
  }

  function route() {
    const serving = active(draft) || draft.state === "Unhealthy";
    const route = serving ? "v" + draft.version : "offline";
    $("#route").innerHTML = `<strong>${draft.name}</strong><span>Proxy → ${route}</span>${status(draft)}`;
    const showPair = current?.old && current.candidate;
    $("#traffic").innerHTML = showPair ? `<div class="traffic">${[current.old, current.candidate].map((version, i) => {
      const selected = draft.version === version;
      const finished = event === current.events.length;
      const idle = finished ? (i ? "Removed" : "Retired") : i ? "Candidate" : "Standby";
      return `<div class="${selected ? "serving" : ""}"><strong>${i ? "Green" : "Blue"} · v${version}</strong>
        ${selected ? "Receiving traffic" : idle}</div>`;
    }).join("")}</div>` : "";
  }

  function processEvents(fraction) {
    if (!current) {
      if (Date.now() - lastSample >= 1000) {
        lastSample = Date.now();
        Simulation.advance([draft], lastSample);
        Charts.draw($("#play .graph"), Simulation.series([draft], 1, lastSample));
      }
      return;
    }
    const terminal = $("#play .terminal");
    const count = Math.min(current.events.length, 1 + Math.floor(fraction * current.events.length));
    while (event < count) {
      const entry = current.events[event++];
      // Capture downtime while the draft is crashed, before applying recovery.
      if (draft.samples.length) Simulation.advance([draft], tick);
      entry.apply?.();
      Simulation.log(draft, entry.message);
      terminal.insertAdjacentHTML("beforeend", `<div class="${entry.tone}"><span>${Charts.time(Date.now())}</span> ${entry.message}</div>`);
      terminal.scrollTop = terminal.scrollHeight;
      route();
      if (event === current.events.length) current.finish();
    }
  }

  function update() {
    const elapsed = performance.now() - start;
    $("dialog progress").value = Math.min(1, elapsed / duration);
    if (step < 0) next(0);
    while (guided && step < 3 && elapsed >= boundaries[step + 1]) {
      processEvents(1);
      next(step + 1);
    }
    const fraction = guided ? (elapsed - boundaries[step]) / (boundaries[step + 1] - boundaries[step]) : elapsed / duration;
    processEvents(fraction);
    if (elapsed < duration) return;
    clearInterval(playback);
    if (guided) {
      $("#dialog-title").textContent = "Guided demo complete";
      $("#stage").innerHTML = "<p>v" + draft.version + " recovered from a crash and took traffic back after the next release failed. Your workspace is unchanged.</p>";
      $("dialog footer").innerHTML = button("guide", "Restart tour", "reset") + button("close", "Finish", null, "primary");
    } else {
      Simulation.advance([draft], tick);
      Simulation.sample(draft, tick);
      const index = apps.indexOf(app);
      if (index === -1) apps.unshift(draft);
      else apps[index] = draft;
      focusApp = page === "deployments" ? "" : draft.name;
      render();
      $("#dialog-title").textContent = {
        crash: "Automatic recovery complete", start: "Container deployed", restart: "Container restarted",
        deploy: "Deployment complete", readiness: "Readiness failed", rollback: "Automatic rollback complete"
      }[kind];
      $("dialog footer").innerHTML = button("logs", "View logs", "logs", "", 'data-app="' + draft.name + '"') +
        button("close", "Done", null, "primary");
    }
  }

  update();
  playback = setInterval(update, 100);
}

function handle(action, el) {
  const app = findApp(el.closest("[data-app]")?.dataset.app || $("#scope")?.value);
  switch (action) {
    case "sidebar":
      toggleSidebar();
      if (compact.matches && $("#sidebar").inert) $("#toggle").focus({ preventScroll: true });
      break;
    case "reset":
      dismiss();
      tick = Date.now();
      apps = Simulation.seed(tick);
      focusApp = "";
      range = 5;
      if (page !== "overview") location.hash = "overview";
      else render();
      notify("Demo reset • three sample applications restored");
      break;
    case "new": newDeployment(); break;
    case "details":
      dialog("Application details", appInfo(app));
      refresh();
      break;
    case "history": {
      const h = app.history.find(record => record.version === +el.dataset.version);
      dialog(app.name + " · v" + h.version, `
        <p>${badge(h.result, colors[h.result])} ${new Date(h.time).toLocaleString()}</p>
        <div class="terminal">${h.lines.map(line => "<div>" + line + "</div>").join("")}</div>`);
      break;
    }
    case "delete":
      dialog("Delete " + app.name + "?", "<p>This removes its simulated container, metrics, logs and deployment history.</p>",
        button("close", "Cancel") + button("remove", "Delete application", "delete", "danger", 'data-app="' + app.name + '"'));
      break;
    case "stop":
    case "remove": change(app, action); break;
    case "logs":
      dialog("Container logs", `<div class="row"><strong>${app.name}</strong>${status(app)}</div>
        <div id="logs" class="terminal" role="log"></div>`);
      watching = app;
      showLogs();
      break;
    case "guide": run(Simulation.seed(Date.now())[0], "deploy", true); break;
    case "close": dismiss(); break;
    default: if (app) run(app, action);
  }
}

document.addEventListener("click", e => {
  const el = e.target.closest("[data-action]");
  if (el) handle(el.dataset.action, el);
  if (compact.matches && e.target.closest("aside a")) toggleSidebar(false);
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && document.body.classList.contains("expanded")) {
    toggleSidebar(false);
    $("#toggle").focus();
  }
});
main.addEventListener("change", e => {
  if (e.target.id === "range") {
    range = +e.target.value;
    refresh();
  }
  if (e.target.id === "scope") {
    focusApp = e.target.value;
    if (page === "deployments") {
      render();
      $("#scope").focus();
    } else refresh();
  }
});
modal.oncancel = e => { e.preventDefault(); dismiss(); };
window.onhashchange = navigate;
$("#github").innerHTML = icon("github", 19) + "GitHub repository" + icon("up", 15);
$("#toggle").innerHTML = icon("sidebar");
$("#drawer-close").innerHTML = icon("close");
$("#reset").innerHTML = icon("reset", 16) + "<span>Reset Demo</span>";
compact.onchange = () => toggleSidebar(!compact.matches);
toggleSidebar(!compact.matches);
navigate();
setInterval(() => {
  tick += Math.floor((Date.now() - tick) / 2000) * 2000;
  Simulation.advance(apps, tick);
  refresh();
}, 2000);
