# Acquisition API

Use the [CLI](cli.md) for routine work. This reference is for clients speaking directly to firmware 3.x. See [first connection](setup.md) for provisioning and [security](../SECURITY.md) for the trust model.

## Identity and lifetime

Successful JSON responses carry `ok=true`, `device="daq261"`, `protocol=2`, `schema=3`, `fw`, `uptime_s` and `boot` (16 lowercase hexadecimal digits). Identify a recording by **board, boot, numeric ID and run tag**. IDs begin at 1 and restart at boot. Raw data and the catalog live in volatile PSRAM.

The physical USB CDC and UART0 interfaces accept one UTF-8 line per request at 115200 baud, with LF termination. Wait for the JSON line before sending another command. Opening a port may reset the board. Physical access is privileged.

After provisioning, HTTP on port 80 serves the capture interface at `/`. Every API request requires the acquisition token in `X-Token`, except the administrator routes below which require a distinct token. Never include secrets in URLs. HTTP POST and raw reads require the current `boot` query parameter. Pin other reads using the same parameter. Disable redirects and avoid automatic retries of POST requests.

## Operations

Replace `B` with the boot ID, `I` with a run number, `O` with a zero-based frame offset and `N` with a positive count. Send JSON using `Content-Type: application/json`. Use `{}` for an empty settings object.

| HTTP | Serial line | Reply |
| --- | --- | --- |
| `GET /api/ping` | `ping` | Identity and uptime |
| `GET /api/config` | `config` | Supported inputs, gains, rates, `window_ready`, buffer limits and configuration flags |
| `GET /api/status` | `status` | `READY`, `SAMPLING` or `FAULT`, last error, free points, run count, Wi-Fi status and optional last single reading |
| `GET /api/wifi` | `wifi` | Mode, hostname and address information |
| `POST /api/sample?boot=B` | `sample JSON` | One frame under `sample.values`, no buffered run |
| `POST /api/run?boot=B` | `run JSON` | HTTP 202 on acceptance, run metadata and `id` |
| `GET /api/run?boot=B&id=I` | `result I` | Progress or terminal run result. Omit the ID to select the latest run |
| `GET /api/catalog?boot=B&before=I` | `status` and `result I` | HTTP returns up to 20 entries newest first. `before` is exclusive and defaults to `runs + 1` |
| `POST /api/run/stop?boot=B&id=I` | `stop I` | Requests cancellation of the current run. Poll for a terminal result |
| `GET /api/raw?boot=B&id=I&offset=O&count=N` | `block I O` | HTTP binary frames with `X-Frame-Offset` and `X-Frame-Count`. Serial returns Base64 in `base64` plus `offset` and `count` |
| — | `raw I O` | JSON frame arrays with alternating integer timestamps and codes |

WebSocket on port 81 accepts HTTP Basic authentication with username `daq261` and the acquisition token as password. A client receives a status event on connection and at acquisition transitions. Use HTTP for commands, polling progress and downloading records. The supplied browser page uses HTTP only.

## Request example

```json
{"channels":["D01","AIN2"],"sps":1000,"frames":1024,"run_id":"trial-01"}
```

The example requires the [correct differential bias](hardware.md#input-limits-and-channel-selection). The order of the channel list sets the order within every frame. A single selected input uses continuous conversion during a run. A one-frame sample and multichannel runs use single-shot conversions.

| Setting | Rules |
| --- | --- |
| `channels` | 1–4 of `AIN0`, `AIN1`, `AIN2`, `AIN3`, `D01`, `D23`, with no repeated physical pins. Defaults to all four single-ended inputs |
| `sps` | Integer 20, 330, 1000 or 2000. Defaults to 20 for a single reading and 1000 for a run |
| `seconds` or `frames` | Positive integer, run only. Choose one. Default 5 seconds. Seconds ≤ 3600. Frame targets require `frames × width ≤ min(600000, sps × 2000)` |
| `run_id`, `utc` | Optional run labels matching `[A-Za-z0-9][A-Za-z0-9._-]{0,39}`. Tags must be unique within a boot. The device generates missing tags. `utc` is supplied by the host |

The body limit is 400 bytes for `sample` and 800 for `run`. Use unique keys. The buffer admits up to 192 runs and 600,000 points in total. Each point uses 8 bytes. A frame takes one point per selected channel. A timed request needs `floor(seconds × sps × 1.05) + 2 × width` free points at submission. The final frame can extend past the target time. Export everything before restarting to free space.

## Reliable retrieval

1. Read `status`, verify identity and keep the boot ID. Choose a unique tag before sending `run` once. If the reply is lost, search the catalog for the same tag and boot. Paginate with the lowest returned ID as the next `before` until ID 1.
2. Wait until `active=false` on the matching run. While active, `n` counts complete frames and `latest` describes the most recent one. A stop request can leave a final frame in flight. An acquisition error can yield `ok=true` on the result query with `valid=false` on the measurement.
3. When `n>0`, read sequential blocks. Use at most 4,096 frames per HTTP request during acquisition. The serial `block` and `raw` commands return up to 192 and 32 **points** respectively, rounded down to whole frames. Advance by actual frame count.
4. Check every block's range and length, the full CRC32 and the [record invariants](format.md). Inspect `valid`, `error`, `quality`, `resyncs` and single-channel `continuous_ok`. A fault or stop still consumes a catalog slot. Preserve incomplete runs for diagnostics only.

Errors carry `ok=false` and an `error` code. Treat human-readable `msg` as optional. HTTP 400 indicates a malformed request, 401 a credential or role mismatch, 404 an unknown endpoint or run, 409 a conflict such as `wrong_boot`, `busy`, `duplicate` or `full`, 416 an invalid raw range and 500 a resource or storage problem. Consult the [troubleshooting table](hardware.md#troubleshooting) for ADC faults.

## Optional maintenance

The [USB wizard](setup.md) leaves maintenance disabled. A serial profile can specify a separate `admin` token. Only this token grants `GET /api/maint`, `POST /api/maint/web?boot=B` and `POST /api/reboot?boot=B`. A custom page has full access to any credentials entered into it. Install only reviewed code. The limit is 44 KiB of HTML beginning with `<!doctype html>` sent as `text/plain`. Send `{}` to restore the embedded page. Physical serial supports `maint` and `web reset`.

The [maintenance helper](../tools/web.sh) uses Bash, curl and jq. Set `DAQ_ADMIN_FILE` to a private file containing only the maintenance token and `DAQ_URL` to the trusted board origin. Use `bash tools/web.sh status` to inspect, `install` to write the generated page or `reset` to restore the built-in version.

Administration cannot interrupt an active capture. Remote reboot, OTA, and serial profile replacement are blocked once this boot has any run. OTA also requires `ota=true`, an administrator token and a connected LAN. The service uses ArduinoOTA on port 3232. Keep it disabled for normal operation. A power cycle or hardware reset always clears the buffer.
