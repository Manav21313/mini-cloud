import type Docker from "dockerode";

type Reading = number | null;
function numberOrNull(n?: number): Reading {
  return n !== undefined && Number.isFinite(n) && n >= 0 ? n : null;
}

function sum(values: number[]): Reading {
  if (!values.length || values.some(v => numberOrNull(v) === null)) return null;
  const total = values.reduce((a,b) => a+b, 0);
  return Number.isSafeInteger(total) ? total : null;
}

export function snapshot(stats: Docker.ContainerStats, id: string, start: string) {
  const time = Date.parse(stats.read);
  const uptime = (time - Date.parse(start)) / 1000;
  if (!Number.isFinite(uptime) || uptime < 0) return null;
  const networks = Object.values(stats.networks ?? {});
  const disk = (op: string) => sum((stats.blkio_stats?.io_service_bytes_recursive ?? [])
    .filter(entry => entry.op.toLowerCase() === op).map(entry => entry.value));
  const cpu = stats.cpu_stats;
  const memory = stats.memory_stats;
  return {
    id, start, time, uptime,
    cpu: numberOrNull(cpu?.cpu_usage?.total_usage),
    system: numberOrNull(cpu?.system_cpu_usage),
    cores: cpu?.online_cpus || cpu?.cpu_usage?.percpu_usage?.length,
    memory: numberOrNull(memory?.usage),
    limit: numberOrNull(memory?.limit) || null,
    rx: sum(networks.map(n => n.rx_bytes)),
    tx: sum(networks.map(n => n.tx_bytes)),
    read: disk("read") ?? numberOrNull(stats.storage_stats?.read_size_bytes),
    write: disk("write") ?? numberOrNull(stats.storage_stats?.write_size_bytes)
  };
}

export type Snapshot = NonNullable<ReturnType<typeof snapshot>>;

export function measure(s: Snapshot, previous?: Snapshot) {
  const seconds = previous ? (s.time - previous.time) / 1000 : 0;
  const continuous = previous?.id === s.id && previous.start === s.start && seconds > 0 && seconds <= 10;
  function delta(key: "cpu"|"system"|"rx"|"tx"|"read"|"write") {
    const a = previous?.[key], b = s[key];
    return continuous && a != null && b != null && b >= a ? b-a : null;
  }
  function rate(key: "rx"|"tx"|"read"|"write") {
    const bytes = delta(key);
    return bytes === null ? null : bytes / seconds;
  }
  const cpu = delta("cpu"), system = delta("system");
  return {
    container_id: s.id, sampled_at: new Date(s.time), started_at: s.start, uptime_seconds: s.uptime,
    cpu_pct: cpu !== null && system && s.cores ? cpu / system * s.cores * 100 : null,
    memory_mb: s.memory === null ? null : s.memory / 1e6,
    memory_limit_mb: s.limit === null ? null : s.limit / 1e6,
    memory_pct: s.memory !== null && s.limit ? s.memory / s.limit * 100 : null,
    rx_bytes: s.rx, tx_bytes: s.tx, read_bytes: s.read, write_bytes: s.write,
    rx_bps: rate("rx"), tx_bps: rate("tx"), read_bps: rate("read"), write_bps: rate("write")
  };
}

export type Current = {
  snapshot: Snapshot;
  data: ReturnType<typeof measure>;
  cpu: number;
  memory: number;
};

export function advance(s: Snapshot, last: Current | undefined, thresholds: { cpu: number; memory: number }): Current {
  const data = measure(s, last?.snapshot);
  const prior = last?.snapshot;
  const consecutive = prior && s.id === prior.id && s.start === prior.start &&
    s.time > prior.time && s.time - prior.time <= 8000;
  return {
    snapshot: s, data,
    cpu: data.cpu_pct !== null && data.cpu_pct >= thresholds.cpu ? 1 + (consecutive ? last.cpu : 0) : 0,
    memory: data.memory_pct !== null && data.memory_pct >= thresholds.memory ? 1 + (consecutive ? last.memory : 0) : 0
  };
}
