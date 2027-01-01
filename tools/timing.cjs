#!/usr/bin/env node
// Report data-ready timing directly from a DAQ261 record, before any resampling.
const fs = require('node:fs');
const path = require('node:path');
const { unpack, stats } = require('../host/record.js');

function delays(first, channel) {
  // Use a new array so sorting the offsets never reorders a waveform.
  const offsets = channel.t.map((t, i) => t - first.t[i]);
  offsets.sort(); // Uint32Array sorts numerically.
  const n = offsets.length;
  const median = (offsets[Math.floor((n - 1) / 2)] + offsets[Math.floor(n / 2)]) / 2;
  return [offsets[0], median, offsets[n - 1]];
}

function report({ r, series }) {
  const reference = series[0];
  console.log(`${r.n} frames | ${r.meta.sps} SPS setting | DRDY timestamps`);
  const row = (label, ...values) =>
    console.log(label.padEnd(10) + values.map((value) => String(value).padStart(14)).join(''));
  row('Channel', 'Sa/s', 'Max gap (us)');
  for (const channel of series) {
    const { sample_Hz, max_gap_us } = stats(channel);
    row(channel.name, r.n > 1 ? sample_Hz.toFixed(2) : 'n/a', r.n > 1 ? max_gap_us : 'n/a');
  }

  if (series.length > 1) {
    console.log(`\nWithin-frame delay from ${reference.name} (us)`);
    row('Channel', 'Min', 'Median', 'Max');
    for (const channel of series.slice(1)) row(channel.name, ...delays(reference, channel));
  }
  if (!r.valid || r.continuous_ok === false || r.resyncs > 0) {
    console.error('Caution: incomplete capture or continuity fault. Timing covers stored frames only.');
    process.exitCode = 3;
  }
}

function main(args) {
  if (args.length > 1 || ['-h', '--help'].includes(args[0])) {
    console.log('Usage: node tools/timing.cjs [file.daq] (default: bundled four-channel sample)');
    if (args.length > 1) process.exitCode = 2;
    return;
  }
  const file = args[0] ?? path.join(__dirname, '../examples/bench-4ch.daq');
  const info = fs.statSync(file);
  if (!info.isFile() || info.size > 4_816_384) throw Error('Expected a DAQ261 record file');
  report(unpack(fs.readFileSync(file)));
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`Timing report failed: ${error.message}`);
  process.exitCode = 1;
}
