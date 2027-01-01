# First connection

Fresh DAQ261 3.x firmware starts in **USB-only mode**. To keep it that way, send `config` and `status` as separate lines at 115200 baud or use the [USB CLI](cli.md). No network account or token is needed for serial acquisition.

**Save recordings before plugging in USB or opening a serial port.** Either action can reset a development board. A reset erases every run in RAM. Disconnect external signals and electrodes before attaching a computer. Use a data cable and close any other serial monitor.

## Enable the web interface

1. Open the downloaded [setup page](../host/setup.html) from disk in desktop Chrome or Edge with Web Serial enabled. Use a trusted local copy. If browser policy blocks serial on local files, serve the directory on `localhost` or use the terminal method below.
2. Confirm a reset is safe. Choose the DAQ261 port. The wizard reads `config` and `status` and displays the firmware and boot ID. It requires 3.x, `provisioning=1`, `READY` and zero runs. If runs exist, export them first and restart the board deliberately.
3. For a direct connection, keep the hotspot enabled. Generate **two different secrets**. The hotspot password connects your computer to Wi-Fi. The acquisition token unlocks the web interface and API. Save both privately, for example in a password manager. The wizard only copies a value when you click **Copy**. Clear the system clipboard afterward.
4. Optionally add one or two existing 2.4 GHz Wi-Fi networks. Keep the hotspot enabled for fallback. Each board on a LAN needs a unique hostname.
5. Confirm replacement and click **Apply and restart** once. The wizard checks the same board and boot again. A successful write replaces all network settings and credentials, clears custom web content, disables remote maintenance and OTA, and reboots. The page clears its fields. Settings accepted means the board saved the configuration. Check connectivity separately.

| Mode | Where to connect |
| --- | --- |
| Hotspot only | Join the configured hostname (default `daq261`) with the hotspot password. Open `http://192.168.4.1/`. |
| LAN | Join the same network and open `http://daq261.local/` or substitute the chosen hostname. If mDNS fails, read `wifi` over serial and use the returned IP address. |
| LAN with fallback | The board tries each LAN for about 12 seconds before starting its hotspot. It retries periodically and stops the hotspot when it obtains a LAN address. |

Enter the **acquisition token** on the board page. Confirm the status and available space before recording. Network transport uses plain HTTP, so use an isolated, trusted network. Physical serial access allows configuration replacement. Treat the device and its flash as sensitive.

## Serial terminal alternative

Use a trusted terminal with local echo, logging and command history disabled. Send UTF-8 lines ending in LF at 115200 baud. Never paste actual credentials into a shell command, issue or support transcript.

1. Send `config`, then `status`. Check `ok=true`, `device=daq261`, `protocol=2`, `schema=3`, firmware 3.x and a matching 16-character lowercase hexadecimal `boot`. Check `provisioning=1` in `config` and `state=READY`, `runs=0` in `status`.
2. Replace **every** angle-bracketed placeholder below in your private serial terminal. Each command including the entire JSON object occupies one line. The simplest hotspot configuration is

   ```text
   provision <boot> {"token":"<unique-acquisition-token>","ap":"<unique-hotspot-password>"}
   ```

   To use a LAN with fallback, you can send this form instead

   ```text
   provision <boot> {"hostname":"daq261","token":"<unique-acquisition-token>","ap":"<unique-hotspot-password>","networks":[{"ssid":"<network-name>","password":"<network-password>"}]}
   ```

3. Expect `ok=true`, the same `boot` and `reboot=true`. Wait for restart and check `config` and `wifi`. If the reply is lost, check the current state before deciding whether to send a new command. A missing reply can follow a successful write.

The JSON object must fit in 1024 bytes. Omit unused optional fields. Configure at least one hotspot or LAN. These are full replacements, including any optional settings.

| Field | Rules |
| --- | --- |
| `token` | Required. 16–63 ASCII letters, digits, `.`, `_` or `-`. Generate a fresh random value. |
| `hostname` | Defaults to `daq261`. Use 1–32 lowercase ASCII letters, digits or interior hyphens. This is also the hotspot name. |
| `ap` | Hotspot password, 8–63 printable ASCII characters. Omit for LAN only. |
| `networks` | Up to two entries. Each has a distinct `ssid` of 1–32 UTF-8 bytes without control characters and a `password` of 8–63 printable ASCII characters. |
| `admin` | Optional separate maintenance token with the same syntax as `token`. Neither token may equal a Wi-Fi password. |
| `ota` | Boolean, default `false`. Set `true` only with `admin` and a trusted LAN. The wizard omits both options. |

## Recovery

- **No port or no reply** — Check the cable, port permissions and other serial monitors. After a reset, wait for the board to boot before trying again.
- **No hotspot** — Check `wifi` via USB. A successful LAN connection turns off the fallback hotspot. A LAN-only configuration never starts one.
- **Lost token** — Save data over USB if needed. With zero runs, configure new credentials using the wizard. Existing secrets cannot be read back through it.
- **Return to USB only** — After the same checks, send `unprovision <boot>` over the physical serial port using the current boot ID. This clears the active 3.x profile and custom web page, then restarts. It does not securely erase flash or remove unrelated legacy profiles.
