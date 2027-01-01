# DAQ261 command line

Run these commands from the repository root with Node.js 20 or newer. No npm packages are needed. `node host/daq.cjs --help` lists all commands.

## Try the example offline

```sh
node host/daq.cjs report examples/bench-4ch.daq
node host/daq.cjs csv examples/bench-4ch.daq > readings.csv
node host/daq.cjs spectrum examples/bench-4ch.daq AIN0 0.5 4.5 > spectrum.csv
```

The [sample](../examples/bench-4ch.daq) contains 1,612 frames from a four-channel bench capture. Each channel measured about 322.25 samples/s at the 2,000 SPS setting. The inputs were uncalibrated. See [hardware and wiring](hardware.md) before applying a signal.

`report` emits JSON. `csv` exports one row per conversion. `spectrum` writes the single-sided spectrum in volts peak to stdout and a JSON summary to stderr. `report` and `spectrum` accept optional start and end times in seconds relative to the run start. The analysis removes a linear trend and uses the recorded data-ready timestamps. If the selected interval cannot be analyzed, `report` returns `spectrum_error` and explicitly labels any fallback statistics as `full_record`.

## Choose a connection

### HTTP

Use a trusted, isolated network. The board serves HTTP in clear text. Any observer on the link could read the token and measurements. Check the origin before using it. The CLI sends `X-Token` on **every** HTTP request, including the initial ping. It refuses redirects.

```sh
export DAQ_TOKEN_FILE="$HOME/.config/daq261/token"
export DAQ_URL=http://daq261.local
node host/daq.cjs status
node host/daq.cjs config
```

Set the file path to your private **acquisition** token file from [board setup](setup.md). The file holds 16–63 ASCII letters, digits, dots, underscores or hyphens with an optional final newline. Keep it outside the repository and restrict access to your account. Never put a secret in a URL or command argument. `DAQ_URL` defaults to the address above. You can specify the board's IP or a trusted HTTPS proxy origin instead. Paths, credentials and query strings are rejected.

### USB on Linux

`DAQ_URL=usb` bypasses Wi-Fi and the token file. Close serial monitors first. Verify the USB port and make sure the host ground is safe for the circuit. An adapter can reset some boards when opened and erase all buffered runs. Test the connection before collecting irreplaceable data.

```sh
export DAQ_URL=usb
export DAQ_PORT=/dev/ttyACM0   # Replace with your verified port
node host/daq.cjs status
```

The Bash helper requires `realpath`, `flock`, `stty` and read/write permission. A persistent `/dev/serial/by-id/` link is preferable. It must resolve to a `ttyACM` or `ttyUSB` device. Setting `DAQ_SERIAL` also checks `ID_SERIAL_SHORT` with `udevadm` and `awk`. There is no default port. The helper checks the device protocol and boot on each open. USB commands lack the atomic HTTP boot check, so keep the same board connected and powered throughout a run.

## Record a signal

```sh
node host/daq.cjs sample '{"channels":["AIN0"],"sps":20}'
node host/daq.cjs capture '{"channels":["AIN0"],"sps":2000,"frames":8192,"run_id":"trial-01"}' trial.daq
node host/daq.cjs report trial.daq
```

`sample` reads one frame. `capture` submits once, waits for completion, verifies the blocks and CRC32, and writes a new [record](format.md). It refuses an existing output path. Shell redirection for CSV files can still overwrite files. Use `-` in place of JSON to read a settings object from stdin.

- Choose `AIN0` through `AIN3` or differential pairs `D01` and `D23`. Each pin can appear only once. A frame contains one conversion for each selected channel in order.
- `sps` selects the ADC setting of 20, 330, 1000 or 2000. Select `seconds` **or** `frames` for a run. With `{}`, a run uses all four inputs at 1000 SPS for 5 seconds. An empty sample request uses 20 SPS.
- `run_id` is a tag unique within one boot. Start with an ASCII letter or digit and use up to 40 letters, digits, dots, underscores or hyphens. The CLI supplies a tag if omitted. `utc` is a host label, not a clock synchronization measurement.

## Recover without triggering a second measurement

If the connection drops, **keep the board powered**. `capture` prints a recovery command to stderr before submitting. Use the boot ID and tag in that command even if you never received the numeric run ID. Do not repeat the original capture request.

```sh
node host/daq.cjs list
# Replace BOOT with the 16-character boot ID and 1 with the intended run number.
node host/daq.cjs recover BOOT trial-01 recovered.daq
node host/daq.cjs result 1
node host/daq.cjs pull 1 copy.daq BOOT
```

`list` returns `{boot, entries}` for the current boot, newest first. `recover` matches exactly one tag. `pull ID OUT.daq [BOOT]` selects by number. Include `BOOT` to prevent an ID reused after reset from matching. Both retrieval commands wait for an active run to finish. To explicitly request cancellation, use `node host/daq.cjs stop 1 BOOT`, then check `result 1`. Interrupting the CLI alone leaves the board running. A stopped capture can retain complete frames with `valid=false`.

| Exit | Meaning |
| ---: | --- |
| 0 | Command completed. Inspect the returned quality fields and warnings. |
| 1 | Invalid input, permission, connection, device, analysis or integrity error. |
| 2 | Unknown command or wrong argument count. |
| 3 | Saved a record with `valid=false`, a continuity warning or a resynchronization. |
