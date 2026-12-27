const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { commitSha, sourceInput } = require('../dist/deployments/source.js');

test('exact checkout SHA and existing GitHub validation',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mc git version-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',dir,...args],{encoding:'utf8'}).trim();
  git('init','-b','main');
  await writeFile(join(dir,'version'),'1');
  git('add','version');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Version 1');
  assert.equal(await commitSha(dir),git('rev-parse','HEAD'));
  const app={repositoryUrl:'https://github.com/owner/project',name:'app',hostPort:8000,containerPort:3000};
  assert.throws(()=>sourceInput({...app,branch:'--config'}));
  assert.throws(()=>sourceInput({...app,repositoryUrl:'file:///tmp/test'}));
});
