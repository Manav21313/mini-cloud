// Run after building. All SQL and control-plane processes use one disposable schema.
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: wait } = require('node:timers/promises');
const { createServer } = require('node:net');
const Docker = require('dockerode');
const docker = new Docker();
const schema = 'mc_test_' + randomBytes(8).toString('hex');
process.env.PGOPTIONS = '-c search_path=' + schema;
process.env.MINICLOUD_CONTAINER = schema;
async function isolated() {
  const password = randomBytes(16).toString('hex');
  const pg = await docker.createContainer({Image:'postgres:17-alpine',Env:['POSTGRES_PASSWORD='+password],
    HostConfig:{PortBindings:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:''}]}}});
  try {
    await pg.start();
    const port = (await pg.inspect()).NetworkSettings.Ports['5432/tcp'][0].HostPort;
    Object.assign(process.env,{PGHOST:'127.0.0.1',PGPORT:port,PGDATABASE:'postgres',PGUSER:'postgres',PGPASSWORD:password});
    await suite();
  } finally { await pg.remove({force:true,v:true}); }
}

async function suite() {
  const { pool, migrate } = require('../dist/database/connection.js');
  const { check } = require('../dist/monitor.js');
  const { locked } = require('../dist/applications/lifecycle.js');
  const { ApplicationRegistry } = require('../dist/applications/registry.js');
  const registry = new ApplicationRegistry();
  const id = 'minicloud-sample';
  const read = () => registry.require(id);
  let child, container, base;
  async function freePort() {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    return port;
  }
  async function start() {
    const port = await freePort();
    base = 'http://127.0.0.1:' + port + '/api/apps/' + id;
    child = spawn(process.execPath, [require.resolve('../dist/server.js')], {
      env: { ...process.env, CONTROL_PLANE_PORT: String(port),
        METRICS_MEMORY_WARN_PCT:'1', METRICS_WARN_SAMPLES:'2' }, stdio: ['ignore','pipe','inherit']
    });
    for (let i=0; i<100; i++) {
      if (child.exitCode !== null) throw Error('Server exited');
      if (await fetch(base).then(r=>r.ok).catch(()=>false)) return;
      await wait(100);
    }
    throw Error('Startup timeout');
  }
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return;
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  async function api(action, settings) {
    const response = await fetch(base + '/' + action, { method: settings ? 'PATCH' : 'POST',
      headers: {'content-type':'application/json'}, body: JSON.stringify(settings) });
    const data = await response.json();
    assert.ok(response.ok, JSON.stringify(data));
    return data;
  }
  async function run() {
    await pool.query('CREATE SCHEMA ' + schema);
    try {
      assert.equal((await pool.query('SELECT current_schema() AS name')).rows[0].name, schema);
      await migrate();
      const published = String(await freePort());
      container = await docker.createContainer({ name: schema, Image:'node:22-bookworm-slim',
        Cmd:['node','-e', "require('http').createServer((q,r)=>{if(q.url!='/hang')r.end('ok')}).listen(3000)"],
        ExposedPorts:{'3000/tcp':{}}, HostConfig:{Memory:256*1024*1024,PortBindings:{'3000/tcp':[{HostIp:'127.0.0.1',HostPort:published}]}} });
      await container.start();
      const port = (await container.inspect()).NetworkSettings.Ports['3000/tcp'][0].HostPort;
      await pool.query("UPDATE applications SET host_port=$1,docker_image='node:22-bookworm-slim'", [port]);
      await start();
      await api('deploy');
      await api('monitoring', {autoRecovery:true,healthPath:'/ok'});
      await check(id);
      assert.equal((await read()).healthStatus,'starting');
      console.log('PASS startup grace, waiting for scheduled health checks');
      for(let i=0; i<50 && (await read()).healthStatus!=='healthy'; i++) await wait(1000);
      assert.equal((await read()).healthStatus,'healthy');
      const metrics = async()=> (await fetch(new URL('/api/metrics',base))).json();
      const warning = await metrics();
      assert.equal(warning.apps[0].latest.memoryWarning,true);
      assert.equal(warning.apps[0].health_status,'healthy');
      assert.equal(warning.history.attempts,0);
      console.log('PASS sustained memory warning leaves application healthy without triggering recovery');
      await api('monitoring',{healthPath:'/hang'});
      await stop();
      const before = Date.now();
      await check(id);
      assert.ok(Date.now()-before>=2900);
      assert.equal((await read()).healthStatus,'unhealthy');
      assert.equal((await read()).status,'running');
      console.log('PASS scheduled healthy check and unresponsive HTTP');
      await check(id);
      await check(id);
      assert.equal((await read()).restartCount,1);
      assert.equal((await registry.list())[0].recoveryEvents[0].reason,'unhealthy');
      await pool.query("UPDATE recovery_events SET attempted_at=attempted_at-interval '2 minutes'");
      await check(id,{getContainer(){throw Error('Docker offline')}});
      assert.equal((await read()).healthStatus,'unknown');
      assert.equal((await read()).consecutiveFailures,0);
      await container.kill();
      await check(id);
      await check(id);
      assert.equal((await read()).consecutiveFailures,2);
      await locked(id,()=>check(id));
      assert.equal((await read()).restartCount,1);
      await start();
      for(let i=0;i<50 && (await read()).restartCount<2;i++) await wait(100);
      assert.equal((await read()).restartCount,2);
      assert.ok((await container.inspect()).State.Running);
      assert.equal((await registry.list())[0].recoveryEvents[0].outcome,'restarted');
      assert.equal((await metrics()).history.attempts,2);
      console.log('PASS Docker outage, lock exclusion, crash, control-plane restart and recovery');
      await api('stop');
      await stop();
      await start();
      for(let i=0;i<4;i++) await check(id);
      assert.equal((await read()).desiredState,'stopped');
      assert.ok(!(await container.inspect()).State.Running);
      await api('deploy');
      await api('monitoring',{httpEnabled:false});
      await stop();
      console.log('PASS intentional stop persists across server restart');
      const cli = spawn(process.execPath, [require.resolve('../dist/index.js'),'stop'], {stdio:'inherit'});
      assert.equal((await once(cli,'exit'))[0],0);
      assert.equal((await read()).desiredState,'stopped');
      await pool.query("UPDATE applications SET desired_state='running'");
      const broken = {getContainer(){return {inspect:()=>container.inspect(),start:async()=>{throw Error('simulated start failure')}}}};
      await pool.query('DELETE FROM recovery_events');
      const triple = async()=>{for(let i=0;i<3;i++) await check(id,broken)};
      for(let i=1;i<=3;i++){
        await triple();
        await triple();
        assert.equal((await registry.list())[0].recoveryEvents.length,i);
        await pool.query("UPDATE recovery_events SET attempted_at=attempted_at-interval '130 seconds'");
      }
      await pool.query("UPDATE recovery_events SET attempted_at=attempted_at-interval '11 minutes'");
      await triple();
      assert.equal((await registry.list())[0].recoveryEvents.length,3);
      assert.equal((await read()).restartCount,2);
      console.log('PASS failed attempts, backoff and persistent cutoff');
    } finally {
      await stop();
      try { if(container) await container.remove({force:true}); }
      finally { await pool.query('DROP SCHEMA '+schema+' CASCADE'); }
    }
  }
  try {
    for (let i=0;i<60;i++) {
      if(await pool.query('SELECT 1').then(()=>true).catch(()=>false)) break;
      await wait(500);
    }
    await run();
  } finally { await pool.end(); }
}
isolated().catch(error=>{console.error(error);process.exitCode=1});
