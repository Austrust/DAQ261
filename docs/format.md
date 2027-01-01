# Reading DAQ261/3 recordings

A `.daq` file holds one run. It contains the capture settings, device status and
an ordered stream of ADC codes with individual timestamps. The browser and CLI
use the same [decoder](../host/record.js). You can inspect the
[five-second recording](../examples/bench-4ch.daq) without a board.

```sh
node host/daq.cjs report examples/bench-4ch.daq
node host/daq.cjs csv examples/bench-4ch.daq > points.csv
node tests/signal.cjs
```

## File layout

| Order | Bytes | Meaning |
| --- | --- | --- |
| 1 | ASCII `DAQ261/3`, a single space, 1–8 lowercase hex digits and LF | CRC32 of the exact bytes of line 2, excluding its LF. The writer omits leading zeros. |
| 2 | One UTF-8 JSON object followed by LF | Terminal `run` response. The `crc32` field contains the unsigned decimal CRC32 of the binary payload. |
| 3 | `n × frame_bytes` binary bytes | Frames in acquisition order, with no separator or trailer. |

LF is one byte `0x0a`. Read the first two delimiters only. A payload can
contain any byte, including LF. The header, including both delimiters, fits
in 16,384 bytes. The current reader accepts at most 600,000 conversions, so
the largest file is 4,816,384 bytes. Reject oversized inputs before allocating
sample arrays.

Both checksums use CRC-32/ISO-HDLC (IEEE, as in zlib). The check value for the
ASCII bytes `123456789` is `0xcbf43926`. Verify the original JSON bytes before
parsing. Reordering JSON keys or adding whitespace changes the covered bytes.
CRC32 detects accidental corruption. It provides no proof
of origin or measurement accuracy.

## Decoding a frame

One frame contains one conversion per channel, in `meta.channels` order.
`n` counts frames. `frame_bytes` equals `8 × len(meta.channels)`. For frame
`i` and channel index `j`, both zero-based, start at payload offset
`i × frame_bytes + 8 × j`.

| Relative offset | Type | Field |
| --- | --- | --- |
| 0 | `uint32` little-endian | `t_us`, elapsed microseconds from the run start to the ADC data-ready interrupt |
| 4 | `int32` little-endian | `code`, sign-extended 24-bit ADC code in the range −8,388,608 through 8,388,607 |

All `t_us` values are strictly increasing across the entire stream, including
between channels in the same frame. `duration_us` matches the last timestamp.
`start_us + t_us` gives a time on this board's clock since boot. It does not
synchronize multiple boards or describe the analog filter's group delay.
`meta.utc`, when present, is a host-supplied label. Both `meta.run_id` and
`meta.utc` have 1–40 ASCII characters. They start with a letter or digit,
followed by letters, digits, dots, underscores or hyphens. `boot` contains
16 lowercase hexadecimal digits. `id` is a positive integer.

Calculate the nominal ADC pin voltage as `code × meta.reference_V / (8388608 × gain)`.
Schema 3 uses `meta.reference_V = 2.048`. Each entry in `meta.gains` corresponds
to the same position in `meta.channels`.

| Name | Input | Gain |
| --- | --- | ---: |
| `AIN0` through `AIN3` | One pin relative to AVSS | 1 |
| `D01` | AIN0 minus AIN1 | 64 |
| `D23` | AIN2 minus AIN3 | 64 |

A pin may appear only once per frame. For example, `D01,AIN3,AIN2` is valid.
The same frame cannot contain `D01` and `AIN0`. Differential readings use one
ADC conversion. Subtracting two sequential single-ended readings introduces a
time offset. See the [input limits](hardware.md) before connecting a source.

### Independent reader checklist

The pseudo-code below uses half-open byte ranges. Check all lengths, types and
channel combinations. Treat missing or inconsistent required fields as errors.

