const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const Docker = require("dockerode");
const docker = new Docker();
const name = "mc-metrics-" + randomUUID();
const containers = [];
let server, pool, browser, base;

async function runContainer(options) {
  const container = await docker.createContainer(options);
  containers.push(container);
  await container.start();
  return container;
}

async function start() {
  server = spawn(process.execPath, [require.resolve("../dist/server.js")], {
    env: {...process.env, CONTROL_PLANE_PORT: base.port}, stdio: ["ignore","pipe","inherit"]
  });
  for (let n=0; n<100; n++) {
    if (server.exitCode !== null) throw Error("Server exited");
    if (await fetch(base).then(r=>r.ok).catch(()=>false)) return;
    await wait(100);
  }
  throw Error("Server startup timed out");
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const done = once(server, "exit");
  server.kill();
  await done;
}

async function metrics(query="") {
  const response = await fetch(new URL("/api/metrics"+query, base));
  const data = await response.json();
  assert.equal(response.status, 200, JSON.stringify(data));
  return data;
}

async function run() {
  const password = randomUUID();
  const db = await runContainer({ Image:"postgres:17-alpine", Env:["POSTGRES_PASSWORD="+password],
    HostConfig:{PortBindings:{"5432/tcp":[{HostIp:"127.0.0.1",HostPort:""}]}} });
  const port = (await db.inspect()).NetworkSettings.Ports["5432/tcp"][0].HostPort;
  Object.assign(process.env, {PGDATABASE:"postgres",PGUSER:"postgres",PGPASSWORD:password,
    PGHOST:"127.0.0.1",PGPORT:port, MINICLOUD_CONTAINER:name, MINICLOUD_PORT:"3000"});
  const database = require("../dist/database/connection.js");
  pool = database.pool;
  for (let i=0; i<60; i++) {
    if(await pool.query("SELECT 1").then(()=>true).catch(()=>false)) break;
    await wait(500);
  }
  await database.migrate();
  const { ApplicationRegistry } = require("../dist/applications/registry.js");
  const registry = new ApplicationRegistry();
  const image = "node:22-bookworm-slim";
  const second = await registry.create({name:"Second",image,containerName:name+"-2",containerPort:3000,hostPort:3001});
  const app = {Image:image,Cmd:["node","-e","setInterval(()=>{},1000)"]};
  const a = await runContainer({...app,name});
  const b = await runContainer({...app,name:name+"-2"});
  const socket = require("node:net").createServer().listen(0,"127.0.0.1");
  await once(socket,"listening");
  base = new URL("http://127.0.0.1:"+socket.address().port);
  await new Promise(resolve=>socket.close(resolve));
  await start();

  assert.equal((await fetch(new URL("/api/metrics?minutes=2",base))).status,400);
  const empty = (await metrics("?app=missing")).history;
  assert.equal(empty.cpu_count,0);
  assert.equal(empty.cpu_mean,null);
  assert.equal(empty.memory_sd,null);
  const events = await fetch(new URL("/api/metrics/events",base), {signal:AbortSignal.timeout(25000)});
  assert.match(events.headers.get("content-type"),/event-stream/);
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  let messages = "";
  while (messages.split("data: refresh").length < 5) {
    const {value,done} = await reader.read();
    assert.ok(!done);
    messages += value;
  }
  await reader.cancel();
  const result = await metrics();
  assert.deepEqual(result.apps.map(x=>x.latest?.container_id).sort(),[a.id,b.id].sort());
  for (const {latest} of result.apps) {
    assert.ok(latest.memory_mb > 0 && latest.memory_limit_mb > 0);
    assert.ok(latest.cpu_pct != null && latest.rx_bps != null && latest.uptime_seconds > 0);
  }
  console.log("PASS independent Docker samples, counters and SSE");
  let page;
  if (process.env.METRICS_BROWSER) {
    const { chromium } = require("playwright-core");
    browser = await chromium.launch({executablePath:process.env.METRICS_BROWSER});
    page = await browser.newPage();
    page.on("pageerror", e=>console.error(e.message));
    await page.goto(String(base));
    await page.click("#observe");
    await page.waitForSelector("#plots canvas");
    await page.selectOption("#scope",second.id);
    await page.waitForFunction(()=>document.querySelectorAll("#readings tr").length===1);
    const label = () => Chart.getChart(document.querySelector("#plots canvas")).data.labels.at(-1);
    await page.waitForFunction(old=>Chart.getChart(document.querySelector("#plots canvas")).data.labels.at(-1)!==old,
      await page.evaluate(label));
    assert.equal(await page.locator("#plots canvas").count(),4);
    await page.selectOption("#range","1440");
    await page.waitForFunction(()=>Chart.getChart(document.querySelector("canvas")).data.labels.length===180);
    console.log("PASS live browser chart updates and filters");
  }

  await b.kill();
  await wait(6200);
  const filtered = await metrics("?app="+second.id);
  const h = filtered.history;
  assert.equal(filtered.apps.find(x=>x.id===second.id).latest,null);
  assert.ok(filtered.apps.find(x=>x.id!==second.id).latest);
  await stop();
  const {rows} = await pool.query("SELECT * FROM container_metrics WHERE application_id=$1 ORDER BY sampled_at",[second.id]);
  assert.equal(rows.length,h.memory_count);
  for (const [key,column] of [["memory","memory_mb"],["cpu","cpu_pct"]]) {
    const values = rows.map(r=>r[column]).filter(v=>v!=null).sort((a,b)=>a-b);
    assert.ok(values.length>=2);
    const mean = values.reduce((a,b)=>a+b)/values.length;
    const sd = Math.sqrt(values.reduce((s,v)=>s+(v-mean)**2,0)/(values.length-1));
    const i = (values.length-1)*0.95;
    const p95 = values[Math.floor(i)] + (i%1)*(values[Math.ceil(i)]-values[Math.floor(i)]);
    for (const [suffix,expected] of Object.entries({mean,sd,p95,peak:values.at(-1)}))
      assert.ok(Math.abs(h[key+"_"+suffix]-expected)<1e-7, key+" "+suffix);
  }
  for (let i=0;i<h.points.length;i++) {
    const group = h.points.slice(Math.max(0,i-2),i+1).map(p=>p.memory);
    if (group.length===3 && group.every(v=>v!=null))
      assert.ok(Math.abs(h.points[i].memory_avg-group.reduce((a,b)=>a+b)/3)<1e-7);
    else assert.equal(h.points[i].memory_avg,null);
  }
  console.log("PASS stopped container, SQL statistics and moving averages");
  await start();
  assert.equal((await metrics("?app="+second.id)).history.memory_count,rows.length);
  if (page) {
    await page.waitForFunction(()=>document.querySelector("#connection").textContent.startsWith("Live") &&
      document.querySelector("#readings tr").cells[2].textContent==="—");
    console.log("PASS browser reconnect after server restart");
  }
  await stop();
  await pool.query("UPDATE container_metrics SET sampled_at=sampled_at-interval '3 days' WHERE application_id=$1",[second.id]);
  process.env.METRICS_RETENTION_DAYS="2";
  await start();
  for (let n=0;n<50;n++) {
    if (!(await pool.query("SELECT 1 FROM container_metrics WHERE application_id=$1 LIMIT 1",[second.id])).rowCount) break;
    await wait(100);
  }
  assert.equal((await pool.query("SELECT 1 FROM container_metrics WHERE application_id=$1",[second.id])).rowCount,0);
  assert.ok((await metrics()).history.memory_count>0);
  console.log("PASS history persists after restart and retention preserves recent samples");
}

run().finally(async()=>{
  await browser?.close();
  await stop();
  await pool?.end();
  await Promise.all(containers.map(c=>c.remove({force:true,v:true})));
}).catch(error=>{ console.error(error); process.exitCode=1; });
