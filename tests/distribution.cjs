// Fast checks on a source checkout or extracted release, without Git or a board.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const text = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const sample = fs.readFileSync(path.join(root, 'examples/bench-4ch.daq'));
assert.equal(
  createHash('sha256').update(sample).digest('hex'),
  '8c19269c1732f087538c9ce6f04fa72f148924afb0284025b074443aec88c89d',
);
for (const file of ['host/analysis.html', 'host/setup.html', 'web/index.html']) {
  const page = text(file);
  assert(page.startsWith('<!doctype html>'));
  assert(page.includes(text('LICENSE').trim()));
  assert(!/<script[^>]+src\s*=|<link[^>]+https?:|<iframe\b/i.test(page));
  assert(page.includes("default-src 'none'"));
  if (file !== 'web/index.html')
    assert(!/\bfetch\(|\bXMLHttpRequest\b|\bWebSocket\b|\bsendBeacon\b/.test(page));
  else assert(!page.includes('exampleB64') && !page.includes('Spectrum.analyze'));
}
let links = 0;
for (const folder of ['.', 'docs']) {
  for (const name of fs.readdirSync(path.join(root, folder)).filter((f) => f.endsWith('.md'))) {
    const file = path.join(folder, name);
    for (const [, url] of text(file).matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^[a-z]+:\/\//i.test(url)) continue;
      const [rel, anchor] = url.split('#');
      const dest = rel ? path.join(folder, decodeURIComponent(rel)) : file;
      assert(
        !path.isAbsolute(rel) && !dest.startsWith('..') && fs.existsSync(path.join(root, dest)),
        `Broken link ${url} in ${file}`,
      );
      if (anchor && dest.endsWith('.md')) {
        const slugs = Array.from(text(dest).matchAll(/^#+ (.+)$/gm), (m) =>
          m[1]
            .toLowerCase()
            .replace(/[^\p{L}\p{N}_ -]/gu, '')
            .replaceAll(' ', '-'),
        );
        assert(slugs.includes(decodeURIComponent(anchor)), `Unknown anchor ${url} in ${file}`);
      }
      links++;
    }
  }
}
console.log(`PASS sample SHA-256, standalone HTML, host-only analysis and ${links} documentation links`);
