// Loaded only by the disposable test server. Production has no local Git endpoint.
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const source = require('../dist/deployments/source.js');
source.SourceDeployer = class extends source.SourceDeployer {
  constructor(registry) {
    super(registry,undefined, async (input,dir)=>{
      const checkout=join(dir,'repository');
      execFileSync('git',['clone','-q','--no-local','--branch',input.branch,'--',process.env.FIXTURE_REPO,checkout]);
      return checkout;
    });
  }
};
