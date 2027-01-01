// Exercise the actual standalone setup script. No real ports, networks or credentials.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const html = fs.readFileSync(path.join(__dirname, '../host/setup.html'), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];
const boot = '0123456789abcdef';
const device = { ok: true, device: 'daq261', boot, protocol: 2, schema: 3 };
const version = { fw: '3.0.0-rc.1' };
const config = { ...device, ...version, provisioning: 1 };
const ready = { ...device, ...version, type: 'status', state: 'READY', runs: 0 };
const accepted = { ...device, reboot: true };
const token = 'demo.token_for-test-only';
const key = 'test string!';

function wizard(responses = [config, ready, config, ready, accepted], available = true) {
  const elements = {},
    events = {},
    tx = [],
    incoming = [],
    copied = [];
  let writes = 0,
    opened = 0,
    closed = 0,
    resolveRead;
  for (const [, id] of html.matchAll(/\bid="(\w+)"/g)) {
    assert(!elements[id], `duplicate id ${id}`);
    elements[id] = { value: '', textContent: '', checked: false, disabled: false };
  }
  const reader = {
    read() {
      if (incoming.length) return Promise.resolve({ value: incoming.shift() });
      return new Promise((resolve) => {
        resolveRead = resolve;
      });
    },
    async cancel() {
      if (resolveRead) resolveRead({ done: true });
    },
    releaseLock() {},
  };
  const writer = {
    async write(data) {
      const line = new TextDecoder().decode(data);
      tx.push(line);
      const reply = responses[writes++];
      if (reply === undefined) throw new Error('unexpected command');
      if (reply === null) return; // board reboot before acknowledgement
      if (reply instanceof Error) throw reply;
      const raw = typeof reply === 'string' ? reply : JSON.stringify(reply);
      const chunk = new TextEncoder().encode('Boot message\r\n' + raw + '\r\n');
      incoming.push(chunk.slice(0, 5), chunk.slice(5, 40), chunk.slice(40));
    },
    releaseLock() {},
  };
  const port = {
    async open(opts) {
      assert.equal(opts.baudRate, 115200);
      opened++;
    },
    readable: { getReader: () => reader },
    writable: { getWriter: () => writer },
    async close() {
      closed++;
    },
  };
  const capture = (name, fn) => {
    events[name] = fn;
  };
  const serial = { requestPort: async () => port, addEventListener: capture };
  const document = {
    getElementById: (id) => elements[id],
    querySelectorAll: () => [],
    documentElement: {},
  };
  const context = {
    document,
    TextEncoder,
    TextDecoder,
    crypto: webcrypto,
    navigator: {
      serial: available ? serial : null,
      language: 'en',
      clipboard: { writeText: async (s) => copied.push(s) },
    },
    window: { crypto: webcrypto, isSecureContext: true, addEventListener: capture },
    setTimeout: (fn, ms) => setTimeout(fn, ms === 1600 ? 0 : 35),
    clearTimeout,
  };
  vm.runInNewContext(script, context, { filename: 'host/setup.html' });
  const e = elements;
  function tick(id, checked = true) {
    e[id].checked = checked;
    e[id].onchange();
  }
  function enter(id, value) {
    e[id].value = value;
    e[id].oninput();
  }
  async function connect() {
    tick('safe');
    await e.connect.onclick();
  }
  function fill() {
    enter('token', token);
    enter('ap', key);
    tick('ack');
  }
  const output = () =>
    Object.values(e)
      .map((el) => el.textContent)
      .join(' ');
  return {
    e,
    tick,
    enter,
    connect,
    fill,
    output,
    tx,
    copied,
    events,
    port,
    counts: () => [opened, closed],
  };
}

