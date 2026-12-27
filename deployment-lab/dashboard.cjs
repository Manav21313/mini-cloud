// Local-only dashboard, using MiniCloud's existing test-only Git checkout adapter.
const { execFileSync, spawn } = require('node:child_process');
const { mkdtemp, cp } = require('node:fs/promises');
const { once } = require('node:events');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createServer } = require('node:net');
const isolated = require('../control-plane/tests/disposable-db.cjs');

async function run() {
  const server = require.resolve('../control-plane/dist/server.js');
  const fixture = require.resolve('../control-plane/tests/fixture-source.cjs');
  const port = 18088;
  for (const number of [port,3020]) {
    const probe = createServer().listen(number,'127.0.0.1');
    await once(probe,'listening');
    await new Promise(resolve=>probe.close(resolve));
  }
  const repo = await mkdtemp(join(tmpdir(),'minicloud-v08-lab-'));
  await cp(join(__dirname,'app'),repo,{recursive:true});
  execFileSync('git',['init','-q','-b','main',repo]);
  console.log('Fresh local test repository. In a second terminal run:');
  console.log('cd "'+repo+'"');
  console.log('git add Dockerfile .dockerignore server.cjs scenario.json select.cjs');
  console.log('git -c user.name=Lab -c user.email=lab@example.invalid commit -m v1');
  console.log('Only you can create the commits. No remote is configured.');
  await isolated(async () => {
    const child = spawn(process.execPath,['-r',fixture,server],{
      env:{...process.env,FIXTURE_REPO:repo,CONTROL_PLANE_PORT:String(port)},
      stdio:'inherit'
    });
    console.log('Use only http://127.0.0.1:18088 for this test. All GitHub URLs here use the temporary local repository.');
    console.log('Delete only the lab app in this dashboard before pressing Ctrl+C here.');
    const stop = () => { if (!child.killed) child.kill('SIGTERM'); };
    process.once('SIGINT',stop);
    process.once('SIGTERM',stop);
    const [code] = await once(child,'exit');
    process.off('SIGINT',stop);
    process.off('SIGTERM',stop);
    if (code) throw Error('Lab dashboard exited with code '+code);
  });
}

run().catch(error=>{ console.error(error.message); process.exitCode=1; });
