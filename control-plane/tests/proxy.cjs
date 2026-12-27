const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { bind, close } = require('../dist/deployments/proxy.js');

test('switches per request, drains Blue, handles port conflicts and offline targets', async t=>{
  let finish;
  const blue=createServer((q,r)=>{ finish=()=>r.end('Blue') }).listen(0,'127.0.0.1');
  const green=createServer((q,r)=>r.end('Green '+q.url)).listen(0,'127.0.0.1');
  t.after(()=>{close('app');blue.close();green.close()});
  await Promise.all([once(blue,'listening'),once(green,'listening')]);
  const entry=await bind('app',0);
  const port=entry.server.address().port;
  const url='http://127.0.0.1:'+port;
  await assert.rejects(bind('conflict',port),{statusCode:409});
  assert.equal((await fetch(url)).status,503);
  const old=blue.address().port;
  entry.route(old);
  const started=once(blue,'request');
  const pending=fetch(url).then(r=>r.text());
  await started;
  entry.route(green.address().port);
  assert.equal(await (await fetch(url+'/test?q=1')).text(),'Green /test?q=1');
  assert.ok(entry.busy(old));
  finish();
  assert.equal(await pending,'Blue');
  assert.ok(!entry.busy(old));
  green.close();
  assert.equal((await fetch(url)).status,502);
});

test('WebSocket upgrades reach the selected backend',async t=>{
  const {createHash}=require('node:crypto');
  const backend=createServer().listen(0,'127.0.0.1');
  t.after(()=>{close('ws');backend.close()});
  backend.on('upgrade',(req,socket)=>{
    const key=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.on('error',()=>socket.destroy());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+key+'\r\n\r\n');
    socket.end(Buffer.from([0x81,2,79,75,0x88,0]));
  });
  await once(backend,'listening');
  const entry=await bind('ws',0);
  entry.route(backend.address().port);
  const socket=new WebSocket('ws://127.0.0.1:'+entry.server.address().port+'/ws');
  const [event]=await once(socket,'message',{signal:AbortSignal.timeout(3000)});
  assert.equal(event.data,'OK');
});
