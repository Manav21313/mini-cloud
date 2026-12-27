const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { setTimeout: wait } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const isolated = require('./disposable-db.cjs');
const stop = require('./stop-server.cjs');

async function freePort(){
  const socket=createServer().listen(0,'127.0.0.1');
  await once(socket,'listening');
  const port=socket.address().port;
  await new Promise(resolve=>socket.close(resolve));
  return port;
}

async function until(check,ms=20000){
  const end=Date.now()+ms;
  do {
    if(await check())return;
    await wait(150);
  } while(Date.now()<end);
  throw Error('Timed out waiting for '+check);
}

async function measure(label,url,work,allowed){
  const samples=[];
  const start=performance.now();
  const send=async()=>{
    const at=performance.now();
    let body;
    try {
      const r=await fetch(url,{signal:AbortSignal.timeout(2500)});
      if(r.ok)body=await r.text();
    } catch {}
    samples.push({at,ms:performance.now()-at,body,ok:allowed.includes(body)});
  };
  const pending=[send()];
  const timer=setInterval(()=>pending.push(send()),50);
  let duration;
  try {
    await work();
    duration=performance.now()-start;
  } finally {clearInterval(timer);await Promise.all(pending);}
  await send();
  let interruption=0;
  samples.sort((a,b)=>a.at-b.at);
  let first;
  for(const s of samples){
    if(!s.ok) first??=s.at;
    else if(first!=null){interruption+=s.at-first;first=undefined;}
  }
  const latency=samples.map(s=>s.ms).sort((a,b)=>a-b);
  const failed=samples.filter(s=>!s.ok).length;
  console.log(label,{total:samples.length,successful:samples.length-failed,failed,
    durationMs:Math.round(duration),meanMs:+(latency.reduce((a,b)=>a+b)/latency.length).toFixed(2),
    p95Ms:+latency[Math.ceil(latency.length*.95)-1].toFixed(2),
    observedInterruptionMs:first==null?Math.round(interruption):'ongoing',
    versions:[...new Set(samples.map(s=>s.body))]});
  assert.equal(failed,0);
}

