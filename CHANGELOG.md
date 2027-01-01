# Changes

## 3.0.0-rc.1 · 2027-01-01

First public source release. The acquisition board and the host tools can be used separately. The example came from a 2.0.0 prototype. See [bench evidence](docs/validation.md) for the measured conditions and outstanding checks.

- Replayed DAQ261/3 files retain the original signed ADC codes and per-conversion timestamps. The bilingual viewer includes a five-second example, channel toggles, skew, selectable intervals, timestamp-aware amplitude spectra and CSV export.
- The CLI supports a single capture submission, catalog lookup, boot-bound recovery, stop, chunk verification and exclusive output creation. Host and browser readers check format limits, checksums and time order.
- The 3.x firmware starts with Wi-Fi disabled on a fresh board. An offline USB wizard configures an access point and up to two LANs. All network API calls require credentials. The maintenance token is separate. OTA is opt-in.
- New module wiring, data format, API, security and bench validation guides accompany host, firmware logic and browser tests.

### Moving from a prototype

Export every record before replacing firmware. Check the partition scheme and use a compatible spare board for evaluation. Configure the new profile over USB. Existing prototype credentials are not imported. Older unrelated settings may remain in flash. Update clients to use `X-Token` and the current boot ID. The 3.x wizard requires a setup-capable 3.x device. Existing DAQ261/3 recordings remain readable offline.
