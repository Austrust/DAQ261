# Reproduce the timing report

The bundled [four-channel record](../examples/bench-4ch.daq) contains 1,612 complete scans from the R6 prototype running firmware **2.0.0**. Run the following command from the repository root with Node.js 20 or newer. It needs no device, network connection or extra packages.

```sh
node tools/timing.cjs
```

Pass a path as the only argument to inspect another record. The [tool](../tools/timing.cjs) uses the [record reader](../host/record.js) to verify the metadata and data checksums, frame layout and timestamp order before calculating statistics. It reports stored frames even for an incomplete run or a recorded continuity fault, with a warning and exit code 3. A single frame provides no rate estimate.

```text
1612 frames | 2000 SPS setting | DRDY timestamps
Channel             Sa/s  Max gap (us)
AIN0              322.25          3620
AIN1              322.25          3671
AIN2              322.25          3620
AIN3              322.25          3703

Within-frame delay from AIN0 (us)
Channel              Min        Median           Max
AIN1                 770           771           968
AIN2                1540          1543          1846
AIN3                2310          2315          2699
```

## How to interpret the numbers

The ADS1220 converts one channel at a time. `sps` selects an ADC setting. For each channel, the tool calculates the observed sample rate as `(N − 1) × 1,000,000 / (last_us − first_us)` and finds the largest interval between consecutive points. For each scan, it subtracts the first channel's timestamp from each later channel's timestamp. The table reports the minimum, median and maximum of those differences over all scans. The reference follows the configured scan order.

In the sample, AIN3 becomes ready a median **2.315 ms** after AIN0. Treating the two as simultaneous could introduce an apparent phase offset of `360° × 50 Hz × 0.002315 s = 41.67°` for a 50 Hz tone. This is a timing calculation. Measuring phase response requires a shared reference signal and accounting for the analog and digital filters. Each timestamp marks the local data-ready interrupt. It carries neither a synchronized wall clock nor an exact analog sampling instant.

At 322.25 Sa/s, half the mean sample rate is about 161 Hz. Use that as a planning guide. Irregular timing, ADC filtering and the analog circuit affect the usable band. Limit out-of-band energy before conversion to prevent aliasing. Resampling cannot undo aliasing or turn a scan into simultaneous sampling.

## Historical bench results

One [R6 prototype](hardware.md#what-changes-on-the-r6-prototype), USB powered, firmware 2.0.0. Four-channel scans used AIN0 through AIN3 in order. Their rates below are for AIN0 and their largest gaps are the worst across all four channels. The durations are requested windows. A timed run finishes the last scan.

| Input | ADC setting (SPS) | Window (s) | Points per channel | Observed Sa/s | Largest gap (µs) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Four single-ended | 20 | 5 | 26 | 5.04 | 198,838 |
| Four single-ended | 330 | 5 | 370 | 73.91 | 14,206 |
| Four single-ended | 1000 | 5 | 923 | 184.58 | 6,085 |
| Four single-ended | 2000 | 5 | 1,612 | 322.25 | 3,703 |
| AIN1 continuous | 2000 | 45 | 87,427 | 1,942.82 | 554 |

Only the four-channel 2000 SPS record is included for replay. Its 6,448 raw points have a payload CRC32 of `179580829` in decimal. The source wiring was undocumented. Peaks near 50 and 100 Hz have unknown origins. The 45-second run recorded no long gaps or resynchronizations. A board-local HTTP loopback check matched all 699,416 bytes in that run.

These observations cover short captures on one earlier build. They establish neither wireless throughput nor long-term reliability. The current firmware and direct module wiring need fresh measurements. The 24-bit output format alone gives no guarantee of accuracy or effective resolution.

## Test your own build

Decide which voltage range, source impedance, frequency band, error, noise and timing limits your application needs **before** measuring. Record the firmware revision, module and front end, supply, grounding, cable lengths, temperature, warm-up, channel order, gain, ADC setting, duration and reference instrument uncertainty. Stay inside the [input limits](hardware.md#input-limits-and-channel-selection) throughout.

| Check | Procedure | Report |
| --- | --- | --- |
| Timing and recovery | Repeat the five windows above. Compare idle and busy network conditions. Disconnect the host during one run, keep the board powered and retrieve the same run after reconnecting. | Frame counts, per-channel rates, worst gaps, skew, resynchronizations and checksum results. Record wall-clock transfer duration separately. |
| Noise and offset | For a single-ended zero, join the selected input to AVSS. For a differential zero, tie both inputs to the same quiet mid-bias. Repeat after warm-up at each intended rate, with radio off and on. | Mean offset, RMS about the mean, peak-to-peak voltage, sample count and observation time. Preserve the unfiltered data. |
| DC gain and linearity | Apply several independently verified voltages spanning the working range in both directions. Reverse differential polarity while maintaining common mode. Allow settling before each capture. | Measured minus reference voltage at each point. Fit offset and slope, then report residuals at separate check points. |
| Frequency response | Apply a clean sine with suitable DC bias. Hold its measured amplitude constant and sweep within the intended band. Capture multiple cycles at each frequency. | Measured amplitude relative to the input versus frequency. Include the filter, window, amplitude convention and actual per-channel rate. |
| Loading and crosstalk | Drive one input with a tone. Hold the others at known DC through representative impedances. Repeat with the tone off, vary source impedance and swap the driven channel. | DC shifts and the tone amplitude on each quiet channel relative to the driven amplitude. Include the noise floor. |
| Stability | Repeat captures over the intended session length. Export before resetting or filling memory. Log supply changes and temperature alongside the runs. | Drift, failed requests, interrupted segments and any gaps between captures. |

Keep the original `.daq` files and a separate log of reference readings. Inspect `valid`, `resyncs`, `quality`, clipping and, for single-channel runs, `continuous_ok`. A matching checksum verifies the saved bytes. Evaluate the electrical and timing results separately against your declared limits.