test('stateless HTTP deployments under continuous traffic',()=>isolated(async(pool,docker)=>{
  const dir=await mkdtemp(join(tmpdir(),'mc-rollout-'));
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
  const port=await freePort(), hostPort=await freePort();
  const base='http://127.0.0.1:'+port;
  const url='http://127.0.0.1:'+hostPort;
  const name='demo-'+randomUUID();
  let child,path,browser;
  const created=new Set();
  async function api(route,method='GET',body,expected=200){
    const r=await fetch(base+route,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const value=await r.json();
    assert.equal(r.status,expected,JSON.stringify(value));
    return value;
  }
  const history=()=>api(path+'/deployments');
  const active=async()=> (await api(path)).activeVersion;
  const read=async()=> (await fetch(url)).text();
  async function start(){
    child=spawn(process.execPath,['-r',require.resolve('./fixture-source.cjs'),require.resolve('../dist/server.js')],{
      stdio:['ignore','pipe','inherit'],env:{...process.env,FIXTURE_REPO:dir,CONTROL_PLANE_PORT:String(port),
        DEPLOY_GRACE_SECONDS:'1',DEPLOY_TIMEOUT_SECONDS:'7',DEPLOY_STABILIZATION_SECONDS:'8',DEPLOY_DRAIN_SECONDS:'3',DEPLOY_RETAIN:'2'}});
    await until(async()=>{if(child.exitCode!=null)throw Error('Server exited');return fetch(base).then(r=>r.ok).catch(()=>false)});
  }
  async function revision(n){
    const code = `const start=Date.now();
      require('http').createServer((q,r)=>{
        if(q.url==='/ready' && (${n}===3 || (${n}===4 && Date.now()-start>4800)))r.statusCode=503;
        r.end('Version ${n}');
      }).listen(3000,'0.0.0.0');`;
    await writeFile(join(dir,'server.js'),code);
    git('add','.');
    git('-c','user.name=Fixture','-c','user.email=test@example.invalid','commit','-qm','v'+n);
    return git('rev-parse','HEAD');
  }
  try {
    git('init','-b','main');
    git('config','core.autocrlf','false');
    await writeFile(join(dir,'Dockerfile'),'FROM node:22-bookworm-slim\nCOPY server.js /server.js\nUSER node\nCMD ["node","/server.js"]\n');
    const sha=await revision(1);
    await start();
    const initial=await api('/api/deploy/github','POST',{name,repositoryUrl:'https://github.com/fixture/app',
      hostPort,containerPort:3000,healthPath:'/ready'},201);
    path='/api/apps/'+initial.application.id;
    assert.equal(await read(),'Version 1');
    const [first]=await history();
    assert.equal(first.commit_sha,sha);
    assert.match(first.image_id,/^sha256:/);
    assert.equal(first.version,1);
    assert.notEqual(first.backend_port,hostPort);
    const v2=await revision(2);
    await measure('Redeploy v2',url,async()=>{
      const result=api(path+'/redeploy','POST');
      await wait(250);
      await api(path+'/redeploy','POST',undefined,409);
      await result;
    },['Version 1','Version 2']);
    assert.equal(await read(),'Version 2');
    assert.equal((await history())[0].commit_sha,v2);
    await until(async()=>!(await history())[0].stabilize_until);
    await until(async()=>!(await history()).find(d=>d.version===1).cleanup_pending);
    await assert.rejects(docker.getContainer(first.container_id).inspect(),{statusCode:404});
    await revision(3);
    await measure('Reject v3',url,()=>api(path+'/redeploy','POST',undefined,422),['Version 2']);
    const [failed]=await history();
    assert.equal(failed.status,'failed');
    assert.match(failed.failure_reason,/readiness/);
    await assert.rejects(docker.getContainer(failed.container_id).inspect(),{statusCode:404});
    await api(path+'/rollback','POST',{version:3},409);
    assert.equal(await active(),2);
    await measure('Manual rollback',url,()=>api(path+'/rollback','POST',{version:1}),['Version 1','Version 2']);
    assert.equal(await read(),'Version 1');
    if(process.env.METRICS_BROWSER){
      const {chromium}=require('playwright-core');
      browser=await chromium.launch({executablePath:process.env.METRICS_BROWSER});
      const page=await browser.newPage();
      page.setDefaultTimeout(6000);
      await page.goto(base);
      const card=page.locator('article').filter({hasText:name});
      await card.locator('.history > summary').click();
      await card.getByText('Roll back to v2').waitFor();
      await card.locator('[data-log="3"] > summary').click();
      assert.match(await card.locator('[data-log="3"] pre').innerText(),/readiness/);
      page.once('dialog',dialog=>dialog.dismiss());
      await card.getByText('Roll back to v2').click();
      assert.equal(await active(),1);
      console.log('PASS browser history, failure logs and rollback cancellation');
      await browser.close();
    }
    await revision(4);
    await measure('v4 and automatic rollback',url,async()=>{
      await api(path+'/redeploy','POST');
      assert.equal(await read(),'Version 4');
      await until(async()=>await active()===1);
    },['Version 1','Version 4']);
    assert.equal(await read(),'Version 1');
    assert.match((await history())[0].failure_reason,/Automatic rollback/);
    await until(async()=> (await history()).find(d=>d.version===2).status==='expired');
    const expired=(await history()).find(d=>d.version===2);
    await assert.rejects(docker.getImage('minicloud-source:'+expired.id).inspect(),{statusCode:404});
    console.log('History', (await history()).map(d=>[d.version,d.status,d.duration_ms]));
    await stop(child);
    await start();
    assert.equal(await read(),'Version 1');
    assert.equal((await history()).length,4);
    await api(path+'/monitoring','PATCH',{autoRecovery:true});
    const current=(await api(path)).managedId;
    await docker.getContainer(current).kill();
    await until(async()=> (await api(path)).restartCount===1,45000);
    await until(()=>read().then(v=>v==='Version 1').catch(()=>false));
    await until(async()=> (await api('/api/metrics')).apps.some(a=>a.latest?.container_id===current));
    console.log('PASS restored route, history, crash recovery and active resource metrics');
    await revision(5);
    const interrupted=api(path+'/redeploy','POST').catch(()=>undefined);
    await until(async()=> (await history())[0].status==='checking');
    const candidate=(await history())[0];
    const gone=once(child,'exit');
    child.kill('SIGKILL');
    await gone;
    await interrupted;
    await start();
    assert.equal(await read(),'Version 1');
    assert.match((await history())[0].failure_reason,/Interrupted/);
    await assert.rejects(docker.getContainer(candidate.container_id).inspect(),{statusCode:404});
    console.log('PASS interrupted candidate reconciled');
    await pool.query("ALTER TABLE applications ADD CONSTRAINT simulate_failure CHECK (active_version IS DISTINCT FROM 6)");
    const activation=await api(path+'/redeploy','POST',undefined,500);
    assert.match(activation.error,/simulate_failure/);
    assert.equal(await active(),1);
    assert.equal(await read(),'Version 1');
    assert.equal((await history())[0].status,'failed');
    assert.equal((await history()).find(d=>d.version===1).status,'active');
    await pool.query("ALTER TABLE applications DROP CONSTRAINT simulate_failure");
    console.log('PASS failed SQL activation preserved old route and status');
    await api(path+'/stop','POST');
    assert.equal((await fetch(url)).status,503);
    await api(path+'/restart','POST');
    await until(()=>read().then(v=>v==='Version 1').catch(()=>false));
    for(const d of await history())created.add(d.id);
    await api(path,'DELETE');
    assert.equal((await pool.query('SELECT * FROM deployments')).rowCount,0);
  } finally {
    await browser?.close();
    if(child)await stop(child);
    const {rows}=await pool.query('SELECT id FROM deployments');
    for(const {id} of rows){
      created.add(id);
      const containers=await docker.listContainers({all:true,filters:{label:['minicloud.deployment='+id]}});
      for(const c of containers)await docker.getContainer(c.Id).remove({force:true,v:true});
    }
    await rm(dir,{recursive:true,force:true});
    for(const id of created){
      const ref=docker.getImage('minicloud-source:'+id);
      const info=await ref.inspect().catch(error=>{if(error.statusCode!==404)throw error});
      if(info?.Config.Labels?.['minicloud.deployment']===id)await ref.remove({noprune:true});
    }
  }
}));
