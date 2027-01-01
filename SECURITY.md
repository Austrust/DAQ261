# Security

Report a security issue through [GitHub private vulnerability reporting](https://github.com/Austrust/DAQ261/security/advisories/new). Include the affected revision, the connection type and a minimal reproduction using disposable settings. Avoid public issues for security reports. The current 3.x prerelease line receives fixes. Earlier prototype builds are outside the supported line.

## Before connecting

- Use a dedicated USB connection or a trusted, isolated Wi-Fi network. The board uses plaintext HTTP and WebSocket. A network observer may read or change traffic, including the served page and credentials. Keep the board off the public internet. Never forward its ports through a router.
- Serial access grants full control. Protect the physical board, flash and host. The default build stores a profile in NVS without flash encryption. Removing a profile or replacing the firmware cannot guarantee secure erasure.
- Use a distinct random acquisition token for each board. It allows readout, sampling, starting and stopping runs. Anyone with this token can view measurements and consume the volatile buffer. A boot ID prevents stale requests and has no secrecy requirement.
- Remote administration and OTA are disabled by default. An administrator can install code that reads data and credentials. Use a separate administrator secret, enable maintenance only on a controlled network and configure a fresh profile to remove it. See [API roles](docs/api.md).
- Export every required record before opening USB, rebooting or flashing. A reset destroys buffered data. CRC32 detects accidental changes. Authenticate the source of records and downloaded tools separately.

## Handling data

The standalone analysis and setup pages load no remote assets. For sensitive measurements, download a trusted release, check its hashes and open the pages locally. Disable extensions with unnecessary file or serial access. Browser password managers, the clipboard, shell history and terminal logs can retain secrets.

Review recordings before sharing. Headers can include host timestamps, user-supplied labels and boot identifiers. Raw signals may identify an experiment. Keep credentials, network names, device identifiers and private recordings out of commits, screenshots and reports. On suspected exposure, isolate the board, export important data safely and replace affected credentials through [USB setup](docs/setup.md). Rotate any exposed network passwords separately.
