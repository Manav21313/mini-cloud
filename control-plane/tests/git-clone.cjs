const assert = require('node:assert/strict');
const { test } = require('node:test');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { join, dirname } = require('node:path');
const { tmpdir } = require('node:os');

test('clone isolates Git config and preserves unrelated Git errors', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'minicloud git test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ private: false, visibility: 'public' }));
  let env;
  // source.ts promisifies execFile at import time.
  const childProcess = require('node:child_process');
  const original = childProcess.execFile;
  t.after(() => { childProcess.execFile = original; });
  childProcess.execFile = (file, args, options, done) => {
    env = options.env;
    done(Object.assign(new Error('clone failed'), { stderr: 'fatal: invalid config path\n' }));
  };
  const { clonePublicRepository } = require('../dist/deployments/source.js');
  const input = { repositoryUrl: 'https://github.com/owner/project', branch: 'main' };
  await assert.rejects(clonePublicRepository(input, directory), {
    message: 'Git clone failed: fatal: invalid config path'
  });
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  for (const path of [env.GIT_CONFIG_GLOBAL, env.GIT_CONFIG_SYSTEM]) {
    assert.equal(dirname(path), directory);
    assert.equal(await readFile(path, 'utf8'), '');
  }
});
