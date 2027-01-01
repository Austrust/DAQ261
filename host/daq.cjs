#!/usr/bin/env node
'use strict';
// Node.js 20+. Device operations are explicit. Offline commands need no configuration.
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const DAQ = require('./record.js');
const Spectrum = require('./spectrum.js');
const { check } = DAQ;
const label = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const bootID = /^[a-f0-9]{16}$/;
const help = `DAQ261  |  node host/daq.cjs COMMAND [ARGS]

Offline
  report FILE.daq [FROM_S [TO_S]]    JSON statistics and spectral peaks
  csv FILE.daq                       Original readings as CSV
  spectrum FILE.daq CHANNEL [FROM_S [TO_S]]
                                     Amplitude spectrum as CSV, summary on stderr
Device
  status | config                    Inspect the board without sampling
  sample [JSON]                      Take one frame
  capture JSON OUT.daq               Submit once, wait and save a checked record
  list                               List this boot's runs, newest first
  result ID                          Inspect a run without downloading it
  pull ID OUT.daq [BOOT]             Download an existing run, optionally pin its boot
  recover BOOT RUN_ID OUT.daq        Retrieve a run by tag after a lost response
  stop ID BOOT                       Request a stop for this boot and run

Pass - for JSON on stdin. Example: node host/daq.cjs report examples/bench-4ch.daq
HTTP: DAQ_TOKEN_FILE required. DAQ_URL defaults to http://daq261.local
Linux USB: DAQ_URL=usb and DAQ_PORT required. DAQ_SERIAL optionally pins the port.
Saved runs with errors or a continuity warning return exit code 3. See docs/cli.md.`;

function parseJSON(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Invalid JSON');
  }
}

function verify(reply, boot) {
  check(reply?.ok === true, `Device rejected request (${errorCode(reply)})`);
  check(
    reply.device === 'daq261' &&
      reply.protocol === 2 &&
      reply.schema === 3 &&
      typeof reply.boot === 'string' &&
      bootID.test(reply.boot),
    'Unexpected device or protocol',
  );
  check(!boot || reply.boot === boot, 'Boot ID changed. Previous records are no longer available');
  return reply;
}

function errorCode(reply) {
  return typeof reply?.error === 'string' && /^[a-zA-Z0-9_]{1,40}$/.test(reply.error)
    ? reply.error
    : 'unknown';
}