async function run() {
  assert.doesNotMatch(
    script,
    /localStorage|sessionStorage|indexedDB|console\.|fetch\(|XMLHttpRequest|WebSocket/,
  );
  assert.match(html, /connect-src 'none'/);
  const unavailable = wizard([], false);
  assert(unavailable.e.connect.disabled && unavailable.e.fields.disabled);
  await unavailable.connect();
  assert.deepEqual(unavailable.tx, []);
  const page = wizard();
  const { e, tick, enter, tx } = page;
  assert(e.save.disabled && e.connect.disabled);
  await e.connect.onclick();
  await e.save.onclick();
  assert.deepEqual(tx, []);
  await page.connect();
  assert.deepEqual(tx, ['config\n', 'status\n']);
  assert.match(e.board.textContent, /3\.0\.0-rc\.1/);
  e.newToken.onclick();
  e.newAp.onclick();
  assert.match(e.token.value, /^[a-f0-9]{32}$/);
  assert.match(e.ap.value, /^[a-f0-9]{32}$/);
  assert.notEqual(e.token.value, e.ap.value);
  assert.equal(e.token.type, 'password');
  await e.copyToken.onclick();
  await e.copyAp.onclick();
  assert.deepEqual(page.copied, [e.token.value, e.ap.value]);
  await e.save.onclick();
  assert.equal(tx.length, 2);
  tick('ack');
  enter('host', 'bench-1');
  assert(e.save.disabled && !e.ack.checked);
  enter('token', token);
  enter('ap', key);
  tick('ack');
  await Promise.all([e.save.onclick(), e.save.onclick()]);
  assert.deepEqual(tx.slice(0, 4), ['config\n', 'status\n', 'config\n', 'status\n']);
  assert.equal(tx.length, 5);
  assert.equal(
    tx[4],
    `provision ${boot} ${JSON.stringify({ hostname: 'bench-1', token, networks: [], ap: key })}\n`,
  );
  assert.match(e.result.textContent, /192\.168\.4\.1/);
  assert.doesNotMatch(e.result.textContent, /\.local/);
  assert.deepEqual(page.counts(), [1, 1]);
  assert(!e.token.value && !e.ap.value && e.save.disabled);
  assert(!page.output().includes(token) && !page.output().includes(key));
  e.lang.onclick();
  assert.match(e.result.textContent, /已接受/);

  const lan = wizard();
  await lan.connect();
  lan.fill();
  lan.tick('useAp', false);
  lan.tick('useLan');
  lan.enter('ssid0', '实验室 A');
  lan.enter('pass0', key);
  lan.enter('ssid1', 'b'.repeat(32));
  lan.enter('pass1', 'a'.repeat(63));
  lan.tick('ack');
  await lan.e.save.onclick();
  const sent = JSON.parse(lan.tx[4].slice(`provision ${boot} `.length));
  assert.deepEqual(sent, {
    hostname: 'daq261',
    token,
    networks: [
      { ssid: '实验室 A', password: key },
      { ssid: 'b'.repeat(32), password: 'a'.repeat(63) },
    ],
  });
  assert.match(lan.e.result.textContent, /daq261\.local/);
  assert(!lan.e.ssid0.value && !lan.e.pass0.value && !lan.e.pass1.value);
  const validation = wizard();
  await validation.connect();
  for (const invalid of [
    { host: '-node' },
    { host: 'node-' },
    { host: 'a'.repeat(33) },
    { host: 'node.test' },
    { token: 'too-short' },
    { token: 'a'.repeat(64) },
    { token: 'with whitespace in here' },
    { ap: token },
    { ap: 'abcd中文1234' },
    { ap: 'short' },
    { useAp: false },
    { useLan: true, ssid0: '网'.repeat(11), pass0: key },
    { useLan: true, ssid0: 'a\nb', pass0: key },
    { useLan: true, ssid0: 'LAN', pass0: key, ssid1: 'LAN', pass1: key },
    { useLan: true, ssid0: 'LAN', pass0: token },
    { useLan: true, ssid0: 'LAN', pass0: key, pass1: key },
  ]) {
    validation.e.clear.onclick();
    validation.fill();
    for (const [name, value] of Object.entries(invalid)) {
      if (typeof value === 'boolean') validation.tick(name, value);
      else validation.enter(name, value);
    }
    validation.tick('ack');
    await validation.e.save.onclick();
    assert.match(validation.e.result.className, /bad/);
    assert(!validation.e.ack.checked);
    assert.equal(validation.tx.length, 2);
  }
  await validation.events.disconnect({ target: validation.port });
  assert.deepEqual(validation.counts(), [1, 1]);
  assert(!validation.e.token.value && validation.e.save.disabled);
  for (const replies of [
    [{ ...config, device: 'wrong' }],
    [{ ...config, fw: '2.0.0' }],
    [{ ...config, provisioning: 0 }],
    [{ ...config, protocol: 3 }],
    [{ ...config, schema: 1 }],
    [{ ...config, boot: 'invalid' }],
    [config, { ...ready, state: 'SAMPLING' }],
    [config, { ...ready, runs: 1 }],
    [config, { ...ready, boot: '123456789abcdef0' }],
    ['{invalid json'],
    [config, null],
    [config, ready, config, { ...ready, runs: 1 }],
    [config, ready, config, { ...ready, state: 'FAULT' }],
    [config, ready, { ...config, boot: '123456789abcdef0' }, { ...ready, boot: '123456789abcdef0' }],
  ]) {
    const w = wizard(replies);
    await w.connect();
    w.fill();
    await w.e.save.onclick();
    assert(w.tx.every((line) => line === 'config\n' || line === 'status\n'));
    assert.deepEqual(w.counts(), [1, 1]);
    assert(w.e.save.disabled);
  }
  for (const response of [
    null,
    new Error(token),
    { ok: false, msg: token },
    { ...accepted, reboot: false },
    { ...accepted, boot: '123456789abcdef0' },
  ]) {
    const w = wizard([config, ready, config, ready, response]);
    await w.connect();
    w.fill();
    await w.e.save.onclick();
    await w.e.save.onclick();
    assert.equal(w.tx.length, 5);
    assert.match(w.e.result.textContent, /unconfirmed/);
    assert(!w.output().includes(token) && !w.output().includes(key));
    assert(!w.e.token.value && !w.e.ap.value && w.e.save.disabled);
    assert.deepEqual(w.counts(), [1, 1]);
  }
  console.log(
    'PASS offline setup: serial identity, restart, credentials, network validation, interlocks, single write and lost replies',
  );
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
