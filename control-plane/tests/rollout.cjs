const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const { backend, ready, rollback, runtime } = require('../dist/deployments/rollout.js');

test('readiness requires three consecutive successes and enforces a deadline', async()=>{
  const answers=[true,true,false,true,true,true];
  await ready(async()=>answers.shift(),Date.now()+5000,async()=>{});
  assert.equal(answers.length,0);
  await assert.rejects(ready(async()=>true,Date.now()-1,async()=>{}),{statusCode:422});
});

test('only verified active bindings are routable',()=>{
  const d={id:'version',image_id:'image',container_id:'id'};
  const app={id:'app',containerPort:80};
  const binding={HostIp:'127.0.0.1',HostPort:'4567'};
  const details={Id:'id',Image:'image',Config:{Labels:{'minicloud.application':'app','minicloud.deployment':'version'}},
    State:{Status:'running'},NetworkSettings:{Ports:{'80/tcp':[binding]}}};
  assert.equal(backend(details,app,d),4567);
  binding.HostIp='0.0.0.0';
  assert.equal(backend(details,app,d),undefined);
  assert.throws(()=>backend({...details,Id:'other'},app,d));
  assert.throws(()=>backend({...details,Image:'other'},app,d));
});

test('unhealthy rollback target is logged without committing a route change',async t=>{
  const {createServer}=require('node:http');
  const {once}=require('node:events');
  const server=createServer((q,r)=>r.writeHead(503).end()).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const target={id:'previous',status:'retired',image_id:'image',container_id:'old'};
  const statements=[];
  const db={query:async(sql,params)=>{
    statements.push({sql,params});
    return {rows:[target]};
  }};
  t.mock.method(runtime,'getContainer',()=>({inspect:async()=>({
    Id:'old',Image:'image',State:{Status:'running'},
    Config:{Labels:{'minicloud.application':'app','minicloud.deployment':'previous'}},
    NetworkSettings:{Ports:{'80/tcp':[{HostIp:'127.0.0.1',HostPort:String(server.address().port)}]}}
  })}));
  await assert.rejects(rollback(db,{id:'app',containerPort:80,healthPath:'/ready'},1,true),/unhealthy/);
  assert.equal(statements.length,2);
  assert.match(statements[1].sql,/SET logs/);
  assert.match(statements[1].params[1],/Automatic rollback.*failed/);
});

test('history escapes logs, offers retained versions only and confirms rollback',async()=>{
  const html=readFileSync(require.resolve('../public/index.html'),'utf8');
  let click,confirmed=false,posts=0;
  const element={addEventListener(name,fn){if(name==='click')click=fn}};
  const row={version:1,status:'retired',created_at:new Date(),logs:'<script>bad()</script>',failure_reason:'<b>failure</b>'};
  const ctx={document:{querySelector:()=>element},rows:[row],confirm:()=>{confirmed=true;return false},
    fetch:async(url,options)=>{if(options?.method==='POST')posts++;return {ok:true,json:async()=>[]}}};
  const output=await vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1]+'\ndeploymentRows(rows,true)',ctx);
  assert.match(output,/Roll back to v1/);
  assert.doesNotMatch(output,/<script>|<b>/);
  for(const status of ['active','expired','failed','cloning']){
    row.status=status;
    assert.doesNotMatch(vm.runInNewContext('deploymentRows(rows,true)',ctx),/Roll back/);
  }
  await click({target:{closest:()=>({dataset:{action:'rollback',version:'1'},hasAttribute:()=>false,closest:()=>({dataset:{id:'app'}})})}});
  assert.equal(confirmed,true);
  assert.equal(posts,0);
});
