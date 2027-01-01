const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const D = require('../host/record.js'),
  S = require('../host/spectrum.js');
function close(x, y, tol) {
  assert(Math.abs(x - y) < tol, `${x} vs ${y}`);
}
function simulated() {
  const n = 1615,
    bytes = new Uint8Array(n * 24),
    dv = new DataView(bytes.buffer);
  const r = {
    ok: true,
    device: 'daq261',
    protocol: 2,
    schema: 3,
    boot: '0123456789abcdef',
    type: 'run',
    id: 1,
    active: false,
    valid: true,
    n,
    start_us: 5496086431,
    format: 'u32le_us,i32le_code',
    timing: 'DRDY_us',
    frame_bytes: 24,
    meta: {
      channels: ['AIN2', 'D01', 'AIN3'],
      gains: [1, 64, 1],
      run_id: 'simulated',
      sps: 2000,
      reference_V: 2.048,
    },
  };
  let seed = 13;
  const random = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296 - 0.5;
  };
  for (let j = 0, jbyte = 0; j < n; j++)
    for (let c = 0; c < 3; c++, jbyte += 8) {
      const stamp = 1000 + 3100 * j + 900 * c + Math.round(60 * random()),
        t = stamp * 1e-6;
      const v = [
        1.56 +
          0.002 * t +
          0.004 * Math.sin(2 * Math.PI * 49.87 * t) +
          0.001 * Math.cos(2 * Math.PI * 100.125 * t) +
          random() * 25e-6,
        -0.001 + 0.000037 * Math.sin(2 * Math.PI * 13.16 * t) + random() * 1e-6,
        1.5,
      ][c];
      dv.setUint32(jbyte, stamp, true);
      dv.setInt32(jbyte + 4, Math.round(v * 4096000 * r.meta.gains[c]), true);
      r.duration_us = stamp;
    }
  r.crc32 = D.crc(bytes);
  return D.decode(r, bytes);
}
function checkFormat(data) {
  const { r, bytes } = data;
  const sample = fs.readFileSync(path.join(__dirname, '../examples/bench-4ch.daq'));
  const fixture = D.unpack(sample);
  assert.equal(fixture.r.n, 1612);
  assert.equal(fixture.r.crc32, 179580829);
  assert.equal(fixture.bytes.length, 51584);
  assert.equal(fixture.series[0].t[0], 825);
  assert.equal(fixture.series[0].code[0], 6321626);
  assert.equal(fixture.series[3].t.at(-1), 5002377);
  assert.deepEqual(D.unpack(D.pack(fixture)).bytes, fixture.bytes);
  close(D.stats(fixture.series[0]).sample_Hz, 322.25, 0.01);
  close(S.analyze(fixture.series[0]).peaks[0].Hz, 50.03, 0.02);
  // Exercise binary views with a nonzero byte offset, including a Node Buffer.
  const embedded = Buffer.concat([Buffer.of(1, 2, 3), sample, Buffer.of(4)]);
  assert.deepEqual(D.unpack(embedded.subarray(3, -1)).bytes, fixture.bytes);
  assert.throws(() => D.unpack(embedded.subarray(3)), /frame data/);
  assert.throws(() => D.unpack(2 ** 32), /4816384/);
  assert.throws(() => D.unpack(new Uint8Array(4816385)), /4816384/);
  assert.throws(() => D.unpack(new Uint8Array(16385)), /header/);
  assert.throws(() => D.pack({ r: { ...r, padding: 'x'.repeat(16384) }, bytes }), /header/);

  for (const patch of [
    { ok: 'true' },
    { boot: 1234567890123456 },
    { id: 1.2 },
    { n: 200001 },
    { start_us: -1 },
    { frame_bytes: 8 },
    { resyncs: -1 },
    { continuous_ok: 'false' },
    { error: 'stopped' },
  ]) {
    assert.throws(() => D.validate({ ...r, ...patch }));
  }
  for (const patch of [
    { channels: [['AIN2'], 'D01', 'AIN3'] },
    { channels: ['AIN0', 'D01', 'AIN3'] },
    { gains: { 0: 1, 1: 64, 2: 1, length: 3 } },
    { gains: [1, 1, 1] },
    { run_id: '=1+1' },
    { utc: false },
    { frames: r.n - 1 },
    { frames: r.n, seconds: 1 },
    { seconds: 0 },
  ]) {
    assert.throws(() => D.validate({ ...r, meta: { ...r.meta, ...patch } }));
  }
  // Preserve byte order and sign at both 24-bit limits. The invalid UTF-8 test
  // recomputes the header CRC to isolate text decoding from corruption checks.
  const raw = Buffer.from('10000000000080ff20000000ffff7f00', 'hex');
  const info = {
    ...r,
    n: 2,
    frame_bytes: 8,
    duration_us: 32,
    crc32: D.crc(raw),
    meta: { ...r.meta, channels: ['D01'], gains: [64], frames: 2 },
  };
  const encode = (meta) =>
    Buffer.concat([Buffer.from(`DAQ261/3 ${D.crc(meta).toString(16)}\n`), meta, Buffer.of(10), raw]);
  const single = D.unpack(encode(Buffer.from(JSON.stringify(info))));
  assert.deepEqual([...single.series[0].code], [-8388608, 8388607]);
  assert.deepEqual([...single.series[0].t], [16, 32]);
  assert.equal(single.series[0].v[0], -0.032);
  assert.equal(D.stats(single.series[0]).clipped, 2);
  const invalidText = Buffer.from(JSON.stringify({ ...info, note: '!' }));
  invalidText[invalidText.indexOf('!')] = 0xff;
  assert.throws(() => D.unpack(encode(invalidText)), TypeError);
  const reversed = bytes.slice();
  reversed.fill(0, 8, 12);
  const outOfRange = bytes.slice();
  new DataView(outOfRange.buffer).setInt32(4, 8388608, true);
  for (const bad of [reversed, outOfRange]) {
    const damaged = { ...r, crc32: D.crc(bad) };
    assert.throws(() => D.decode(damaged, bad), /time order|24-bit/);
    assert.throws(() => D.pack({ r: damaged, bytes: bad }), /time order|24-bit/);
  }
  for (const patch of [
    { duration_us: 1 },
    { start_us: Number.MAX_SAFE_INTEGER },
    { active: true },
    { valid: 1 },
  ]) {
    assert.throws(() => D.decode({ ...r, ...patch }, bytes));
  }
  const partial = D.decode(
    { ...r, active: true, valid: false },
    bytes.subarray(0, 64 * r.frame_bytes),
    true,
  );
  assert.throws(() => D.pack(partial));
  assert.throws(() => [...D.csv(partial)]);
  assert.throws(() => S.analyze(partial.series[0]), /complete/);
  const stopped = D.decode(
    { ...r, valid: false, error: 'stopped', meta: { ...r.meta, frames: r.n + 1 } },
    bytes,
  );
  assert.equal(D.unpack(D.pack(stopped)).r.error, 'stopped');
  assert.throws(() => S.analyze(stopped.series[0]), /complete/);
  console.log('PASS DAQ261/3 bench file, metadata, bounds, signed values, CRCs and partial captures');
}
function checkTiming() {
  const n = 64;
  const t = Uint32Array.from({ length: n }, (_, i) => 123 + i * 1000);
  const v = Float64Array.from(t, (_, i) => (i < n / 2 ? 0 : 1));
  const s = { t, v, code: new Int32Array(n) };
  assert.deepEqual(S.analyze(s, { linear: true }).peaks, []);
  // Both endpoints below round in the wrong direction if multiplied by 1e6.
  const edges = Uint32Array.from(t, (_, i) => 123 + Math.round(((3912 - 123) * i) / (n - 1)));
  assert.equal(S.analyze({ ...s, t: edges }, { from_s: 0.000123, to_s: 0.003912 }).n, n);
  assert.throws(() => S.analyze(s, { to_s: '1' }));
  assert.throws(() => S.analyze({ ...s, v: new Float64Array(63) }));
  assert.throws(() => S.analyze({ ...s, t: { length: 600001 } }));
  assert.throws(() => D.stats(s, -1));
  assert.throws(() => D.stats(s, 0, n + 1));
  assert(S.analyze({ ...s, interrupted: true }).warnings.some((w) => /continuity/.test(w)));
  v.fill(1);
  v[16] = NaN;
  assert.throws(() => S.analyze(s), /voltage/);
  v[16] = 1;
  for (const dt of [0, -1]) {
    t[16] = t[15] + dt;
    assert.throws(() => S.analyze(s), /time order/);
  }
  t[16] = t[15] + 200;
  assert(S.analyze(s).warnings.some((w) => /Uneven/.test(w)));
  for (let j = 0; j < n; j++) t[j] = 1000 * j + (j % 2) * 400;
  assert.throws(() => S.analyze(s), /jitter/);
  console.log('PASS inclusive intervals, trend guard, timing and continuity warnings');
}
function test() {
  assert.equal(D.crc(Buffer.from('123456789')), 0xcbf43926);
  const data = simulated(),
    bin = D.pack(data),
    { series } = D.unpack(bin);
  assert.equal(series[2].v[1], 1.5);
  assert(series[1].code.every((x) => x < 0));
  const csv = [...D.csv(data)].join('').trim().split('\r\n');
  assert.equal(csv.length, 1 + 1615 * 3);
  assert.equal(csv[2].split(',')[6], 'D01');
  for (const badAt of [46, bin.length - 3]) {
    const bad = bin.slice();
    bad[badAt] ^= 1;
    assert.throws(() => D.unpack(bad));
  }
  assert.throws(() => D.unpack(bin.slice(0, -1)));
  checkFormat(data);
  checkTiming();
  const f = S.analyze(series[0], { linear: true }),
    g = S.analyze(series[1], { from_s: 0.2, to_s: 4.8 });
  close(f.sample_Hz, 1e6 / 3100, 0.01);
  close(f.resolution_Hz, 0.2, 0.001);
  for (const [p, hz, v] of [
    [f.peaks[0], 49.87, 0.004],
    [f.peaks[1], 100.125, 0.001],
    [g.peaks[0], 13.16, 37e-6],
  ]) {
    close(p.Hz, hz, 0.01);
    close(p.peak_V, v, 0.01 * v);
    console.log('simulated / measured Hz and Vpk', hz, p.Hz, v, p.peak_V);
  }
  assert.deepEqual(S.analyze(series[2]).peaks, []);
  const flat = { ...series[2], v: new Float64Array(1615) };
  assert.deepEqual(S.analyze(flat).peaks, []);
  const uniform = {
    t: Uint32Array.from({ length: 1024 }, (_, i) => 1000 * i),
    v: Float64Array.from({ length: 1024 }, (_, i) => (i % 2 ? 0.01 : -0.01)),
    code: new Int32Array(1024),
  };
  const fny = S.analyze(uniform);
  close(fny.amp.at(-1), 0.01, 1e-8);
  assert.equal(fny.nyquist_Hz, 500);
  uniform.v.fill(0);
  uniform.code[1] = 8388607;
  const clipped = S.analyze(uniform);
  assert.equal(clipped.clipped, 1);
  assert(clipped.warnings.some((w) => /Clipping/.test(w)));
  assert.throws(() => S.analyze(series[0], { to_s: 0.01 }), /32/);
  for (let j = 350; j < series[0].t.length; j++) series[0].t[j] += 20000;
  assert.throws(() => S.analyze(series[0]), /gap/);
  assert(S.analyze(series[0], { from_s: 2 }).n > 900);
  console.log(
    'PASS record CRC, order, signed input, mixed gains, CSV, timing, two tones, DC, Nyquist, saturation and gap controls',
  );
}
if (require.main === module) test();
module.exports = simulated;
