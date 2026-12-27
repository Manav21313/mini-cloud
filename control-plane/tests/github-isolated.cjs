const isolated = require('./disposable-db.cjs');
process.env.SOURCE_TEST_PORT ||= '18310';
process.env.SOURCE_TEST_ISOLATED='1';
isolated(()=>require('./source-deployment.cjs')).catch(error=>{console.error(error);process.exitCode=1});
