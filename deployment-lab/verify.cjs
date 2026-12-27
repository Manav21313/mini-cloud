const { appendFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');

const paths = { all: [1,2,4,2], 1:[1], 2:[1,2], 3:[2], 4:[2,4,2] };
const titles = ['MiniCloud Version 1','MiniCloud Version 2','MiniCloud Broken Version 3','MiniCloud Version 4'];

function watch(scenario = 'all', port = 3020) {
  if (!Object.hasOwn(paths,scenario) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw Error('Usage: node verify.cjs [all|1|2|3|4] [port]');
  const expected = paths[scenario];
  const url = 'http://127.0.0.1:' + port + '/';
  const folder = join(__dirname, 'results');
  mkdirSync(folder,{recursive:true});
  const file = join(folder, new Date().toISOString().replace(/:/g,'-') + '-' + scenario + '.jsonl');
  const totals = { total:0, successful:0, failed:0, unexpected:0, versionsSeen:[] };
  const finished = new Map();
  let index = -1, issued = 0;
  console.log('Watching',url,'every 500 ms. Expected order',expected.join(' → '));
  console.log('Logging to', file);
  function record(data) {
    appendFileSync(file, JSON.stringify(data)+'\n');
  }
  function flush() {
    // Record in request order even when a slow response arrives late.
    while(finished.has(totals.total + 1)) {
      const row = finished.get(++totals.total);
      finished.delete(row.request);
      const goodResponse = row.status === 200 && !row.error;
      const next = index + 1 < expected.length && row.version === expected[index+1];
      const allowed = next || (index >= 0 && row.version === expected[index]);
      row.unexpected = row.status !== null && !allowed;
      if (row.unexpected) totals.unexpected++;
      row.success = goodResponse && allowed;
      if (row.success) {
        totals.successful++;
        if (next) index++;
      } else totals.failed++;
      if (row.version && totals.versionsSeen.at(-1) !== row.version) totals.versionsSeen.push(row.version);
      record(row);
      console.log(row.timestamp, row.status ?? 'ERROR', row.responseMs+'ms',row.identifier || row.error || 'unknown',
        row.unexpected ? 'UNEXPECTED VERSION' : row.success ? 'OK' : 'FAILED',
        '·',totals.successful,'successful,',totals.failed,'failed,',totals.unexpected,'unexpected');
    }
  }
  async function sample() {
    const row = { url, request:++issued, timestamp:new Date().toISOString(), status:null, version:null, identifier:null };
    const start = performance.now();
    try {
      const response = await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(2500)});
      row.status = response.status;
      const text = (await response.text()).trim();
      row.identifier = text.slice(0,100);
      row.version = titles.indexOf(text)+1 || null;
    } catch (error) { row.error = error.cause?.code || error.message; }
    row.responseMs = Number((performance.now()-start).toFixed(2));
    finished.set(row.request,row);
    flush();
  }
  const pending = new Set();
  function tick() {
    const job = sample().finally(()=>pending.delete(job));
    pending.add(job);
  }
  tick();
  const timer = setInterval(tick,500);
  return async () => {
    clearInterval(timer);
    await Promise.all(pending);
    const summary = { url, ...totals, scenario, expected, observedSequence:index===expected.length-1 };
    record({summary});
    console.log('Summary',summary);
    return summary;
  };
}

module.exports = watch;
if (require.main === module) {
  const stop = watch(process.argv[2], Number(process.argv[3] || 3020));
  console.log('Press Ctrl+C once to finish and save totals.');
  process.once('SIGINT', async () => {
    const result = await stop();
    if (result.failed || !result.observedSequence) process.exitCode=1;
  });
}
