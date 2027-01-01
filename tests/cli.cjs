'use strict';
// In-memory replies, fake USB and exclusive output. No local network or device access.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { spawnSync } = require('node:child_process');
const main = require('../host/daq.cjs');
const DAQ = require('../host/record.js');
const fixture = require('node:fs').readFileSync(require.resolve('../examples/bench-4ch.daq'));
const boot = '0123456789abcdef';
const token = 'test-only.' + 'x'.repeat(16);
const ping = { ok: true, protocol: 2, schema: 3, device: 'daq261', boot, fw: 'test' };
const n = 4100;
const raw = Buffer.alloc(n * 8);
for (let i = 0; i < n; ++i) {
  raw.writeUInt32LE((i + 1) * 510, 8 * i);
  raw.writeInt32LE(i - 2000, 8 * i + 4);
}
const meta = {
  channels: ['AIN0'],
  gains: [1],
  reference_V: 2.048,
  run_id: 'trial',
  sps: 2000,
  frames: n,
};
const record = {
  ...ping,
  type: 'run',
  conversion: 'continuous',
  timing: 'DRDY_us',
  format: 'u32le_us,i32le_code',
  meta,
  frame_bytes: 8,
  n,
  id: 1,
  start_us: 500,
  duration_us: n * 510,
  active: false,
  valid: true,
  crc32: DAQ.crc(raw),
  continuous_ok: true,
  resyncs: 0,
};
const capture = [
  'capture',
  JSON.stringify({ channels: ['AIN0'], run_id: 'trial', sps: 2000, frames: n }),
  'out.daq',
];

function mock(mode = 'ok', settings = {}) {
  const state = { stdout: '', warnings: [], posts: 0, reads: 0, calls: 0, catalogs: 0 };
  const io = {
    env: { DAQ_TOKEN_FILE: 'mock.key', ...settings },
    stdout: {
      write(s) {
        state.stdout += s;
        return true;
      },
    },
    warn(message) {
      state.warnings.push(message);
    },
    wait: async () => {},
    fs: {
      statSync(name) {
        assert.ok(['.', 'sample.daq', 'mock.key'].includes(name));
        return {
          isFile: () => name !== '.',
          isDirectory: () => name === '.',
          size: name === 'mock.key' ? token.length : fixture.length,
        };
      },
      lstatSync() {
        return mode === 'exists' ? {} : undefined;
      },
      readFileSync(name) {
        if (name === 'sample.daq') return fixture;
        assert.equal(name, 'mock.key');
        assert.notEqual(io.env.DAQ_URL, 'usb');
        return token + '\n';
      },
      writeFileSync(name, bytes, options) {
        assert.equal(name, 'out.daq');
        assert.equal(options.flag, 'wx');
        assert.equal(options.mode, 0o600);
        if (mode === 'race') throw new Error('EEXIST');
        assert.equal(state.saved, undefined);
        state.saved = DAQ.unpack(bytes);
        assert.deepEqual(Buffer.from(state.saved.bytes), raw);
      },
    },
    exec(file, [script, ...lines], opts) {
      assert.equal(file, 'bash');
      assert.ok(script.endsWith('serial.sh'));
      assert.equal(opts.env.DAQ_TOKEN_FILE, undefined);
      return lines
        .map((command) => {
          if (command === 'ping') return ping;
          assert.equal(opts.env.DAQ_BOOT, boot);
          if (command === 'result 1') return record;
          assert.match(command, /^block 1 \d+$/);
          ++state.reads;
          const offset = +command.split(' ')[2],
            count = Math.min(192, n - offset);
          const base64 = raw.subarray(offset * 8, (offset + count) * 8).toString('base64');
          return { ...ping, id: 1, count, offset, base64 };
        })
        .map((v) => JSON.stringify(v))
        .join('\n');
    },
    request(url, opts, respond) {
      ++state.calls;
      assert.equal(url.origin, 'http://daq261.local');
      assert.ok(!url.href.includes(token));
      assert.equal(opts.headers['X-Token'], token);
      assert.ok(opts.signal instanceof AbortSignal);
      const q = url.searchParams,
        route = url.pathname.slice(5);
      if (route !== 'ping') assert.equal(q.get('boot'), boot);
      const req = new EventEmitter();
      req.end = (payload) => {
        const send = (reply, statusCode = 200, headers = {}) => {
          const bytes = Buffer.isBuffer(reply) ? reply : Buffer.from(JSON.stringify(reply));
          respond(Object.assign(Readable.from([bytes]), { statusCode, headers }));
        };
        if (route === 'ping') return send(ping);
        if (opts.method === 'POST') {
          ++state.posts;
          assert.equal(opts.headers['Content-Length'], Buffer.byteLength(payload));
          assert.ok(!payload.includes(token));
          if (mode === 'redirect') return send({}, 307, { location: 'https://example.invalid' });
          if (mode === 'timeout') return req.emit('error', new Error('timed out'));
          if (mode === 'unauthorized') return send({ error: 'unauthorized' }, 401);
          if (route === 'sample') {
            assert.deepEqual(JSON.parse(payload), {});
            return send({ ...ping, type: 'sample' });
          }
          if (route === 'run/stop') {
            assert.equal(q.get('id'), '1');
            return send(record);
          }
          assert.equal(route, 'run');
          assert.equal(JSON.parse(payload).run_id, meta.run_id);
          return send({ ...record, active: true, n: 0 });
        }
        if (route === 'status') return send({ ...ping, runs: 2 });
        if (route === 'catalog') {
          ++state.catalogs;
          const id = +q.get('before') - 1;
          return send({
            ...ping,
            entries: [{ id, run_id: id === 1 ? 'trial' : 'other', n, active: false }],
          });
        }
        if (route === 'run') {
          assert.equal(q.get('id'), '1');
          const result = structuredClone(record);
          if (mode === 'gap') result.continuous_ok = false;
          if (mode === 'resync') result.resyncs = 1;
          if (mode === 'stopped') Object.assign(result, { valid: false, error: 'stopped' });
          if (mode === 'settings') result.meta.sps = 330;
          if (mode === 'reboot') result.boot = 'f'.repeat(16);
          if (mode === 'renamed') result.meta.run_id = 'replaced';
          if (mode === 'stop') result.active = true;
          return send(result);
        }
        assert.equal(route, 'raw');
        const offset = +q.get('offset'),
          count = +q.get('count');
        assert.equal(offset, state.reads++ * 4096);
        assert.equal(count, Math.min(n - offset, 4096));
        const bytes = Buffer.from(raw.subarray(offset * 8, (offset + count) * 8));
        if (mode === 'crc') bytes[5] ^= 1;
        send(mode === 'short' ? bytes.subarray(1) : bytes, 200, {
          'x-frame-offset': String(mode === 'offset' ? 1 : offset),
          'x-frame-count': String(count),
        });
      };
      return req;
    },
  };
  state.run = async (args) => {
    try {
      return await main(args, io);
    } finally {
      assert.ok(!state.stdout.includes(token) && !state.warnings.join('').includes(token));
    }
  };
  return state;
}

