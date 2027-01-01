// Stage an explicit set of public downloads. No network, Git or board access.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const text = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const version = text('src/main.cpp').match(
  /^constexpr char FW\[\] = "(\d+\.\d+\.\d+(?:-rc\.\d+)?)";$/m,
)?.[1];
assert(version, 'Check firmware version in src/main.cpp');
const tag = `v${version}`;
assert(text('CHANGELOG.md').includes(`## ${version} · `), 'Missing changelog entry');
for (const readme of ['README.md', 'README.zh-CN.md']) {
  const doc = text(readme);
  for (const name of ['analysis.html', 'setup.html'])
    assert(doc.includes(`/releases/download/${tag}/${name})`), `Check ${name} link in ${readme}`);
}

const options = { cwd: root, stdio: 'inherit', env: { ...process.env, DAQ_OUT: '' } };
execFileSync(process.execPath, ['tools/build.cjs', '--check'], options);
execFileSync(process.execPath, ['tests/distribution.cjs'], options);
const sources = ['host/analysis.html', 'host/setup.html', 'examples/bench-4ch.daq'];
const dist = path.join(root, 'dist');
const out = path.join(dist, tag);
fs.mkdirSync(dist, { recursive: true });
assert(fs.lstatSync(dist).isDirectory(), 'Expected a local dist directory');
fs.mkdirSync(out); // Refuse to mix a new release with old files.
const sums = [];
for (const source of sources) {
  const file = path.join(root, source);
  assert(fs.lstatSync(file).isFile(), `Expected a regular file at ${source}`);
  const name = path.basename(file);
  const bytes = fs.readFileSync(file);
  fs.writeFileSync(path.join(out, name), bytes, { flag: 'wx' });
  sums.push(`${createHash('sha256').update(bytes).digest('hex')}  ${name}\n`);
}
fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join(''), { flag: 'wx' });
console.log(`Staged ${sources.length} downloads and SHA256SUMS in dist/${tag}`);
