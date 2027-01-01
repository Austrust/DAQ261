// Exercise the actual generated scripts with a minimal DOM and fake HTTP.
// The canvas is a no-op here. Use a real browser to inspect rendering.
const assert = require('node:assert/strict'),
  vm = require('node:vm'),
  fs = require('node:fs'),
  path = require('node:path');
const DAQ = require('../host/record.js');
const root = path.join(__dirname, '..'),
  output = process.env.DAQ_OUT || root;
const fixture = fs.readFileSync(path.join(root, 'examples/bench-4ch.daq')),
  { r, bytes } = DAQ.unpack(fixture);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const event = { preventDefault() {} };
function page(name, fetch, language = 'en') {
  const html = fs.readFileSync(path.join(output, name), 'utf8'),
    scripts = html.split('<script>')[1].split('</script>')[0];
  const saved = [],
    listeners = {},
    elements = {};
  class Element {
    constructor() {
      Object.assign(this, {
        value: '',
        children: [],
        style: { setProperty() {} },
        clientWidth: 680,
        clientHeight: 260,
      });
    }
    get textContent() {
      return this.children.map((child) => child.textContent).join('');
    }
    set textContent(v) {
      this.children = [{ textContent: String(v) }];
    }
    replaceChildren() {
      this.children = [];
      this.value = '';
    }
    add(o) {
      if (!this.children.length) this.value = String(o.value);
      this.children.push(o);
    }
    appendChild(x) {
      this.children.push(x);
    }
    setAttribute(k, v) {
      this[k] = v;
    }
    checkValidity() {
      return true;
    }
    getContext() {
      return new Proxy({}, { get: () => () => {} });
    }
    click() {
      saved.push({ name: this.download, blob: this.href });
    }
  }
  for (const [, id] of html.matchAll(/\bid="(\w+)"/g)) {
    assert(!elements[id], `duplicate id ${id}`);
    elements[id] = new Element();
  }
  // Keep the fake select/input defaults explicit. Verify them in the browser too.
  const defaults = {
    p0: 'AIN0,AIN1',
    p1: 'AIN2,AIN3',
    sps: '1000',
    unit: 'seconds',
    amount: '5',
    scale: 'ac',
    zoom: '1',
    pan: '0',
    trend: 'linear',
    vertical: 'linear',
  };
  for (const [id, value] of Object.entries(defaults)) if (elements[id]) elements[id].value = value;
  const labels = Array.from(html.matchAll(/data-zh="([^"]+)">([^<]+)</g), ([, zh, textContent]) => ({
    dataset: { zh },
    textContent,
  }));
  const context = {
    fetch,
    console,
    AbortController,
    Blob,
    TextEncoder,
    TextDecoder,
    atob,
    Uint8Array,
    Uint32Array,
    Float64Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    navigator: { language },
    URL: { createObjectURL: (x) => x, revokeObjectURL() {} },
    Option: class {
      constructor(text, value) {
        Object.assign(this, { text, value });
      }
    },
    setTimeout: (fn, ms) => {
      if (ms <= 500) queueMicrotask(fn);
    },
    clearTimeout() {},
    window: { addEventListener: (k, fn) => (listeners[k] = fn) },
    document: {
      documentElement: {},
      getElementById: (id) => elements[id],
      createElement: () => new Element(),
      querySelectorAll: () => labels,
      createTextNode: (textContent) => ({ textContent }),
    },
  };
  vm.runInNewContext(scripts, context, { filename: name });
  return { e: elements, saved, listeners, html, labels };
}
async function board() {
  let active = false,
    broken = false,
    wrongBoot = false,
    corrupt = false,
    wrongRange = false,
    rejected = false,
    hold;
  const posts = [],
    reads = [],
    token = 'x'.repeat(24);
  const base = {
    device: r.device,
    protocol: r.protocol,
    fw: r.fw,
    schema: r.schema,
    ok: true,
    boot: r.boot,
  };
  async function request(url, opt) {
    const u = new URL(url, 'http://board.invalid'),
      route = u.pathname.slice(5),
      q = u.searchParams;
    assert.equal(u.origin, 'http://board.invalid');
    assert(u.pathname.startsWith('/api/'));
    assert.equal(opt.mode, 'same-origin');
    assert.equal(opt.redirect, 'error');
    assert.equal(opt.credentials, 'omit');
    assert.equal(opt.headers['X-Token'], token);
    assert(!url.includes(token) && !opt.body?.includes(token));
    if (rejected) return { ok: false, status: 401 };
    const reply = (x) => ({ ok: true, json: async () => ({ ...base, ...x }) });
    if (opt.method === 'POST') {
      assert.equal(opt.headers['Content-Type'], 'application/json');
      assert.equal(q.get('boot'), r.boot);
      const body = JSON.parse(opt.body);
      posts.push({ route, body });
      if (route === 'sample')
        return reply({
          sample: { seq: 1, gains: r.meta.gains, values: r.latest, sps: body.sps, start_us: r.start_us },
        });
      assert.equal(route, 'run');
      active = true;
      return reply({ ...r, active: true, n: 0, valid: false });
    }
    reads.push(route);
    if (route === 'status') {
      if (hold) await hold;
      return reply({
        state: active ? 'SAMPLING' : 'READY',
        runs: r.id,
        free_points: 500000,
        wifi: { ip: '192.0.2.1' },
      });
    }
    assert.equal(q.get('boot'), r.boot);
    if (route === 'catalog')
      return reply({
        entries: Array.from({ length: r.id }, (_, i) => ({
          id: r.id - i,
          run_id: i ? 'earlier' : r.meta.run_id,
          active: !i && active,
          n: i ? 1 : r.n,
        })),
      });
    assert.equal(+q.get('id'), r.id);
    if (route === 'run') {
      if (broken) throw Error('connection lost');
      active = false;
      return reply({
        ...r,
        boot: wrongBoot ? (r.boot[0] === 'f' ? '0' : 'f') + r.boot.slice(1) : r.boot,
      });
    }
    assert.equal(route, 'raw');
    assert.equal(+q.get('offset'), 0);
    assert.equal(+q.get('count'), r.n);
    const block = bytes.slice();
    if (corrupt) block[4] ^= 1;
    const headers = new Map([
      ['X-Frame-Offset', wrongRange ? '1' : '0'],
      ['X-Frame-Count', String(r.n)],
    ]);
    return { ok: true, headers, arrayBuffer: async () => block.buffer };
  }
  const { e, saved, listeners, html } = page('web/index.html', request);
  await tick();
  assert.doesNotMatch(
    html,
    /exampleB64|Spectrum\.analyze|function fft\(|localStorage|sessionStorage|document\.cookie/,
  );
  assert.match(html, /id="token" type="password"/);
  assert.deepEqual(reads, []);
  assert.equal(posts.length, 0);
  assert(e.once.disabled && e.start.disabled && e.load.disabled && e.sync.disabled);
  const login = () => {
    e.token.value = token;
    return e.login.onsubmit(event);
  };
  e.token.value = 'bad';
  await e.login.onsubmit(event);
  assert.deepEqual(reads, []);
  assert.equal(e.token.value, '');
  rejected = true;
  await login();
  assert.match(e.msg.textContent, /denied/i);
  assert(!e.login.hidden && e.session.hidden);
  rejected = false;
  await login();
  assert.equal(e.token.value, '');
  assert(e.login.hidden && !e.session.hidden);
  assert.deepEqual(reads, ['status', 'catalog']);
  assert.equal(posts.length, 0);
  e.amount.value = '900';
  e.amount.oninput();
  assert(e.start.disabled && !e.once.disabled);
  e.amount.value = '5';
  e.amount.oninput();
  assert(!e.start.disabled);
  await e.once.onclick();
  assert.equal(e.cards.children.length, 4);
  e.snapshot.onclick();
  assert.equal((await saved.pop().blob.text()).trim().split('\n').length, 5);
  e.name.value = r.meta.run_id;
  e.sps.value = '2000';
  broken = true;
  const start = () => e.form.onsubmit(event);
  await Promise.all([start(), start()]);
  assert.equal(posts.length, 2);
  assert.equal(posts[1].route, 'run');
  assert.deepEqual(posts[1].body.channels, r.meta.channels);
  assert.equal(posts[1].body.seconds, 5);
  assert.equal(posts[1].body.sps, 2000);
  assert.match(e.msg.textContent, /connection lost/);
  assert(e.start.disabled && !e.sync.disabled);
  broken = false;
  await e.sync.onclick();
  assert.equal(posts.length, 2);
  assert.equal(e.cards.children.length, 4);
  assert.equal(e.trace.hidden, false);
  e.wave.onpointermove({ offsetX: 300 });
  assert.match(e.cursor.textContent, /AIN3/);
  e.archive.onclick();
  const archived = DAQ.unpack(await saved.pop().blob.arrayBuffer());
  assert.deepEqual(archived.r, r);
  assert.deepEqual(archived.bytes, bytes);
  e.csv.onclick();
  assert.equal((await saved.pop().blob.text()).trim().split('\n').length, 6449);
  wrongRange = true;
  await e.load.onclick();
  assert.match(e.msg.textContent, /block range/);
  assert(e.archive.disabled);
  wrongRange = false;
  await e.sync.onclick();
  corrupt = true;
  await e.load.onclick();
  assert.match(e.msg.textContent, /CRC32/);
  assert(e.archive.disabled);
  corrupt = false;
  await e.sync.onclick();
  wrongBoot = true;
  await e.load.onclick();
  assert.match(e.msg.textContent, /Boot/);
  assert.equal(posts.length, 2);
  assert(e.load.disabled && e.start.disabled && e.readout.hidden);
  wrongBoot = false;
  await e.sync.onclick();
  await e.load.onclick();
  assert(!e.archive.disabled);
  rejected = true;
  await e.sync.onclick();
  assert(e.session.hidden && e.archive.disabled && e.trace.hidden && !e.login.hidden);
  // Resolve an old request after a reconnect. It must not initiate more work.
  rejected = false;
  let resume;
  hold = new Promise((resolve) => {
    resume = resolve;
  });
  const old = login();
  e.disconnect.onclick();
  hold = null;
  await login();
  const n = reads.length;
  resume();
  await old;
  assert.equal(reads.length, n);
  assert(!e.start.disabled && e.login.hidden);
  listeners.pagehide();
  assert(e.session.hidden && e.start.disabled && e.token.value === '');
  console.log(
    'PASS live page: explicit login, token on all routes, no redirects, capacity, snapshot, no retry, reconnect, run ownership, range, CRC, boot, session expiry',
  );
}
async function offline() {
  const { e, saved, html, listeners, labels } = page('host/analysis.html', () =>
    assert.fail('offline network access'),
  );
  assert.doesNotMatch(html, /fetch\(|\/api\/|<script\s+src=|localStorage|sessionStorage/);
  await tick();
  assert.match(e.source.textContent, /Uncalibrated/);
  assert.equal(e.channel.children.length, 4);
  assert.match(e.peaks.textContent, /50\.03/);
  assert.match(e.skew.textContent, /2315/);
  assert.equal(e.zoom.value, '16');
  assert(!e.freqCSV.disabled);
  e.lang.onclick();
  assert.match(e.source.textContent, /未标定/);
  assert(labels.some((x) => x.textContent === '打开 .daq'));
  e.lang.onclick();
  assert(labels.some((x) => x.textContent === 'Open .daq'));
  e.cards.children[0].onclick();
  e.wave.onpointermove({ offsetX: 200 });
  assert.doesNotMatch(e.cursor.textContent, /AIN0/);
  e.channel.value = '3';
  e.channel.onchange();
  assert.match(e.axisF.textContent, /AIN3/);
  e.vertical.value = 'log';
  e.vertical.onchange();
  assert.match(e.axisF.textContent, /dB/);
  e.freq.onpointermove({ offsetX: 250 });
  assert.match(e.binCursor.textContent, /Hz/);
  e.freqCSV.onclick();
  assert.match(await saved.pop().blob.text(), /^channel,Hz,peak_V\r\nAIN3,/);
  e.zoom.value = '4';
  e.zoom.oninput();
  e.useZoom.onclick();
  assert.equal(e.freqCSV.disabled, false);
  assert(+e.to.value < 1.3);
  e.to.value = '0.01';
  e.to.oninput();
  assert(e.freqCSV.disabled);
  e.to.onchange();
  assert.match(e.warn.textContent, /32/);
  const open = (b) => e.file.onchange({ target: { files: [new File([b], 'manual.daq')] } });
  const other = DAQ.pack(require('./signal.cjs')());
  await open(other);
  assert.equal(e.source.textContent, 'manual.daq');
  assert.match(e.peaks.textContent, /49\.870/);
  assert.equal(e.zoom.value, '1');
  const bad = Buffer.from(fixture);
  bad[bad.length - 1] ^= 1;
  await open(bad);
  assert.equal(e.source.textContent, '');
  assert.match(e.msg.textContent, /CRC32/);
  assert(e.analysis.hidden && e.csv.disabled && e.freqCSV.disabled);
  await e.example.onclick();
  assert(!e.freqCSV.disabled);
  assert.match(e.source.textContent, /USB/);
  // A slow file read must not overwrite a more recent drop.
  let resume;
  const old = listeners.drop({
    ...event,
    dataTransfer: {
      files: [
        {
          size: 10,
          arrayBuffer: () =>
            new Promise((resolve) => {
              resume = resolve;
            }),
        },
      ],
    },
  });
  await listeners.drop({ ...event, dataTransfer: { files: [new File([other], 'new.daq')] } });
  resume(fixture);
  await old;
  assert.equal(e.source.textContent, 'new.daq');
  assert.match(e.peaks.textContent, /49\.870/);
  console.log(
    'PASS offline viewer: local demo, median timing, bilingual UI, traces, channel, dB, cursor, CSV, intervals, drag and drop, stale results, CRC',
  );
}
board()
  .then(offline)
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
