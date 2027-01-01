// Dependency-free DAQ261 format, shared by browsers and Node.js.
const DAQ = (() => {
  const table = Uint32Array.from({ length: 256 }, (_, i) => {
    for (let b = 0; b < 8; b++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
    return i;
  });
  function crc(bytes) {
    let sum = -1;
    for (let i = 0; i < bytes.length; i++) sum = (sum >>> 8) ^ table[(sum ^ bytes[i]) & 255];
    return (sum ^ -1) >>> 0;
  }
  function check(ok, why) {
    if (!ok) throw Error(why);
  }
  const nameOK = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(s);
  const uint = (x) => Number.isSafeInteger(x) && x >= 0;
  const maxHeader = 16384,
    maxPoints = 600000;
  function validate(r) {
    check(
      r &&
        r.ok === true &&
        r.device === 'daq261' &&
        r.protocol === 2 &&
        r.schema === 3 &&
        r.type === 'run' &&
        r.format === 'u32le_us,i32le_code' &&
        r.timing === 'DRDY_us',
      'Unsupported DAQ261 record',
    );
    const m = r.meta,
      c = m?.channels;
    check(
      typeof r.boot === 'string' &&
        /^[a-f0-9]{16}$/.test(r.boot) &&
        uint(r.id) &&
        r.id > 0 &&
        nameOK(m?.run_id) &&
        (m.utc === undefined || nameOK(m.utc)),
      'Invalid run identifier',
    );
    check(
      Array.isArray(c) &&
        c.length >= 1 &&
        c.length <= 4 &&
        Array.isArray(m.gains) &&
        m.gains.length === c.length &&
        r.frame_bytes === 8 * c.length &&
        m.reference_V === 2.048,
      'Invalid frame or reference',
    );
    let mask = 0;
    for (const [i, v] of c.entries()) {
      const bit = typeof v === 'string' && { AIN0: 1, AIN1: 2, AIN2: 4, AIN3: 8, D01: 3, D23: 12 }[v];
      check(
        Number.isInteger(bit) && !(mask & bit) && m.gains[i] === (v[0] === 'D' ? 64 : 1),
        'Invalid channel or gain',
      );
      mask |= bit;
    }
    check(
      uint(r.n) &&
        r.n > 0 &&
        r.n * c.length <= maxPoints &&
        uint(r.start_us) &&
        [20, 330, 1000, 2000].includes(m.sps),
      'Invalid sample count, rate or start time',
    );
    check(
      (m.frames === undefined ||
        (uint(m.frames) &&
          m.frames >= r.n &&
          m.frames * c.length <= maxPoints &&
          (!r.valid || m.frames === r.n))) &&
        (m.seconds === undefined ||
          (m.frames === undefined && uint(m.seconds) && m.seconds > 0 && m.seconds <= 3600)),
      'Invalid capture target',
    );
    check(
      (r.resyncs === undefined || uint(r.resyncs)) &&
        (r.continuous_ok === undefined || typeof r.continuous_ok === 'boolean') &&
        (r.error == null || (typeof r.error === 'string' && (!r.valid || !r.error))),
      'Invalid run status',
    );
  }
  function finished(r, bytes) {
    check(
      r.active === false && typeof r.valid === 'boolean' && bytes.length === r.n * r.frame_bytes,
      'Incomplete run or incorrect byte count',
    );
    check(crc(bytes) === r.crc32, 'Payload CRC32 mismatch. Read the run again.');
  }
  function scan(r, bytes, partial, series) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let prev = 0;
    for (let pos = 0; pos < bytes.length; pos += 8) {
      const t = view.getUint32(pos, true),
        x = view.getInt32(pos + 4, true);
      check(t > prev && x >= -8388608 && x <= 8388607, 'Invalid time order or signed 24-bit code');
      prev = t;
      if (series) {
        const s = series[(pos / 8) % series.length],
          i = Math.floor(pos / r.frame_bytes);
        s.t[i] = t;
        s.code[i] = x;
        s.v[i] = x / (4096000 * s.gain);
      }
    }
    if (!partial) check(prev === r.duration_us && uint(r.start_us + prev), 'Invalid end time');
  }
  function decode(r, bytes, partial = false) {
    validate(r);
    check(
      bytes instanceof Uint8Array &&
        bytes.length > 0 &&
        bytes.length % r.frame_bytes === 0 &&
        bytes.length <= r.n * r.frame_bytes,
      'Incomplete frame data',
    );
    if (!partial) finished(r, bytes);
    const n = bytes.length / r.frame_bytes;
    const series = r.meta.channels.map((name, i) => ({
      name,
      gain: r.meta.gains[i],
      valid: !partial && r.valid,
      interrupted: r.continuous_ok === false || r.resyncs > 0,
      t: new Uint32Array(n),
      code: new Int32Array(n),
      v: new Float64Array(n),
    }));
    scan(r, bytes, partial, series);
    return { r, bytes, series, partial };
  }
  function pack({ r, bytes, partial }) {
    check(!partial && bytes instanceof Uint8Array, 'Read the complete run first');
    validate(r);
    finished(r, bytes);
    scan(r, bytes, false);
    const enc = new TextEncoder(),
      meta = enc.encode(JSON.stringify(r));
    const prefix = enc.encode('DAQ261/3 ' + crc(meta).toString(16) + '\n');
    check(prefix.length + meta.length < maxHeader, 'Record header too large');
    const out = new Uint8Array(prefix.length + meta.length + 1 + bytes.length);
    out.set(prefix);
    out.set(meta, prefix.length);
    out[prefix.length + meta.length] = 10;
    out.set(bytes, prefix.length + meta.length + 1);
    return out;
  }
  function unpack(buf) {
    check(
      (buf instanceof Uint8Array || buf instanceof ArrayBuffer) &&
        buf.byteLength <= maxHeader + 8 * maxPoints,
      'Expected a DAQ261 file of at most 4816384 bytes',
    );
    const bytes = new Uint8Array(buf),
      header = bytes.subarray(0, maxHeader);
    const a = header.indexOf(10),
      b = header.indexOf(10, a + 1);
    check(a > 0 && a < 32 && b > a + 1, 'Incomplete DAQ261 header');
    const dec = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }),
      meta = bytes.subarray(a + 1, b);
    check(
      dec.decode(bytes.subarray(0, a)) === 'DAQ261/3 ' + crc(meta).toString(16),
      'Invalid prefix or metadata CRC32',
    );
    return decode(JSON.parse(dec.decode(meta)), bytes.subarray(b + 1));
  }
  function stats(s, start = 0, end = s.t.length) {
    const n = end - start;
    check(
      uint(start) &&
        uint(end) &&
        n > 0 &&
        end <= s.t.length &&
        s.t.length <= maxPoints &&
        s.t.length === s.v.length &&
        s.t.length === s.code.length,
      'Invalid sample range',
    );
    let mean = 0,
      m2 = 0,
      min = Infinity,
      max = -Infinity,
      gap = 0,
      near = 0,
      clip = 0;
    for (let i = start; i < end; i++) {
      const v = s.v[i],
        delta = v - mean;
      check(
        Number.isFinite(v) && uint(s.t[i]) && (i === start || s.t[i] > s.t[i - 1]),
        'Invalid voltage or time order',
      );
      mean += delta / (i - start + 1);
      m2 += delta * (v - mean);
      min = Math.min(min, v);
      max = Math.max(max, v);
      if (i > start) gap = Math.max(gap, s.t[i] - s.t[i - 1]);
      if (Math.abs(s.code[i]) >= 8304721) near++;
      if (s.code[i] === 8388607 || s.code[i] === -8388608) clip++;
    }
    const hz = n >= 2 ? (1e6 * (n - 1)) / (s.t[end - 1] - s.t[start]) : null;
    return {
      channel: s.name,
      n,
      mean_V: mean,
      ac_rms_V: Math.sqrt(m2 / n),
      min_V: min,
      max_V: max,
      pp_V: max - min,
      sample_Hz: hz,
      max_gap_us: gap,
      near_rail: near,
      clipped: clip,
    };
  }
  function* csv({ r, series, partial }) {
    check(!partial, 'Read the complete run first');
    yield 'boot,id,run_id,valid,start_us,frame,channel,gain,t_us,code,V,near_rail\r\n';
    let chunk = '';
    const prefix = [r.boot, r.id, r.meta.run_id, +r.valid, r.start_us].join(',') + ',';
    for (let i = 0; i < r.n; i++) {
      for (const s of series)
        chunk +=
          prefix +
          [i, s.name, s.gain, s.t[i], s.code[i], s.v[i], +(Math.abs(s.code[i]) >= 8304721)].join(',') +
          '\r\n';
      if (chunk.length > 65536) {
        yield chunk;
        chunk = '';
      }
    }
    if (chunk) yield chunk;
  }
  return { crc, check, validate, decode, pack, unpack, stats, csv };
})();
if (typeof module !== 'undefined') module.exports = DAQ;
