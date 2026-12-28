const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');

const directory = join(__dirname, '..', 'frontend', 'tests');
const files = readdirSync(directory).filter(name => name.endsWith('.test.mjs')).sort()
  .map(name => join(directory, name));
if (!files.length) {
  console.error('No frontend tests found.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
