const assert = require('node:assert/strict');
const { test } = require('node:test');
const isolated = require('./disposable-db.cjs');

test('migration preserves direct apps, enforces version and active uniqueness and cascades', () =>
  isolated(async pool=>{
    const app = (await pool.query('SELECT * FROM applications')).rows[0];
    assert.equal(app.proxied,false);
    assert.equal(app.active_version,null);
    const insert = (v,status)=>pool.query('INSERT INTO deployments(id,application_id,version,status) VALUES(gen_random_uuid(),$1,$2,$3)',[app.id,v,status]);
    await insert(1,'active');
    await assert.rejects(insert(1,'failed'),{code:'23505'});
    await assert.rejects(insert(2,'active'),{code:'23505'});
    await insert(2,'building');
    await assert.rejects(insert(3,'checking'),{code:'23505'});
    await pool.query('DELETE FROM applications WHERE id=$1',[app.id]);
    assert.equal((await pool.query('SELECT * FROM deployments')).rowCount,0);
  }));
