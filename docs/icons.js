"use strict";

function icon(name, size = 18) {
  const paths = {
    overview: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    applications: "M12 2l9 5v10l-9 5-9-5V7z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5",
    deployments: "M14 5l5 5 M9 15l-6-1 4-5 3-.6 Q15 1 22 2q1 7-6.4 12L15 17l-5 4z M6 17l-4 4 M6 21l1-1 M3 18l1-1",
    monitoring: "M2 12h5l3-9 4 18 3-9h5",
    reliability: "M12 2c3 2 6 3 9 3 0 10-2 13-9 17C5 18 3 15 3 5c3 0 6-1 9-3z M8 12l3 3 5-6",
    architecture: "M9 2h6v6H9z M3 16h6v6H3z M15 16h6v6h-6z M12 8v4 M6 16v-4h12v4",
    results: "M3 21V3 M3 21h18 M8 16v-5 M13 16V5 M18 16V8",
    sidebar: "M5 3h14q3 0 3 3v12q0 3-3 3H5q-3 0-3-3V6q0-3 3-3z M9 3v18",
    reset: "M3 4v6h6 M3 10a9 9 0 1 1 1 7",
    restart: "M21 4v6h-6 M21 10a9 9 0 1 0-1 7",
    right: "M5 12h14m-6-6 6 6-6 6",
    next: "M9 6l6 6-6 6",
    up: "M5 19L19 5M6 5h13v13",
    play: "M6 4l13 8-13 8z",
    plus: "M5 12h14 M12 5v14",
    cpu: "M5 5h14v14H5z M9 9h6v6H9z M9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3",
    memory: "M2 5h20v12H2z M5 17v3m5-3v3m4-3v3m5-3v3M7 9v4m5-4v4m5-4v4",
    check: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M7.5 12l3 3 6-6",
    branch: "M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 1 0 0-6z M18 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6zM18 9q0 8-9 9",
    close: "M5 5l14 14M19 5L5 19",
    stop: "M5 5h14v14H5z",
    logs: "M4 6l6 6-6 6 M12 19h9",
    delete: "M3 6h18M9 6V3h6v3 M5 6l1 15h12l1-15M10 10v7m4-7v7",
    node: "M12 2l9 5v10l-9 5-9-5V7z M8 15V9l8 6V9",
    web: "M2 20L12 3l10 17z",
    stats: "M5 19v-7m7 7V4m7 15V9",
    shop: "M4 7h16l1 14H3z M8 10V6a4 4 0 0 1 8 0v4",
    crash: "M13 2L3 14h8l-1 8 11-13h-9z",
    readiness: "M12 3L1 21h22z M12 10v4m0 3v.4",
    rollback: "M10 5l-7 6 7 6 M3 11h11q7 0 7 8",
    deploy: "M2 7h12m-4-4 4 4-4 4M22 17H10m4-4-4 4 4 4",
    database: "M4 6a8 3.5 0 1 0 16 0 8 3.5 0 1 0-16 0 M4 6v12a8 3.5 0 0 0 16 0V6 M4 12a8 3.5 0 0 0 16 0",
    github: "M12 1a11 11 0 0 0-3.48 21.43c.55.1.75-.24.75-.53v-2.05c-3.06.67-3.7-1.3-3.7-1.3-.5-1.27-1.22-1.6-1.22-1.6-1-.68.08-.67.08-.67 1.1.08 1.68 1.14 1.68 1.14.98 1.68 2.57 1.19 3.2.91.1-.71.38-1.19.69-1.47-2.44-.28-5.01-1.22-5.01-5.44 0-1.2.43-2.19 1.13-2.96-.11-.28-.49-1.4.11-2.91 0 0 .93-.3 3.03 1.13a10.53 10.53 0 0 1 5.51 0c2.1-1.43 3.02-1.13 3.02-1.13.6 1.51.22 2.63.11 2.91.71.77 1.13 1.76 1.13 2.96 0 4.23-2.57 5.16-5.02 5.43.4.34.75 1.01.75 2.04v3.01c0 .3.2.64.76.53A11 11 0 0 0 12 1z"
  };
  const solid = ["github", "web", "play"].includes(name);
  return `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${solid ? "currentColor" : "none"}"
    stroke="currentColor" stroke-width="${solid ? 0 : name === "stats" ? 4 : 1.7}" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
}
