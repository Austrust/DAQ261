// Self-contained offline viewer. Both the example and new files go through
// the same decoder. No device request, browser storage or third-party assets.
$('snapshot').hidden = true;
let spectrum = null,
  frequencyAxis = null,
  filename = '',
  demo = false,
  skew = null;
const messages = {
  'Single-channel continuity lost during the run. Inspect timing.': '单路连续采集曾中断，请核对时标。',
  'Clipping may distort harmonics and amplitudes.': '存在削顶，谐波与幅值可能失真。',
  'At least one sample is near full scale.': '存在接近满量程的样本。',
  'Uneven sampling. Check timestamps and peak estimates.': '采样不均匀，请核对时标和谱峰。',
  'Peak fit is ill-conditioned.': '拟合条件差，无法可靠估计谱峰。',
  'Select at least 32 samples': '所选范围至少需要 32 点。',
  'Invalid analysis interval': '请检查分析时段。',
  'Large gap or excessive jitter. Select a shorter uninterrupted interval.':
    '采样缺口或间隔抖动过大，请选择更短的连续时段。',
  'A spectrum requires a valid, complete run': '提前结束的记录仅供波形排查，请改用完整记录。',
  'Payload CRC32 mismatch. Read the run again.': '原码 CRC32 不符，请重新读取该段。',
  'Incomplete DAQ261 header': 'DAQ261 文件头不完整。',
  'Invalid prefix or metadata CRC32': '文件头或元数据 CRC32 不符。',
  'Unsupported DAQ261 record': '不支持该记录格式。',
  'Invalid time order or signed 24-bit code': '时间顺序或有符号 24 位原码异常。',
};
const localized = (message) => (zh && Object.hasOwn(messages, message) ? messages[message] : message);
function refreshLabels() {
  text('network', tr('Offline · local only', '离线 · 本机处理'));
  text(
    'source',
    demo
      ? tr(
          'USB bench demo · Uncalibrated. Input wiring and the origin of the peaks are unknown.',
          'USB 台面样例 · 输入接法和谱峰来源未确认，电压未标定。',
        )
      : filename,
  );
  if (record) {
    if (skew != null) {
      const first = record.series[0].name,
        last = record.series.at(-1).name;
      text(
        'skew',
        `${first} → ${last} · ` +
          tr(
            `Median data-ready spacing within a frame is ${skew} µs. Inputs were scanned in sequence.`,
            `同帧首末通道的数据就绪时差中位数为 ${skew} µs。各路按顺序转换。`,
          ),
      );
    } else text('skew', '');
    analyze();
  }
}
function plotFFT() {
  if (!spectrum || !record) return;
  const f = spectrum,
    log = $('vertical').value === 'log';
  const limit = Math.min(f.nyquist_Hz, Number($('maxHz').value) || f.nyquist_Hz);
  const up = Math.min(f.amp.length - 1, Math.floor(limit / f.bin_Hz));
  const amp = (i) => (log ? 20 * Math.log10(Math.max(f.amp[i], 1e-12)) : f.amp[i] * 1e6);
  let lo = 0,
    hi = log ? -240 : 0;
  for (let j = 0; j <= up; j++) {
    hi = Math.max(hi, amp(j));
    lo = Math.min(lo, amp(j));
  }
  if (log) lo = Math.max(lo, hi - 120);
  if (hi <= lo) hi = lo + 1;
  const a = axes('freq', 0, limit, lo, hi + 0.07 * (hi - lo), limit < 1 ? 4 : 2),
    { c, X, Y } = a;
  frequencyAxis = { ...a, up };
  cross('freqCanvas');
  text(
    'axisF',
    f.channel + ' · ' + (log ? tr('dB re 1 V peak', 'dB re 1 V 峰值') : tr('µV peak', 'µV 峰值')),
  );
  c.lineWidth = 1.4;
  c.strokeStyle = light[+$('channel').value];
  c.beginPath();
  for (let i = 0; i <= up;) {
    const x = X(i * f.bin_Hz);
    let y = amp(i++);
    while (i <= up && Math.floor(X(i * f.bin_Hz)) === Math.floor(x)) y = Math.max(y, amp(i++));
    c.lineTo(x, Y(Math.max(lo, y)));
  }
  c.stroke();
  text(
    'binCursor',
    `${fmt(f.sample_Hz, 3)} Sa/s · ${f.n} ${tr('samples', '点')} · ${tr('Bin width', 'FFT 栅格')} ${fmt(f.bin_Hz, 5)} Hz`,
  );
  const peaks = f.peaks.filter((p) => p.Hz <= limit);
  $('peaks').replaceChildren();
  if (!peaks.length) text('peaks', tr('No candidate peaks in this range.', '当前范围未检测到候选谱峰。'));
  for (const peak of peaks) {
    const chip = document.createElement('span'),
      freq = document.createElement('b');
    freq.textContent = `${fmt(peak.Hz, 3)} Hz`;
    chip.appendChild(freq);
    chip.appendChild(document.createTextNode(`${fmt(peak.peak_V * 1e6, 2)} µV`));
    $('peaks').appendChild(chip);
  }
}
$('freq').onpointerleave = () => cross('freqCanvas');
$('freq').onpointerdown = $('freq').onpointermove = (e) => {
  if (!spectrum || !frequencyAxis) return;
  const { l, r, x1, up, X } = frequencyAxis,
    i = Math.min(up, Math.max(0, Math.round((((e.offsetX - l) / (r - l)) * x1) / spectrum.bin_Hz)));
  cross('freqCanvas', X(i * spectrum.bin_Hz));
  text(
    'binCursor',
    `${fmt(i * spectrum.bin_Hz, 5)} Hz · ${fmt(spectrum.amp[i] * 1e6, 4)} ${tr('µV peak', 'µV 峰值')}`,
  );
};
function clearSpectrum() {
  spectrum = frequencyAxis = null;
  $('specPanel').hidden = true;
  $('freqCSV').disabled = true;
  $('freqCSV').onclick = null;
  for (const id of ['peaks', 'fftInfo', 'warn']) text(id, '');
}
function analyze() {
  clearSpectrum();
  if (!record) return;
  try {
    const r = record.r;
    DAQ.check($('fftForm').checkValidity(), tr('Check the numeric inputs.', '请检查输入的数字。'));
    const opts = {
      from_s: +$('from').value,
      to_s: $('to').value === '' ? Infinity : +$('to').value,
      linear: $('trend').value === 'linear',
    };
    const f = Spectrum.analyze(record.series[+$('channel').value], opts);
    DAQ.check(
      !$('maxHz').value || +$('maxHz').value >= f.bin_Hz,
      tr('Minimum plot limit is ', '频率显示上限至少为 ') + f.bin_Hz.toPrecision(5) + ' Hz',
    );
    spectrum = f;
    text(
      'fftInfo',
      `${fmt(f.first_us / 1e6, 5)}–${fmt(f.last_us / 1e6, 5)} s · ${tr('Window spacing', '时窗频率间隔')} ${fmt(f.resolution_Hz, 5)} Hz · ` +
        `${tr('Nyquist', '奈奎斯特频率')} ${fmt(f.nyquist_Hz, 3)} Hz · ${tr('RMS jitter', '间隔抖动 RMS')} ${fmt(f.jitter_rms_us, 2)} µs`,
    );
    const alerts = f.warnings.map(localized);
    if (r.meta.sps === 20)
      alerts.push(tr('The 20 SPS filter rejects 50/60 Hz.', '20 SPS 档抑制 50/60 Hz 工频。'));
    text('warn', alerts.join(' '));
    $('specPanel').hidden = false;
    plotFFT();
    $('freqCSV').disabled = false;
    $('freqCSV').onclick = () =>
      download(
        `${r.boot}-${r.id}-${f.channel}-${f.first_us}-${f.last_us}us-${f.linear ? 'linear' : 'mean'}.csv`,
        [...Spectrum.csv(f)],
      );
  } catch (error) {
    clearSpectrum();
    text('warn', localized(error.message));
  }
}
$('fftForm').onsubmit = (e) => {
  e.preventDefault();
  analyze();
};
for (const id of ['trend', 'channel', 'vertical', 'from', 'to', 'maxHz']) $(id).onchange = analyze;
for (const id of ['from', 'to', 'maxHz']) $(id).oninput = clearSpectrum;
$('useZoom').onclick = () => {
  if (!selection) return;
  $('from').value = selection.x0;
  $('to').value = selection.x1;
  analyze();
};
$('reset').onclick = () => {
  $('from').value = $('to').value = $('maxHz').value = '';
  analyze();
};
window.addEventListener('resize', plotFFT);