```text
require file_size <= 4816384
first, json, payload = split_at_first_two_LF(file, header_limit=16384)
require first == ascii("DAQ261/3 " + lower_hex(crc32(json)))
r = parse_json(strict_utf8(json))
require r.ok == true and r.active == false and is_boolean(r.valid)
require (r.device, r.protocol, r.schema, r.type) == ("daq261", 2, 3, "run")
require (r.format, r.timing) == ("u32le_us,i32le_code", "DRDY_us")
width = length(r.meta.channels)
require 1 <= width <= 4 and length(r.meta.gains) == width
require integer(r.n) and 1 <= r.n <= floor(600000 / width)
require r.frame_bytes == 8 * width and size(payload) == r.n * r.frame_bytes
require crc32(payload) == r.crc32
previous = 0
for k in 0 ..< r.n * width
    t    = uint32_le(payload[8*k : 8*k+4])
    code = int32_le(payload[8*k+4 : 8*k+8])
    require t > previous and -8388608 <= code <= 8388607
    previous = t
    append(series[r.meta.channels[k % width]], (t, code))
require previous == r.duration_us
```

For the supplied four-channel recording, expect 1,612 frames, 51,584 payload
bytes and payload CRC32 `179580829`. The first conversion is AIN0 at 825 µs,
code `6321626`, or about 1.543366 V nominally. The last timestamp is
5,002,377 µs. These values test decoding. The input wiring and voltage accuracy
of this recording are unverified.

## Download and quality checks

1. Identify the run by the device's `boot` string, numeric `id` and
   `meta.run_id` label. Check the same identifiers after any reconnect. IDs
   start over at reboot and the board loses buffered data on power loss.
2. Wait for `active=false`. A run can end early and contain usable whole frames.
   Save those for inspection when `n > 0`, preserving `valid=false` and `error`.
   The analyzer requires a valid run. A partial download has no complete payload
   checksum and cannot be archived as a verified recording.
3. For HTTP, request `/api/raw` with `boot`, `id`, `offset` and `count`. Offsets
   and counts are in **frames**. Check `X-Frame-Offset`, `X-Frame-Count` and byte
   length for each block. Concatenate in sequence and verify the complete payload
   CRC32 against the terminal response. For USB, concatenate the decoded bytes of
   each Base64 block before checking the same checksum.
4. Inspect `valid`, `continuous_ok`, `resyncs` and `quality` separately. `valid`
   indicates completion of the requested capture. Single-channel continuity may
   still be lost. Inspect per-channel maximum gaps and counts of near-rail and
   clipped values. The host recomputes these statistics from the samples.
   `near_rail` counts samples with `abs(code) >= 8304721`. `clipped` counts
   samples exactly at either signed 24-bit limit.

`meta.sps` is the ADC setting (20, 330, 1000 or 2000). A time-limited run ends
after the last complete frame reaches `meta.seconds`. A frame-limited run
requests `meta.frames`. For scans, each channel's effective sample rate depends
on conversion and switching times. The CSV export writes one row per conversion
and retains the original frame index. Keep the `.daq` file for the full metadata
and checksums.

## Interpreting host spectra

The [analyzer](../host/spectrum.js) selects a single channel and an inclusive
time interval in seconds. For `N` selected points, it uses the mean spacing
`dt = (last_us − first_us) / (N − 1)` and `Fs = 1e6 / dt`. It refuses fewer
than 32 points, a maximum gap above `2.5 × dt` or RMS interval jitter above
`0.25 × dt`. It warns about uneven intervals, run-level continuity issues and
clipping. A shorter, uninterrupted interval can help isolate a timing gap.

The host removes the mean or a fitted linear trend, uses linear interpolation
onto a uniform grid spanning the observed times, applies a Hann window and
zero-pads to a power of two. The one-sided spectrum reports sine **peak volts**.
DC and the Nyquist endpoint are not doubled. FFT grid spacing `Fs / fft_size`
can be much finer than the record spacing `Fs / N`. Padding adds no observation
time. The Nyquist limit alone cannot establish usable analog bandwidth.

Up to five candidate peaks are estimated by interpolation around spectral maxima
and a weighted sinusoidal fit at the original timestamps. The exported spectrum
contains the FFT grid values, which can differ from fitted amplitudes. Tones near
DC or Nyquist, close neighbors and weak peaks can be missed. Check for aliasing,
transients, input loading and filter attenuation before assigning physical meaning
to a peak. The [validation guide](validation.md) describes bench checks.
