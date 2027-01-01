// Optional browser integration test. No hardware, network or real credentials.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');
const DAQ = require('../host/record.js');
const local = (name) => path.resolve(__dirname, '..', name);
const fixture = fs.readFileSync(local('examples/bench-4ch.daq'));
const { r, bytes } = DAQ.unpack(fixture);
const errors = [];

async function screen(browser, width) {
  const page = await browser.newPage({
    viewport: { width, height: 920 },
    locale: width > 500 ? 'en-US' : 'zh-CN',
  });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  const fits = async () =>
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  const files = [];
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === 'file:') return route.continue();
    files.push(url.protocol);
    return route.abort();
  });
  await page.goto(pathToFileURL(local('host/analysis.html')).href);
  await page.waitForSelector('#peaks :first-child');
  assert.match(await page.innerText('#peaks'), /50\.03/);
  assert.match(await page.innerText('#skew'), /2315/);
  await fits();
  assert.equal(await page.locator('#cards button').count(), 4);
  for (const id of ['wave', 'freq']) {
    assert(
      await page.locator('#' + id).evaluate((el) => {
        const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
        // A real trace contributes non-transparent cyan/green pixels over the grid.
        let n = 0;
        for (let i = 0; i < data.length; i += 4)
          if (data[i + 1] > 180 && data[i] < 125 && data[i + 3] > 60) n++;
        return n > 50;
      }),
      `Missing trace on ${id}`,
    );
  }
  if (process.env.DAQ_PREVIEW && width === 1280) {
    const bounds = await page.locator('#trace .plot').boundingBox();
    await page.screenshot({
      path: process.env.DAQ_PREVIEW,
      clip: { x: 0, y: 0, width, height: Math.ceil(bounds.y + bounds.height + 8) },
    });
  }
  const lang = await page.locator('html').getAttribute('lang');
  await page.click('#lang');
  assert.notEqual(await page.locator('html').getAttribute('lang'), lang);
  await fits();
  await page.selectOption('#channel', '3');
  assert.match(await page.innerText('#axisF'), /AIN3/);
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#freqCSV')]);
  assert.match(fs.readFileSync(await download.path(), 'utf8'), /^channel,Hz,peak_V\r\nAIN3,/);
  // A user record should replace the demo, reset the trace and survive a round trip.
  const user = DAQ.unpack(fixture);
  user.r.boot = '0123456789abcdef';
  user.r.meta.run_id = 'round-trip';
  const packed = Buffer.from(DAQ.pack(user));
  await page.setInputFiles('#file', {
    name: 'round-trip.daq',
    mimeType: 'application/octet-stream',
    buffer: packed,
  });
  await page.waitForFunction(() => document.querySelector('#source').textContent === 'round-trip.daq');
  assert.equal(await page.inputValue('#zoom'), '1');
  assert.match(await page.innerText('#axisF'), /AIN0/);
  const [saved] = await Promise.all([page.waitForEvent('download'), page.click('#archive')]);
  assert.deepEqual(fs.readFileSync(await saved.path()), packed);
  const [raw] = await Promise.all([page.waitForEvent('download'), page.click('#csv')]);
  assert.equal(fs.readFileSync(await raw.path(), 'utf8').trim().split(/\r?\n/).length, 6449);
  const bad = Buffer.from(fixture);
  bad[bad.length - 1] ^= 1;
  await page.setInputFiles('#file', {
    name: 'corrupt.daq',
    mimeType: 'application/octet-stream',
    buffer: bad,
  });
  await page.waitForSelector('#analysis', { state: 'hidden' });
  assert.match(await page.innerText('#msg'), /CRC32/);
  assert(await page.isDisabled('#freqCSV'));
  await page.click('#example');
  await page.waitForSelector('#analysis');
  await page.goto(pathToFileURL(local('host/setup.html')).href);
  assert(await page.isDisabled('#connect'));
  await page.click('#lang');
  await page.check('#useLan');
  await page.waitForSelector('#lanFields');
  assert(await page.isDisabled('#save'));
  await fits();
  assert.deepEqual(files, []);
  await page.close();
}

async function board(browser) {
  const page = await browser.newPage({ viewport: { width: 375, height: 850 }, locale: 'zh-CN' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => errors.push(e.message));
  const key = 't'.repeat(26),
    calls = [];
  const base = {
    device: r.device,
    fw: r.fw,
    schema: r.schema,
    protocol: r.protocol,
    ok: true,
    boot: r.boot,
  };
  await page.route('**/*', async (route) => {
    const req = route.request(),
      u = new URL(req.url());
    assert.equal(u.origin, 'http://daq261.test');
    if (u.pathname === '/')
      return route.fulfill({ path: local('web/index.html'), contentType: 'text/html; charset=utf-8' });
    calls.push(u.pathname);
    assert.equal(req.headers()['x-token'], key);
    assert(!u.href.includes(key));
    assert.equal(req.method(), 'GET');
    if (u.pathname === '/api/status')
      return route.fulfill({
        json: { ...base, state: 'READY', wifi: { ip: '192.0.2.1' }, runs: 1, free_points: 500000 },
      });
    assert.equal(u.searchParams.get('boot'), r.boot);
    if (u.pathname === '/api/catalog')
      return route.fulfill({
        json: { ...base, entries: [{ id: 1, run_id: r.meta.run_id, n: r.n, active: false }] },
      });
    assert.equal(u.searchParams.get('id'), '1');
    if (u.pathname === '/api/run') return route.fulfill({ json: { ...r, id: 1 } });
    assert.equal(u.pathname, '/api/raw');
    assert.equal(u.searchParams.get('count'), String(r.n));
    return route.fulfill({
      body: Buffer.from(bytes),
      headers: { 'X-Frame-Offset': '0', 'X-Frame-Count': String(r.n) },
    });
  });
  await page.goto('http://daq261.test/');
  assert.deepEqual(calls, []);
  await page.fill('#token', key);
  await page.click('#connect');
  await page.click('#load');
  await page.waitForSelector('#wave');
  assert.match(await page.innerText('#caption'), /1612/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 375);
  assert.deepEqual(calls, [
    '/api/status',
    '/api/catalog',
    '/api/run',
    '/api/status',
    '/api/catalog',
    '/api/raw',
  ]);
  await page.click('#disconnect');
  assert.equal(await page.inputValue('#token'), '');
  assert(await page.isDisabled('#start'));
  await page.close();
}
(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/usr/bin/google-chrome',
    headless: true,
    args: ['--disable-background-networking', '--disable-gpu', '--disable-dev-shm-usage'],
  });
  try {
    for (const width of [1280, 375]) await screen(browser, width);
    await board(browser);
    assert.deepEqual(errors, []);
    console.log('PASS Chrome desktop, mobile, English and Chinese, plots, CSV, CRC, setup, mock board');
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
