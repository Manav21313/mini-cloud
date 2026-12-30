"use strict";

const Charts = (() => {
  const colors = { cpu: "#5394ff", memory: "#b18aff", percent: "#b18aff", network: "#39d6b0",
    disk: "#ffb768", average: "#e3e8f5" };
  const labels = { cpu: "CPU", memory: "Memory", percent: "Memory", network: "Network",
    disk: "Disk", average: "Moving average" };
  const units = { cpu: "%", percent: "%", memory: " MB", network: " MB/s", disk: " KB/s" };
  const value = (n, key) => n == null ? "—" : n.toFixed(key === "memory" ? 0 : 1) + units[key];
  const time = ms => new Date(ms).toTimeString().slice(0, 8);

  function line(values, max, min = 0) {
    if (values.length === 1) return "M0 " + (200 - 200 * (values[0] - min) / (max - min)) + " H1000";
    const points = values.map((n, i) => [1000 * i / (values.length - 1), 200 - 200 * (n - min) / (max - min)]);
    let path = "M0 " + points[0][1];
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i];
      const [px, py] = points[i - 1];
      const dx = (x - px) * .32;
      path += ` C${px + dx} ${py} ${x - dx} ${y} ${x} ${y}`;
    }
    return path;
  }

  function trace(id, key, data, max, min = 0) {
    const d = line(data, max, min);
    const color = colors[key];
    const fill = key === "average" ? "" : `
      <defs><linearGradient id="${id}-fill" x1="0" x2="0" y1="0" y2="1">
        <stop stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/>
      </linearGradient></defs>
      <path d="${d} L1000 202 H0 Z" fill="url(#${id}-fill)"/>`;
    return `<g class="${key}">${fill}<path d="${d}" fill="none" stroke="${color}" stroke-width="2"
      stroke-linejoin="round" vector-effect="non-scaling-stroke"/></g>`;
  }

  function spark(points, key) {
    const data = points.slice(-36).map(p => p[key]);
    if (data.length < 2 || !data.some(Boolean)) return "";
    return `<svg class="spark" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
      ${trace("spark-" + key, key, data, Math.max(...data) * 1.06 + 1, Math.min(...data) * .92 - 1)}</svg>`;
  }

  function frame(key, heading, extra = "") {
    const keys = key === "overview" ? ["cpu", "percent"] : [key, "average"];
    return `<section class="panel graph" data-series="${keys.join(",")}">
      <div class="row"><h2>${heading}</h2>${extra}</div>
      <div class="legend">${keys.map(k => `<button data-trace="${k}" class="bare ${k}" aria-pressed="true">
        <i></i>${k === "average" ? "3-point average" : labels[k]} <b></b></button>`).join("")}</div>
      <div class="gridplot" tabindex="0" role="group" aria-label="${labels[key] || "Resource usage"} graph. Use arrow keys to inspect samples.">
        <div class="y-axis"></div>
        <svg class="plot" viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true"></svg>
        <div class="x-axis"></div>
        <div class="cursor" hidden><output></output></div>
      </div>
      <div class="summary"></div>
    </section>`;
  }

  function draw(el, points) {
    const keys = el.dataset.series.split(",");
    const primary = keys[0];
    const rows = points.map((p, i) => {
      const window = points.slice(Math.max(0, i - 2), i + 1);
      const average = window.reduce((sum, q) => sum + q[primary], 0) / window.length;
      return { ...p, average };
    });
    const peak = Math.max(...rows.flatMap(p => keys.map(k => p[k])));
    const step = [1, 2, 5, 10, 15, 20, 25, 50, 100, 200, 250, 500, 1000].find(n => n * 4 >= peak)
      || Math.ceil(peak / 4000) * 1000;
    const max = Math.max(keys.includes("percent") ? 100 : 0, 4 * step);
    const plot = el.querySelector(".gridplot");
    const cursor = plot.querySelector(".cursor");
    const visible = () => keys.filter(k => el.querySelector("[data-trace=" + k + "]").ariaPressed === "true");
    function render() {
      el.querySelector(".plot").innerHTML = visible().map(k =>
        trace("plot-" + primary + "-" + k, k, rows.map(p => p[k]), max)).join("");
      for (const k of keys) {
        const button = el.querySelector("[data-trace=" + k + "]");
        button.querySelector("b").textContent = value(rows.at(-1)[k], k === "average" ? primary : k);
      }
    }
    el.querySelector(".y-axis").innerHTML = [4,3,2,1,0].map(i =>
      `<span>${max * i / 4}${primary === "cpu" ? "%" : ""}</span>`).join("");
    const ticks = Math.min(rows.length - 1, plot.offsetWidth < 430 ? 3 : 5);
    el.querySelector(".x-axis").innerHTML = Array.from({length: ticks + 1}, (_, i) => {
      if (i === ticks) return "<span>Now</span>";
      const row = rows[Math.round((rows.length - 1) * i / ticks)];
      return `<span>${time(row.time).slice(0, rows.length <= 121 ? 8 : 5)}</span>`;
    }).join("");
    if (keys.includes("average")) {
      const {mean, sd, p95} = Simulation.stats(rows.map(p => p[primary]));
      el.querySelector(".summary").innerHTML = [
        ["Mean", mean], ["Std. deviation", sd], ["P95", p95]
      ].map(([label, n]) => `<div>${label}<strong>${value(n, primary)}</strong></div>`).join("");
    }
    function inspect(index) {
      const i = Math.min(rows.length - 1, Math.max(0, index));
      const fraction = i / Math.max(1, rows.length - 1);
      plot.dataset.index = i;
      cursor.hidden = false;
      cursor.style.left = (fraction * 100) + "%";
      cursor.classList.toggle("flip", fraction > .5);
      cursor.querySelector("output").innerHTML = time(rows[i].time) + visible().map(k =>
        `<div class="${k}">${labels[k]} <b>${value(rows[i][k], k === "average" ? primary : k)}</b></div>`).join("");
    }
    for (const button of el.querySelectorAll("[data-trace]")) {
      button.onclick = () => {
        if (button.ariaPressed === "true" && visible().length === 1) {
          el.querySelector('[aria-pressed="false"]').ariaPressed = "true";
        }
        button.ariaPressed = String(button.ariaPressed !== "true");
        render();
        cursor.hidden = true;
      };
    }
    plot.onpointermove = plot.onpointerdown = e => {
      const bounds = plot.getBoundingClientRect();
      inspect(Math.round((e.clientX - bounds.left) / bounds.width * (rows.length - 1)));
    };
    plot.onpointerleave = plot.onblur = () => cursor.hidden = true;
    plot.onkeydown = e => {
      if (e.key === "Escape") cursor.hidden = true;
      if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      inspect(Number(plot.dataset.index ?? rows.length - 1) + (e.key === "ArrowLeft" ? -1 : 1));
    };
    render();
    if (!cursor.hidden) inspect(Number(plot.dataset.index));
  }

  return { frame, draw, spark, value, time };
})();