function medianSpacing(series) {
  if (series.length === 1) return null;
  const last = series.at(-1).t,
    delta = series[0].t.map((t, i) => last[i] - t).sort();
  return (delta[delta.length >> 1] + delta[(delta.length - 1) >> 1]) / 2;
}
let ticket = 0;
const exampleBytes = Uint8Array.from(atob(exampleB64), (c) => c.charCodeAt(0));
const exampleMeta = DAQ.unpack(exampleBytes).r;
async function openFile(file) {
  if (!file) return;
  const id = ++ticket;
  clearView();
  clearSpectrum();
  filename = '';
  demo = false;
  skew = null;
  text('source', '');
  text('skew', '');
  note(tr('Checking recording…', '正在核对记录…'));
  try {
    DAQ.check(file.size <= 4816384, tr('File exceeds 4,816,384 bytes.', '文件超过 4,816,384 字节。'));
    const buf = await file.arrayBuffer();
    if (id !== ticket) return;
    const data = DAQ.unpack(buf);
    demo = ['boot', 'id', 'crc32'].every((k) => data.r[k] === exampleMeta[k]);
    filename = file.name || '';
    skew = medianSpacing(data.series);
    // Zoom only the demo waveform so individual cycles remain visible. The
    // spectrum starts from the full interval on every new recording.
    $('scale').value = 'ac';
    show(data, demo ? '16' : '1');
    $('analysis').hidden = false;
    $('channel').replaceChildren();
    data.series.forEach((s, i) => $('channel').add(new Option(s.name, i)));
    $('from').value = $('to').value = $('maxHz').value = '';
    refreshLabels();
  } catch (error) {
    if (id === ticket) {
      clearView();
      clearSpectrum();
      text('source', '');
      note(localized(error.message), true);
    }
  }
}
$('file').onchange = (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  return openFile(file);
};
$('example').onclick = () => openFile(new Blob([exampleBytes]));
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  $('drop').className = 'hover';
});
window.addEventListener('dragleave', () => {
  $('drop').className = '';
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  $('drop').className = '';
  return openFile(e.dataTransfer.files[0]);
});
refreshLabels();
$('example').onclick();
