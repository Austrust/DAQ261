// This module runs only on a host. Times are per-channel DRDY timestamps in us.
const Spectrum = (() => {
  const data = typeof module !== 'undefined' ? require('./record.js') : DAQ;
  const tau = 2 * Math.PI;
  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      while (j & bit) {
        j ^= bit;
        bit >>= 1;
      }
      j ^= bit;
      if (i < j) {
        const x = re[i];
        re[i] = re[j];
        re[j] = x;
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const w = tau / size,
        cs = Math.cos(w),
        sn = -Math.sin(w),
        half = size / 2;
      for (let base = 0; base < n; base += size) {
        let a = 1,
          b = 0;
        for (let j = base; j < base + half; j++) {
          const k = j + half,
            x = a * re[k] - b * im[k],
            y = a * im[k] + b * re[k];
          re[k] = re[j] - x;
          im[k] = im[j] - y;
          re[j] += x;
          im[j] += y;
          const old = a;
          a = old * cs - b * sn;
          b = old * sn + b * cs;
        }
      }
    }
  }
  function analyze(s, opts = {}) {
    const { t, v } = s,
      from = opts.from_s ?? 0,
      to = opts.to_s ?? Infinity;
    data.check(s.valid !== false, 'A spectrum requires a valid, complete run');
    data.check(
      Number.isFinite(from) && from >= 0 && typeof to === 'number' && to > from,
      'Invalid analysis interval',
    );
    data.check(Number.isInteger(t.length) && t.length <= 600000, 'Invalid series length');
    let a = 0,
      b = t.length;
    // Compare in seconds. Multiplying a decimal bound by 1e6 can lose an endpoint.
    while (a < b && t[a] / 1e6 < from) a++;
    while (b > a && t[b - 1] / 1e6 > to) b--;
    const n = b - a;
    data.check(n >= 32, 'Select at least 32 samples');
    const st = data.stats(s, a, b),
      dt = (t[b - 1] - t[a]) / (n - 1),
      fs = 1e6 / dt;
    let jitter = 0,
      minGap = Infinity,
      sumT = 0,
      sumT2 = 0,
      sumTV = 0;
    for (let j = a; j < b; j++) {
      const x = (t[j] - t[a]) / (t[b - 1] - t[a]) - 0.5;
      sumT += x;
      sumT2 += x * x;
      sumTV += x * (v[j] - st.mean_V);
      if (j > a) {
        const gap = t[j] - t[j - 1];
        minGap = Math.min(minGap, gap);
        jitter += (gap - dt) ** 2;
      }
    }
    const rmsDt = Math.sqrt(jitter / (n - 1));
    data.check(
      st.max_gap_us <= 2.5 * dt && rmsDt <= 0.25 * dt,
      'Large gap or excessive jitter. Select a shorter uninterrupted interval.',
    );
    const slope = opts.linear ? sumTV / (sumT2 - (sumT * sumT) / n) : 0;
    // Interpolate onto an equally spaced grid spanning the original sample times.
    const len = 2 ** Math.ceil(Math.log2(n * 2)),
      re = new Float64Array(len),
      im = new Float64Array(len);
    let sumW = 0,
      k = a + 1;
    for (let i = 0; i < n; i++) {
      const stamp = t[a] + i * dt;
      while (k < b - 1 && t[k] < stamp) k++;
      const y = v[k - 1] + ((v[k] - v[k - 1]) * (stamp - t[k - 1])) / (t[k] - t[k - 1]);
      const weight = 0.5 - 0.5 * Math.cos((tau * i) / (n - 1));
      sumW += weight;
      re[i] = weight * (y - st.mean_V - slope * (i / (n - 1) - 0.5 - sumT / n));
    }
    fft(re, im);
    const bin = fs / len,
      res = fs / n,
      amp = new Float64Array(len / 2 + 1);
    let highest = 0;
    for (let i = 0; i < amp.length; i++) {
      amp[i] = (Math.hypot(re[i], im[i]) * (i && i !== len / 2 ? 2 : 1)) / sumW;
      highest = Math.max(highest, amp[i]);
    }
    const warnings = [];
    if (s.interrupted) warnings.push('Single-channel continuity lost during the run. Inspect timing.');
    if (st.clipped) warnings.push('Clipping may distort harmonics and amplitudes.');
    else if (st.near_rail) warnings.push('At least one sample is near full scale.');
    if (st.max_gap_us > 1.5 * dt || minGap < 0.5 * dt || rmsDt > 0.05 * dt)
      warnings.push('Uneven sampling. Check timestamps and peak estimates.');
    // Identify candidates only. Reject DC drift, the Nyquist edge and weak sidelobes.
    const noise = [];
    for (let j = 1; j < amp.length - 1; j += Math.max(1, Math.floor(amp.length / 4096)))
      noise.push(amp[j]);
    noise.sort((x, y) => x - y);
    const floor = noise[noise.length >> 1],
      minAmp = Math.max(1e-14, floor * 6, highest * 0.035);
    const peaks = [];
    for (let m = 0; m < 5; m++) {
      let i = 0,
        Hz = 0;
      for (let j = Math.ceil((2 * len) / n); j < amp.length - 1 - len / n; j++) {
        if (amp[j] < minAmp || (i && amp[j] <= amp[i]) || amp[j] < amp[j - 1] || amp[j] <= amp[j + 1])
          continue;
        // Check the interpolated frequency, which can cross the low-frequency guard.
        const l = Math.log(amp[j - 1] + 1e-30),
          c = Math.log(amp[j]),
          r = Math.log(amp[j + 1] + 1e-30);
        const shift = Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / (l - 2 * c + r) || 0)),
          candidate = (j + shift) * bin;
        if (
          candidate >= 2 * res &&
          candidate < fs / 2 - res &&
          peaks.every((p) => Math.abs(p.Hz - candidate) >= 2 * res)
        ) {
          i = j;
          Hz = candidate;
        }
      }
      if (!i) break;
      // Fit a tone at the candidate frequency to the actual nonuniform samples.
      // This reduces interpolation loss in the peak estimate near the band edge.
      let xx = 0,
        xy = 0,
        yy = 0,
        xv = 0,
        yv = 0;
      for (let j = a; j < b; j++) {
        const u = (t[j] - t[a]) / (t[b - 1] - t[a]),
          w = 0.5 - 0.5 * Math.cos(tau * u);
        const ang = tau * Hz * (t[j] - t[a]) * 1e-6,
          x = Math.cos(ang),
          y = Math.sin(ang),
          z = v[j] - st.mean_V - slope * (u - 0.5 - sumT / n);
        xx += w * x * x;
        xy += w * x * y;
        yy += w * y * y;
        xv += w * x * z;
        yv += w * y * z;
      }
      const det = xx * yy - xy * xy;
      if (det <= Number.EPSILON * xx * yy) {
        warnings.push('Peak fit is ill-conditioned.');
        break;
      }
      const peak_V = Math.hypot(xv * yy - yv * xy, yv * xx - xv * xy) / det;
      peaks.push({ Hz, peak_V });
    }
    return {
      ...st,
      first_us: t[a],
      last_us: t[b - 1],
      jitter_rms_us: rmsDt,
      nyquist_Hz: fs / 2,
      resolution_Hz: res,
      bin_Hz: bin,
      fft_size: len,
      linear: !!opts.linear,
      peaks,
      warnings,
      amp,
    };
  }
  function* csv(f) {
    yield 'channel,Hz,peak_V\r\n';
    let rows = '';
    for (let j = 0; j < f.amp.length; j++) {
      rows += `${f.channel},${j * f.bin_Hz},${f.amp[j]}\r\n`;
      if (rows.length > 65536) {
        yield rows;
        rows = '';
      }
    }
    if (rows) yield rows;
  }
  return { analyze, csv };
})();
if (typeof module !== 'undefined') module.exports = Spectrum;
