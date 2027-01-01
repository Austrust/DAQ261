# DAQ261

[![CI](https://github.com/Austrust/DAQ261/actions/workflows/ci.yml/badge.svg)](https://github.com/Austrust/DAQ261/actions/workflows/ci.yml) · [简体中文](README.zh-CN.md) · **[Try the demo](https://austrust.github.io/DAQ261/)** · [Downloads](https://github.com/Austrust/DAQ261/releases) · [Wiring](docs/hardware.md) · [CLI](docs/cli.md)

**Record low-voltage signals with an ESP32-S3 and an ADS1220. Keep the raw code and a timestamp for every conversion.** Inspect the waveform, timing gaps and spectrum later in a single HTML file, even with the board unplugged.

The four inputs share one ADC. On the example bench run at the 2,000 SPS setting, each input delivered **322.25 samples/s**. AIN3 followed AIN0 by **2.315 ms** within a typical scan. That delay alone corresponds to about 42° at 50 Hz. DAQ261 preserves the timing so you can see it and account for it.

[![DAQ261 replaying four voltage traces and displaying measured rates, gaps and AC RMS](docs/viewer.png)](https://austrust.github.io/DAQ261/)

## Try it without hardware

[Open the five-second example](https://austrust.github.io/DAQ261/). GitHub Pages serves the viewer once. The browser analyzes files locally without uploading them. For offline use, download [analysis.html](https://github.com/Austrust/DAQ261/releases/download/v3.0.0-rc.1/analysis.html) and open it directly, or open [host/analysis.html](host/analysis.html) from a local copy.

1. Toggle channel cards to isolate a trace. Point at the waveform to compare the nearest samples and their timestamps.
2. Choose **Spectrum**. AIN0 has candidate peaks around 50 and 100 Hz. Their physical source is unknown. The initial 16× zoom affects the waveform. The spectrum uses the full record until you select another interval.
3. Save the `.daq` recording, export raw or spectral CSV, or drop another recording onto the page. The viewer checks CRC32, frame length and timestamp order.

Prefer a terminal? With Node.js 20+ you can reproduce the timing table and export data without installing packages.

```sh
git clone https://github.com/Austrust/DAQ261.git
cd DAQ261
node tools/timing.cjs
node host/daq.cjs report examples/bench-4ch.daq
node host/daq.cjs csv examples/bench-4ch.daq > readings.csv
```

**Release status** — 3.0.0-rc.1 is a source prerelease. The [example](examples/bench-4ch.daq) is an uncalibrated, 1,612-frame capture from a prototype running 2.0.0. The new firmware and the direct module wiring still need hardware validation. See [measurements and test procedure](docs/validation.md).

## Build a recorder

> **Non-isolated, common ground.** Never connect mains or an unknown source. Single-ended inputs span a nominal 0–2.048 V relative to AVSS. Differential mode spans ±32 mV with both pins biased inside 1.30–1.95 V. Review the [electrical limits](docs/hardware.md#input-limits-and-channel-selection) before connecting any signal.

1. **Wire the modules.** Use an ESP32-S3 N16R8 (16 MB flash and 8 MB octal PSRAM) and a 3.3 V ADS1220 module with a dedicated DRDY pin. Follow the [diagram and first reading](docs/hardware.md). Keep external inputs disconnected during programming.
2. **Build and flash.** Install [PlatformIO Core](https://docs.platformio.org/en/latest/core/installation/index.html) (CI uses 6.2.0). Run these commands from the repository root. The generated board page is included. The first build downloads the toolchain and libraries.

   ```sh
   pio run -e esp32s3
   pio device list
   # Only on the intended, compatible board. Replace the example port.
   pio run -e esp32s3 -t upload --upload-port /dev/ttyACM0
   ```

   Uploading replaces the firmware and writes the [partition table](partitions.csv). Export previous recordings first. Use a spare compatible board for initial tests. The [environment](platformio.ini) selects DIO flash and native USB CDC.
3. **Check USB first.** Open a serial terminal at 115200 baud with LF line endings. Send `config` then `status`. Look for `window_ready=true`, `state=READY` and `free_points=600000`. The first boot leaves Wi-Fi off. After following the safe cell test in the wiring guide, send `sample {"channels":["AIN0"],"sps":20}`.
4. **Save a run.** On Linux close the serial terminal and use the [CLI](docs/cli.md) below. To use the web interface, download [setup.html](https://github.com/Austrust/DAQ261/releases/download/v3.0.0-rc.1/setup.html), open it locally in desktop Chrome or Edge and follow [USB setup](docs/setup.md). Use an isolated network. The board serves plain HTTP.

   ```sh
   export DAQ_URL=usb DAQ_PORT=/dev/ttyACM0
   node host/daq.cjs capture '{"channels":["AIN0"],"sps":330,"seconds":5,"run_id":"cell-01"}' cell.daq
   node tools/timing.cjs cell.daq
   ```

## How a run works

One selected channel runs continuously. Multiple channels are converted in order. Choose `AIN0`–`AIN3` or two differential pairs `D01`, `D23` without sharing pins. Choose 20, 330, 1000 or 2000 SPS and a duration or frame count. The board stores complete frames in PSRAM, up to 600,000 conversions across 192 runs per boot. The host handles spectral analysis.

**Export before reset or power loss.** Some USB adapters reset the board when opened. If a connection drops during a capture, leave the board powered and [retrieve the same run](docs/cli.md#recover-without-triggering-a-second-measurement) by boot ID and tag. Check clipping, gaps and continuity alongside the checksum.

| I want to… | Start here |
| --- | --- |
| Verify gain, rate, drift or channel skew | [Bench protocol](docs/validation.md) |
| Automate a capture or integrate a client | [CLI](docs/cli.md) · [HTTP and serial API](docs/api.md) |
| Decode raw data or interpret a peak | [File format and spectrum method](docs/format.md) |
| Report a board result or change the code | [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changes](CHANGELOG.md) |

[MIT](LICENSE) for DAQ261 code, documentation, illustrations and the example. [Dependency licenses](THIRD_PARTY.md) apply separately.
