const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

const version = Number(process.argv[2]);
const mode = [null, 'healthy', 'healthy', 'broken', 'switchable'][version];
if (!mode) throw Error('Usage: node select.cjs 1|2|3|4');
writeFileSync(join(__dirname, 'scenario.json'), JSON.stringify({ version, mode }) + '\n');
console.log('Selected version', version, mode, 'in scenario.json. No Git changes were staged or committed.');
