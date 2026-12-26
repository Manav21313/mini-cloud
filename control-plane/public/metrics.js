(() => {
  const el = id => document.getElementById(id);
  const scope = el("scope"), range = el("range");
  const format = (n, unit = "") => n == null ? "—" : n.toLocaleString(undefined, {maximumFractionDigits: 2}) + unit;
  const time = date => new Date(date).toLocaleTimeString();
  const charts = new Map();
  const plots = [
    ["CPU utilization", "%", ["cpu", "CPU"], ["cpu_avg", "Moving average"]],
    ["Memory consumption", " MB", ["memory", "Memory"], ["memory_avg", "Moving average"]],
    ["Network throughput", " B/s", ["rx", "Received"], ["tx", "Sent"]],
    ["Disk activity", " B/s", ["disk_read", "Read"], ["disk_write", "Written"]]
  ];

  function draw(points) {
    for (const [title, unit, ...series] of plots) {
      if (!charts.has(title)) {
        const panel = document.createElement("article");
        panel.innerHTML = '<h2></h2><div class="plot"><canvas></canvas></div>';
        panel.firstChild.textContent = title + " (" + unit.trim() + ")";
        el("plots").append(panel);
        const canvas = panel.querySelector("canvas");
        canvas.setAttribute("aria-label", title);
        const datasets = series.map(([key, label], i) => ({
          label, data: [], borderColor: i ? "#0d9488" : "#2563eb",
          borderDash: key.endsWith("_avg") ? [5, 3] : [], borderWidth: 2,
          pointRadius: 1.5, pointHoverRadius: 4
        }));
        charts.set(title, new Chart(canvas, {
          type: "line", data: { datasets },
          options: {
            responsive: true, maintainAspectRatio: false, animation: false,
            interaction: { intersect: false, mode: "index" },
            scales: {
              x: { grid: { display: false }, ticks: { maxTicksLimit: 5, maxRotation: 0 } },
              y: { beginAtZero: true, ticks: { maxTicksLimit: 5 } }
            },
            plugins: {
              legend: { position: "bottom", labels: { boxHeight: 2, boxWidth: 18 } },
              tooltip: { callbacks: { label: item => item.dataset.label + ": " + format(item.raw, unit) } }
            }
          },
          plugins: [{ id: "empty", afterDraw(chart) {
            if (chart.data.datasets.some(d => d.data.some(v => v != null))) return;
            const {ctx, chartArea: area} = chart;
            ctx.save();
            ctx.fillStyle = "#64748b";
            ctx.textAlign = "center";
            ctx.fillText("No measurements in this range", (area.left + area.right)/2, (area.top + area.bottom)/2);
            ctx.restore();
          }}]
        }));
      }
      const chart = charts.get(title);
      chart.data.labels = points.map(p => time(p.t));
      series.forEach(([key], i) => { chart.data.datasets[i].data = points.map(p => p[key]); });
      chart.update();
    }
  }

  function row(target, values) {
    const tr = el(target).insertRow();
    for (const value of values) tr.insertCell().textContent = value;
    return tr;
  }

  function render({apps, thresholds, seconds, history: h}) {
    const selected = scope.value;
    if (scope.length !== apps.length+1 || apps.some((a,i) =>
        scope[i+1].value !== a.id || scope[i+1].text !== a.name)) {
      scope.replaceChildren(new Option("All applications", ""), ...apps.map(a => new Option(a.name,a.id)));
      if (selected && !apps.some(a => a.id === selected)) return refresh(true);
      scope.value = selected;
    }
    const list = apps.filter(a => !selected || selected === a.id);
    const count = fn => list.filter(fn).length;
    const running = count(a => a.status === "running");
    const total = key => {
      const values = list.map(a => a.latest?.[key]).filter(v => v != null);
      return format(values.length ? values.reduce((a,b) => a+b) : null);
    };
    el("summary").replaceChildren();
    for (const [label, value] of [
      ["Running apps", running + " / " + list.length],
      ["Healthy / unhealthy", count(a => a.health_status === "healthy") + " / " +
        count(a => ["unhealthy","crashed"].includes(a.health_status))],
      ["Memory (MB)", total("memory_mb")],
      ["Network ↓ / ↑ (B/s)", total("rx_bps") + " / " + total("tx_bps")],
      ["Recovery attempts", h.attempts]
    ]) {
      const card = document.createElement("article");
      card.textContent = label;
      card.append(document.createElement("strong"));
      card.lastChild.textContent = value;
      el("summary").append(card);
    }
    el("description").textContent = count(a => a.latest) + " of " + running +
      " running apps sampled. Totals use available readings. Recovery attempts cover the selected range. " +
      "Charts show means across selected samples every " + seconds + " s. Dashed lines average three consecutive intervals.";
    el("limits").textContent = "Warnings require " + thresholds.samples + " consecutive readings at or above " +
      thresholds.cpu + "% CPU or " + thresholds.memory + "% memory. A dash means unavailable.";
    el("readings").replaceChildren();
    for (const a of list) {
      const m = a.latest;
      const warnings = [m?.cpuWarning && "High CPU", m?.memoryWarning && "High memory"].filter(Boolean);
      const tr = row("readings", [a.name, a.health_status, format(m?.cpu_pct,"%"),
        format(m?.memory_mb) + " / " + format(m?.memory_limit_mb), format(m?.memory_pct,"%"),
        m ? Math.floor(m.uptime_seconds / 60) + "m " + Math.floor(m.uptime_seconds % 60) + "s" : "—",
        warnings.join(", ") || (m ? "None" : "—")]);
      if (warnings.length) tr.lastChild.className = "warning";
    }
    el("statistics").replaceChildren();
    for (const [key,label] of [["cpu","CPU (%)"],["memory","Memory (MB)"]]) {
      row("statistics", [label, ...["count","mean","peak","sd","p95"].map(k => format(h[key+"_"+k]))]);
    }
    draw(h.points);
  }

  let stream, pending;
  function status(message, state) {
    el("connection").textContent = message;
    el("connection").dataset.state = state;
  }
  async function refresh(force = false) {
    if (!stream || (pending && !force)) return;
    pending?.abort();
    const controller = pending = new AbortController();
    try {
      const params = new URLSearchParams({app:scope.value, minutes:range.value});
      const response = await fetch("/api/metrics?" + params, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
      });
      if (!response.ok) throw Error();
      const result = await response.json();
      if (controller.signal.aborted) return;
      render(result);
      if (stream.readyState === EventSource.OPEN) status("Live · " + time(Date.now()), "running");
    } catch {
      if (!controller.signal.aborted) status("Update failed · retrying", "error");
    } finally {
      if (pending === controller) pending = null;
    }
  }

  function disconnect() {
    stream?.close();
    stream = null;
    pending?.abort();
  }
  function connect() {
    if (stream || el("resources").hidden) return;
    status("Connecting", "starting");
    stream = new EventSource("/api/metrics/events");
    stream.onmessage = () => refresh();
    stream.onerror = () => status("Reconnecting", "restarting");
  }
  function show(active) {
    el("applications").hidden = active;
    el("resources").hidden = !active;
    el("manage").setAttribute("aria-pressed", String(!active));
    el("observe").setAttribute("aria-pressed", String(active));
    if (active) connect();
    else disconnect();
  }
  el("observe").onclick = () => show(true);
  el("manage").onclick = () => show(false);
  scope.onchange = range.onchange = () => refresh(true);
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", connect);
})();
