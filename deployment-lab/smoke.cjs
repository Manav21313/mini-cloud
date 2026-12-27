// No Git writes. Exercise the compiled MiniCloud rollout modules directly with local Docker builds.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { cp, mkdtemp, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');
const isolated = require('../control-plane/tests/disposable-db.cjs');
const watch = require('./verify.cjs');

async function run(pool,docker) {
  const { ApplicationRegistry } = require('../control-plane/dist/applications/registry.js');
  const { locked } = require('../control-plane/dist/applications/lifecycle.js');
  const { begin, fail, history } = require('../control-plane/dist/deployments/history.js');
  const { bind, close } = require('../control-plane/dist/deployments/proxy.js');
  const { launch, activate, removeOwned, tag } = require('../control-plane/dist/deployments/rollout.js');
  const { Reconciler } = require('../control-plane/dist/deployments/reconcile.js');
  const { stabilize, timeout, grace } = require('../control-plane/dist/deployments/settings.js');
  const registry = new ApplicationRegistry();
  const reconciler = new Reconciler();
  const id = randomUUID(), name = 'lab-'+id;
  const dir = await mkdtemp(join(tmpdir(),'mc-v08-build-'));
  const url = 'http://127.0.0.1:3020';
  let stop;
  const current = () => registry.require(id);
  async function until(check, budget) {
    const end = Date.now()+budget;
    while (Date.now()<end) {
      if (await check()) return;
      await wait(250);
    }
    throw Error('Timed out waiting for '+check);
  }

  async function deploy(number) {
    return locked(id,async db=>{
      const app = await registry.require(id,db);
      const d = await begin(db,app);
      assert.equal(d.version,number);
      try {
        execFileSync(process.execPath,[join(dir,'select.cjs'),String(number)]);
        const stream = await docker.buildImage({context:dir,src:['Dockerfile','scenario.json','server.cjs']},
          {t:tag(d),labels:{'minicloud.deployment':d.id},rm:true,forcerm:true});
        await new Promise((resolve,reject)=>docker.modem.followProgress(stream,error=>error?reject(error):resolve()));
        d.image_id = (await docker.getImage(tag(d)).inspect()).Id;
        await db.query("UPDATE deployments SET status='starting', image_id=$2 WHERE id=$1",[d.id,d.image_id]);
        await launch(db,app,d);
        await activate(db,app,d);
      } catch (error) {
        await fail(db,d.id,error.message,true);
        throw error;
      }
    });
  }
  async function check(number) {
    assert.equal((await current()).activeVersion,number);
    const home = await fetch(url);
    assert.equal(home.status,200);
    assert.equal(await home.text(),'MiniCloud Version '+number);
    assert.equal((await fetch(url+'/health')).status,200);
  }
  try {
    console.log('MiniCloud settings (ms)',{grace,timeout,stabilize});
    await cp(join(__dirname,'app'),dir,{recursive:true});
    await bind(id,3020);
    const db = await pool.connect();
    try {
      await registry.insert({name,image:name,containerName:name,containerPort:3000,hostPort:3020},db,
        {id,repositoryUrl:'https://github.com/fixture/local-lab',branch:'main',healthPath:'/health',status:'building'});
    } finally {db.release();}
    await deploy(1);
    await check(1);
    assert.equal((await fetch(url+'/test/fail',{method:'POST',headers:{'X-Lab-Action':'fail-v4'}})).status,404);
    await reconciler.start();
    stop=watch();
    await wait(1100);
    await deploy(2);
    await check(2);
    console.log('Version 2 active. Waiting for real stabilization.');
    await until(async()=>!(await history(id))[0].stabilize_until,stabilize+10000);
    await assert.rejects(deploy(3),/Timed out waiting for three consecutive/);
    await check(2);
    const broken=(await history(id))[0];
    assert.equal(broken.status,'failed');
    assert.equal(broken.activated_at,null);
    console.log('Version 3 failed readiness. Version 2 stayed active.');
    await deploy(4);
    await check(4);
    assert.match(await (await fetch(url+'/test')).text(),/Make \/health return 503/);
    await wait(1500);
    assert.ok((await history(id))[0].stabilize_until > new Date());
    assert.equal((await fetch(url+'/test/fail',{method:'POST',headers:{'X-Lab-Action':'fail-v4'}})).status,200);
    assert.equal((await fetch(url+'/health')).status,503);
    await until(async()=> (await current()).activeVersion===2,stabilize+5000);
    await check(2);
    const last=(await history(id))[0];
    assert.equal(last.status,'rolled_back');
    assert.match(last.failure_reason,/Automatic rollback/);
    console.log(last.failure_reason);
    await wait(1200);
    const summary=await stop();
    stop=undefined;
    assert.equal(summary.failed,0);
    assert.equal(summary.observedSequence,true);
  } finally {
    if(stop) await stop();
    await reconciler.stop();
    close(id);
    for (const deployment of await history(id)) await removeOwned(deployment,true);
    await rm(dir,{recursive:true,force:true});
  }
}

isolated(run).catch(error=>{console.error(error);process.exitCode=1});
