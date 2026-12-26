import "../database/config.js";

function setting(key: string, fallback: number, max: number, min = 1) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > max) {
    console.warn("Ignoring invalid setting", key);
    return fallback;
  }
  return value;
}
export const retentionDays = setting("METRICS_RETENTION_DAYS", 7, 3650);
export const thresholds = {
  cpu: setting("METRICS_CPU_WARN_PCT", 90, 100000),
  memory: setting("METRICS_MEMORY_WARN_PCT", 85, 100),
  samples: setting("METRICS_WARN_SAMPLES", 6, 120, 2)
};
