const Docker = require('dockerode');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

module.exports = async function isolated(suite) {
  const docker = new Docker();
  const password = randomUUID();
  const pg = await docker.createContainer({Image:'postgres:17-alpine', Env:['POSTGRES_PASSWORD='+password],
    HostConfig:{PortBindings:{'5432/tcp':[{HostIp:'127.0.0.1',HostPort:''}]}}});
  let pool;
  try {
    await pg.start();
    const port = (await pg.inspect()).NetworkSettings.Ports['5432/tcp'][0].HostPort;
    Object.assign(process.env, {PGHOST:'127.0.0.1', PGPORT:port, PGDATABASE:'postgres', PGUSER:'postgres',
      PGPASSWORD:password, MINICLOUD_CONTAINER:'mc-test-'+randomUUID()});
    const db = require('../dist/database/connection.js');
    pool = db.pool;
    for(let i=0;i<60;i++){
      if(await pool.query('SELECT 1').then(()=>true).catch(()=>false)) break;
      await wait(500);
    }
    await db.migrate();
    await db.migrate();
    await suite(pool, docker);
  } finally {
    await pool?.end();
    await pg.remove({force:true,v:true});
  }
};