async function test() {
  const offline = mock('ok', { DAQ_TOKEN_FILE: '' });
  assert.equal(await offline.run(['--help']), 0);
  assert.match(offline.stdout, /recover BOOT/);
  offline.stdout = '';
  assert.equal(await offline.run(['report', 'sample.daq']), 0);
  assert.equal(JSON.parse(offline.stdout).channels.length, 4);
  offline.stdout = '';
  assert.equal(await offline.run(['csv', 'sample.daq']), 0);
  assert.equal(offline.stdout.trim().split('\n').length, 6449);
  offline.stdout = '';
  assert.equal(await offline.run(['spectrum', 'sample.daq', 'AIN0', '0.5', '4.5']), 0);
  assert.match(offline.stdout, /^channel,Hz,peak_V/);
  assert.equal(offline.calls, 0);
  await assert.rejects(offline.run(['status']), /DAQ_TOKEN_FILE/);
  await assert.rejects(mock('ok', { DAQ_URL: 'http://user@example.invalid' }).run(['status']), /origin/);
  const sample = mock();
  assert.equal(await sample.run(['sample']), 0);
  assert.equal(sample.posts, 1);
  for (const mode of ['ok', 'gap', 'resync', 'stopped']) {
    const t = mock(mode);
    assert.equal(await t.run(capture), mode === 'ok' ? 0 : 3);
    assert.equal(t.posts, 1);
    assert.equal(t.reads, 2);
    assert.equal(t.saved.r.n, n);
  }
  for (const [mode, error] of Object.entries({
    exists: /unused/,
    race: /EEXIST/,
    timeout: /timed out/,
    redirect: /307/,
    unauthorized: /401/,
    offset: /range/,
    reboot: /Boot ID/,
    short: /Truncated/,
    renamed: /identity/,
    settings: /settings/,
    crc: /CRC32/,
  })) {
    const t = mock(mode);
    await assert.rejects(t.run(capture), error);
    assert.equal(t.posts, mode === 'exists' ? 0 : 1);
    assert.equal(t.saved, undefined);
  }
  const t = mock();
  await assert.rejects(t.run(['stop', '1', '0'.repeat(16)]), /Boot ID/);
  assert.equal(await t.run(['recover', boot, 'trial', 'out.daq']), 0);
  assert.equal(t.catalogs, 2);
  assert.equal(t.posts, 0);
  assert.equal(t.saved.r.id, 1);
  const stop = mock('stop');
  assert.equal(await stop.run(['stop', '1', boot]), 0);
  assert.equal(stop.posts, 1);
  const usb = mock('ok', { DAQ_URL: 'usb', DAQ_PORT: 'mock' });
  assert.equal(await usb.run(['pull', '1', 'out.daq', boot]), 0);
  assert.equal(usb.calls, 0);
  assert.equal(usb.reads, Math.ceil(n / 192));
  await assert.rejects(mock('ok', { DAQ_URL: 'usb' }).run(['status']), /DAQ_PORT/);
  if (process.platform === 'linux') {
    const script = require.resolve('../tools/serial.sh');
    assert.equal(spawnSync('bash', ['-n', script], { env: {} }).status, 0);
    for (const [input, error] of [
      ['status', /DAQ_PORT/],
      ['run {}\nstop 1', /line break/],
      ['reboot', /Unknown/],
    ]) {
      const result = spawnSync('bash', [script, input], { env: {}, encoding: 'utf8' });
      assert.equal(result.status, 1);
      assert.match(result.stderr, error);
    }
  }
  console.log(
    'PASS CLI: offline, authentication, capture, pagination, recovery, stop, no replay/overwrite, USB and corrupt replies',
  );
}
test().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