// Each call creates exactly one request. Never follow redirects or retry a POST.
function network({ env, fs, request }) {
  const address = env.DAQ_URL || 'http://daq261.local';
  let base;
  try {
    base = new URL(address);
  } catch {
    throw new Error('Invalid DAQ_URL');
  }
  check(
    /^https?:\/\/[^\s/?#@\\]+\/?$/.test(address) && !base.username && !base.password,
    'DAQ_URL must be an HTTP(S) origin without credentials, path or query',
  );
  const file = env.DAQ_TOKEN_FILE;
  check(file, 'Set DAQ_TOKEN_FILE to a private file containing the access token');
  const stat = fs.statSync(file);
  check(stat.isFile() && stat.size <= 65, 'Invalid token file');
  const token = fs.readFileSync(file, 'utf8').replace(/\r?\n$/, '');
  check(/^[A-Za-z0-9._-]{16,63}$/.test(token), 'Invalid access token in DAQ_TOKEN_FILE');
  const send =
    request || (base.protocol === 'https:' ? require('node:https') : require('node:http')).request;
  return async (route, boot, payload, range) => {
    const url = new URL('/api/' + route, base);
    if (boot) url.searchParams.set('boot', boot);
    const headers = { 'X-Token': token };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const signal = AbortSignal.timeout(range ? 20000 : 10000);
    const res = await new Promise((resolve, reject) => {
      const req = send(url, { method: payload ? 'POST' : 'GET', headers, signal }, resolve);
      req.on('error', reject);
      req.end(payload);
    });
    const ok = res.statusCode >= 200 && res.statusCode < 300;
    const chunks = [];
    let size = 0;
    for await (const chunk of res) {
      size += chunk.length;
      check(size <= (ok && range ? range.length : 16384), 'Response exceeds expected length');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (ok && range) {
      check(
        res.headers['x-frame-offset'] === String(range.offset) &&
          res.headers['x-frame-count'] === String(range.count),
        'Unexpected frame range',
      );
      check(size === range.length, 'Truncated frame data');
      return bytes;
    }
    const text = bytes.toString('utf8');
    check(!text.includes(token), 'Unexpected credential in response');
    if (!ok) {
      let reason;
      try {
        reason = errorCode(JSON.parse(text));
      } catch {
        reason = 'request failed';
      }
      throw new Error(`HTTP ${res.statusCode} (${reason})`);
    }
    return verify(parseJSON(text), boot);
  };
}

function device(io) {
  const { env, exec } = io;
  const usb = env.DAQ_URL === 'usb';
  const http = usb ? null : network(io);
  let boot;
  function serial(lines) {
    check(env.DAQ_PORT, 'Set DAQ_PORT to the USB serial port you have verified');
    const response = exec('bash', [path.join(__dirname, '../tools/serial.sh'), ...lines], {
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      env: { PATH: env.PATH, DAQ_PORT: env.DAQ_PORT, DAQ_SERIAL: env.DAQ_SERIAL, DAQ_BOOT: boot },
    });
    const replies = response.trim().split('\n');
    check(replies.length === lines.length, 'Unexpected serial reply count');
    return replies.map((line) => verify(parseJSON(line), boot));
  }
  async function api(route, command, body) {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (usb) return serial([command + (payload ? ' ' + payload : '')])[0];
    return http(route, boot, payload);
  }
  async function result(id) {
    const r = await api(`run?id=${id}`, `result ${id}`);
    check(r.type === 'run' && r.id === id, 'Unexpected run ID');
    return r;
  }
  async function list() {
    const { runs } = await api('status', 'status');
    check(Number.isInteger(runs) && runs >= 0 && runs <= 192, 'Invalid catalog size');
    const entries = [];
    for (let before = runs + 1; before > 1;) {
      let page;
      if (usb) {
        const r = await result(before - 1);
        page = [{ id: r.id, run_id: r.meta.run_id, n: r.n, active: r.active, error: r.error }];
      } else {
        page = (await api(`catalog?before=${before}`)).entries;
      }
      check(Array.isArray(page) && page.length && page.length <= 20, 'Invalid catalog page');
      for (const entry of page) {
        check(
          entry.id === before - 1 &&
            entry.id > 0 &&
            typeof entry.run_id === 'string' &&
            label.test(entry.run_id),
          'Inconsistent catalog',
        );
        entries.push(entry);
        before = entry.id;
      }
    }
    return entries;
  }
  async function download(r) {
    DAQ.validate(r);
    const bytes = new Uint8Array(r.n * r.frame_bytes);
    const page = usb ? Math.floor(192 / r.meta.channels.length) : 4096;
    for (let offset = 0; offset < r.n;) {
      if (usb) {
        const lines = [];
        for (let i = offset; i < r.n && lines.length < 16; i += page) lines.push(`block ${r.id} ${i}`);
        for (const part of serial(lines)) {
          check(
            part.id === r.id && part.offset === offset && part.count === Math.min(page, r.n - offset),
            'Unexpected serial frame range',
          );
          const block = Buffer.from(part.base64, 'base64');
          check(
            block.length === r.frame_bytes * part.count && block.toString('base64') === part.base64,
            'Malformed serial data',
          );
          bytes.set(block, offset * r.frame_bytes);
          offset += part.count;
        }
      } else {
        const count = Math.min(page, r.n - offset);
        const block = await http(`raw?id=${r.id}&offset=${offset}&count=${count}`, boot, undefined, {
          offset,
          count,
          length: count * r.frame_bytes,
        });
        bytes.set(block, offset * r.frame_bytes);
        offset += count;
      }
    }
    return DAQ.decode(r, bytes);
  }
  return {
    api,
    result,
    list,
    download,
    async connect() {
      boot = (await api('ping', 'ping')).boot;
      return boot;
    },
  };
}

async function offline(cmd, args, { fs, stdout, warn }) {
  const stat = fs.statSync(args[0]);
  check(stat.isFile() && stat.size <= 4816384, 'Select a DAQ261 record');
  const data = DAQ.unpack(fs.readFileSync(args[0]));
  async function emit(chunks) {
    for (const chunk of chunks) if (!stdout.write(chunk)) await once(stdout, 'drain');
  }
  if (cmd === 'csv') return emit(DAQ.csv(data));
  const start = cmd === 'spectrum' ? 2 : 1;
  const [from = 0, to = Infinity] = args.slice(start).map((s) => {
    check(s.trim() && Number.isFinite(+s), 'Expected a time in seconds');
    return +s;
  });
  check(from >= 0 && to > from, 'Invalid time interval');
  const opts = { linear: true, from_s: from, to_s: to };
  const info = ({ amp, ...summary }) => summary;
  if (cmd === 'spectrum') {
    const channel = data.series.find((s) => s.name === args[1]);
    check(channel && data.r.valid, 'Select a recorded channel in a completed run');
    const spectrum = Spectrum.analyze(channel, opts);
    warn(JSON.stringify(info(spectrum)));
    return emit(Spectrum.csv(spectrum));
  }
  const channels = data.series.map((s) => {
    try {
      check(data.r.valid, 'Run terminated early');
      return info(Spectrum.analyze(s, opts));
    } catch (e) {
      return { ...DAQ.stats(s), spectrum_error: e.message, stats_scope: 'full_record' };
    }
  });
  stdout.write(JSON.stringify({ run: data.r, channels }) + '\n');
}

async function main([cmd, ...args], overrides = {}) {
  // Explicit I/O boundaries let the transport tests run with no sockets, ports or secrets.
  const io = {
    env: process.env,
    fs: require('node:fs'),
    exec: require('node:child_process').execFileSync,
    stdout: process.stdout,
    warn: console.error,
    wait: delay,
    ...overrides,
  };
  const { fs, stdout, warn } = io;
  const print = (value) => stdout.write(JSON.stringify(value) + '\n');
  if (['--help', '-h', 'help'].includes(cmd)) {
    stdout.write(help + '\n');
    return 0;
  }
  const usage = {
    status: [0],
    config: [0],
    sample: [0, 1],
    capture: [2],
    list: [0],
    result: [1],
    pull: [2, 3],
    recover: [3],
    stop: [2],
    csv: [1],
    report: [1, 3],
    spectrum: [2, 4],
  };
  const limits = Object.hasOwn(usage, cmd) && usage[cmd];
  if (!limits || args.length < limits[0] || args.length > limits.at(-1)) {
    warn(help);
    return 2;
  }
  if (['csv', 'report', 'spectrum'].includes(cmd)) {
    await offline(cmd, args, io);
    return 0;
  }

  let id, tag, spec;
  const expected =
    cmd === 'stop' ? args[1] : cmd === 'recover' ? args[0] : cmd === 'pull' ? args[2] : undefined;
  if (expected !== undefined)
    check(bootID.test(expected), 'Expected a 16-digit lowercase hexadecimal boot ID');
  if (['result', 'pull', 'stop'].includes(cmd)) {
    check(/^[1-9]\d{0,2}$/.test(args[0]) && +args[0] <= 192, 'Expected a run ID from 1 to 192');
    id = +args[0];
  }
  const out = cmd === 'recover' ? args[2] : args[1];
  if (['capture', 'pull', 'recover'].includes(cmd)) {
    check(
      /\.daq$/i.test(out) &&
        !fs.lstatSync(out, { throwIfNoEntry: false }) &&
        fs.statSync(path.dirname(out)).isDirectory(),
      'Choose an unused .daq path in an existing directory',
    );
  }
  if (cmd === 'sample' || cmd === 'capture') {
    spec = parseJSON(args[0] === '-' ? fs.readFileSync(0, 'utf8') : (args[0] ?? '{}'));
    check(spec && typeof spec === 'object' && !Array.isArray(spec), 'Expected a JSON object');
    const allowed = ['channels', 'sps'];
    if (cmd === 'capture') {
      allowed.push('seconds', 'frames', 'run_id', 'utc');
      spec.run_id ??= 'H' + Date.now();
      spec.utc ??= new Date().toISOString().replaceAll(':', '');
      tag = spec.run_id;
    }
    check(
      Object.keys(spec).every((k) => allowed.includes(k)),
      'Unknown setting',
    );
  }
  if (cmd === 'recover') tag = args[1];
  if (tag !== undefined) check(typeof tag === 'string' && label.test(tag), 'Invalid run tag');

  const board = device(io);
  const boot = await board.connect();
  check(!expected || expected === boot, 'Boot ID mismatch. Check the current catalog');
  if (cmd === 'status' || cmd === 'config') {
    print(await board.api(cmd, cmd));
    return 0;
  }
  if (cmd === 'sample') {
    print(await board.api('sample', 'sample', spec));
    return 0;
  }
  if (cmd === 'result') {
    print(await board.result(id));
    return 0;
  }
  if (cmd === 'list') {
    print({ boot, entries: await board.list() });
    return 0;
  }
  if (cmd === 'stop') {
    check((await board.result(id)).active === true, 'Run is no longer active');
    const reply = await board.api(
      `run/stop?id=${id}`,
      `stop ${id}`,
      io.env.DAQ_URL === 'usb' ? undefined : {},
    );
    check(reply.type === 'run' && reply.id === id, 'Unexpected stop response');
    print(reply);
    return 0;
  }
  if (cmd === 'recover') {
    const matches = (await board.list()).filter((entry) => entry.run_id === tag);
    check(matches.length === 1, 'Expected one matching run in this boot');
    id = matches[0].id;
  }
  let r;
  if (cmd === 'capture') {
    warn(`Submitting once. If interrupted, use: node host/daq.cjs recover ${boot} ${tag} recovered.daq`);
    r = await board.api('run', 'run', spec);
    check(r.type === 'run' && Number.isInteger(r.id) && r.id >= 1 && r.id <= 192, 'Invalid run response');
    id = r.id;
  } else r = await board.result(id);
  tag ??= r.meta.run_id;
  const deadline = Date.now() + 3750000;
  for (;;) {
    check(r.meta.run_id === tag && typeof r.active === 'boolean', 'Run identity changed');
    if (!r.active) break;
    check(Date.now() < deadline, 'Timed out waiting for the run');
    await io.wait(600);
    r = await board.result(id);
  }
  check(r.n > 0, `No complete frames (${errorCode(r)})`);
  if (spec) {
    const channels = spec.channels ?? ['AIN0', 'AIN1', 'AIN2', 'AIN3'];
    check(
      JSON.stringify(r.meta.channels) === JSON.stringify(channels) &&
        r.meta.sps === (spec.sps ?? 1000) &&
        (spec.frames === undefined
          ? r.meta.seconds === (spec.seconds ?? 5)
          : r.meta.frames === spec.frames),
      'Returned capture settings differ from the request',
    );
  }
  const data = await board.download(r);
  fs.writeFileSync(out, DAQ.pack(data), { flag: 'wx', mode: 0o600 });
  print(r);
  return !r.valid || r.continuous_ok === false || r.resyncs > 0 ? 3 : 0;
}

if (require.main === module)
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((e) => {
      console.error(e.name === 'AbortError' ? 'Device request timed out' : e.message);
      process.exitCode = 1;
    });
module.exports = main;
