const { test } = require("node:test");
const assert = require("node:assert/strict");
const { measure, snapshot } = require("../dist/metrics/measure.js");
const start = "2026-01-01T00:00:00Z";
function sample(seconds) {
  return snapshot({
    read:new Date(Date.parse(start)+seconds*1000).toISOString(),
    cpu_stats:{cpu_usage:{total_usage:seconds*20},system_cpu_usage:seconds*100,online_cpus:4},
    memory_stats:{usage:20000000,limit:40000000},
    networks:{eth0:{rx_bytes:seconds*30,tx_bytes:seconds*10},eth1:{rx_bytes:seconds,tx_bytes:0}},
    blkio_stats:{io_service_bytes_recursive:[
      {op:"Read",value:seconds*4},{op:"Read",value:seconds*2},{op:"Write",value:seconds*3},
      {op:"Total",value:seconds*9}
    ]}
  },"abc",start);
}

test("CPU deltas, decimal MB, uptime, interfaces and disk devices",()=>{
  const m = measure(sample(8),sample(3));
  assert.deepEqual([m.cpu_pct,m.memory_mb,m.memory_limit_mb,m.memory_pct,m.uptime_seconds],[80,20,40,50,8]);
  assert.deepEqual([m.rx_bytes,m.tx_bytes,m.rx_bps,m.tx_bps],[248,80,31,10]);
  assert.deepEqual([m.read_bytes,m.write_bytes,m.read_bps,m.write_bps],[48,24,6,3]);
});
test("first sample, restarts, replacements, gaps and counter resets",()=>{
  const a = sample(5), b = sample(10);
  for (const prev of [undefined,b,{...a,id:"different"},{...a,start:"other"},{...a,time:a.time-6000}]) {
    const m = measure(b,prev);
    assert.equal(m.cpu_pct,null);
    assert.equal(m.rx_bps,null);
  }
  const reset = measure({...b,cpu:0,rx:0,read:0},a);
  assert.deepEqual([reset.cpu_pct,reset.rx_bps,reset.read_bps,reset.write_bps],[null,null,null,3]);
  assert.equal(measure({...b,system:a.system},a).cpu_pct,null);
  assert.equal(measure({...b,cpu:a.cpu},a).cpu_pct,0);
});
test("missing values stay null, measured zero is retained",()=>{
  assert.equal(snapshot({read:"invalid"},"abc",start),null);
  const m = measure(snapshot({read:start,memory_stats:{usage:0,limit:0}},"abc",start));
  assert.deepEqual([m.memory_mb,m.memory_limit_mb,m.memory_pct,m.rx_bytes,m.read_bytes],[0,null,null,null,null]);
});
test("resource warnings require consecutive valid high readings",()=>{
  const metrics = require("../dist/metrics/measure.js");
  const advance = (sample, last) => metrics.advance(sample, last, { cpu:75, memory:50 });
  let state = advance(sample(5));
  state = advance(sample(10),state);
  assert.deepEqual([state.cpu,state.memory],[1,2]);
  state = advance(sample(15),state);
  assert.equal(state.cpu,2);
  state = advance({...sample(20),memory:null,cpu:sample(15).cpu},state);
  assert.deepEqual([state.cpu,state.memory],[0,0]);
  state = advance(sample(35),state);
  assert.deepEqual([state.cpu,state.memory],[0,1]);
});
