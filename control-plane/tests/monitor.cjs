const assert = require('node:assert/strict');
const { test } = require('node:test');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { eligible, probe } = require('../dist/monitor.js');
const { validPath } = require('../dist/applications/lifecycle.js');

test('local paths only, no redirects or non-2xx success', async t => {
  for (const path of ['https://example.org','//example.org','/\\example.org','/../x','/%2f','/?x','/x#y','/\r\nHost: x','/a//b','/a/./b',null])
    assert.equal(validPath(path), false, String(path));
  const requests = [];
  const server = createServer((req,res)=>{
    requests.push(req.url);
    res.writeHead(req.url === '/ready' ? 204 : req.url === '/down' ? 503 : 302, {Location:'/ready'});
    res.end();
  }).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const port = server.address().port;
  assert.equal(await probe(port,'/redirect'),false);
  assert.equal(await probe(port,'/down'),false);
  assert.equal(await probe(port,'/ready'),true);
  assert.equal(await probe(port,'//outside'),false);
  assert.deepEqual(requests,['/redirect','/down','/ready']);
});

test('rolling limit applies even after a healthy check resets the streak',()=>{
  assert.ok(eligible(0,0,0));
  assert.ok(!eligible(1,1,59999));
  assert.ok(eligible(1,1,60000));
  assert.ok(!eligible(2,2,119999));
  assert.ok(eligible(2,2,120000));
  assert.ok(!eligible(0,3,599999));
  assert.ok(!eligible(3,0,Infinity));
});

test('dashboard polling refreshes health independently of settings',async()=>{
  const html = readFileSync(require.resolve('../public/index.html'),'utf8');
  const app = {id:'one',name:'Test',healthStatus:'starting',healthPath:'/ready',autoRecovery:true,
    httpEnabled:true, status:'running',restartCount:0};
  let refresh;
  const health = {};
  const element = {addEventListener(){},querySelectorAll:()=>[{dataset:{id:'one'},querySelector:()=>health}]};
  const context = {document:{querySelector:()=>element}, setTimeout:fn=>{refresh=fn},
    fetch:async()=>({ok:true,json:async()=>[app]})};
  await vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1]+'\nloadApps()',context);
  assert.match(element.innerHTML,/Auto-recovery/);
  assert.match(element.innerHTML,/starting/);
  app.healthStatus='healthy';
  app.recoveryEvents=[{reason:'crashed',outcome:'restarted'}];
  await refresh();
  assert.match(health.innerHTML,/healthy/);
  assert.match(health.innerHTML,/restarted/);
  assert.match(element.innerHTML,/starting/);
});
