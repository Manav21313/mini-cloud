import "../database/config.js";

function seconds(key: string, fallback: number, min: number) {
  const value = Number(process.env[key] ?? fallback);
  if (!Number.isInteger(value) || value < min || value > 3600) throw Error("Invalid setting " + key);
  return value * 1000;
}

export const grace = seconds("DEPLOY_GRACE_SECONDS", 2, 0);
export const timeout = seconds("DEPLOY_TIMEOUT_SECONDS", 90, 3);
export const stabilize = seconds("DEPLOY_STABILIZATION_SECONDS", 60, 3);
export const drain = seconds("DEPLOY_DRAIN_SECONDS", 30, 1);
export const retain = Number(process.env.DEPLOY_RETAIN ?? 5);
if (!Number.isInteger(retain) || retain < 2 || grace + 2000 >= timeout)
  throw Error("Retain at least two versions and allow time for three readiness checks after startup grace");
