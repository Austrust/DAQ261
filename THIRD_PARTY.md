# Dependencies and reuse

The [MIT license](LICENSE) covers the DAQ261 code, original documentation, drawings, screenshots and example capture in this repository. The standalone browser pages include the license text. The host CLI uses Node.js built-ins. The signal processing code runs locally without a runtime package install.

PlatformIO downloads the firmware dependencies separately. Review the licenses in the resolved packages before redistributing firmware or a modified library.

| Component | Use | Upstream terms |
| --- | --- | --- |
| [ArduinoJson 6.21.6](https://github.com/bblanchon/ArduinoJson/tree/v6.21.6) | JSON objects and validation | MIT |
| [arduinoWebSockets 2.7.3](https://registry.platformio.org/libraries/links2004/WebSockets) | Read-only status events | LGPL-2.1, see [upstream](https://github.com/Links2004/arduinoWebSockets) for included components |
| [Arduino core for ESP32](https://github.com/espressif/arduino-esp32) | Board support, HTTP, Wi-Fi and USB | LGPL-2.1 or later, with separately licensed components |
| [ESP-IDF](https://github.com/espressif/esp-idf) | System services and drivers | Apache-2.0 and component-specific terms |

The [build configuration](platformio.ini) selects the PlatformIO platform and libraries. A distributed image may entail notices, corresponding source and the means to relink with modified LGPL libraries. This project distributes source and standalone host tools. Its wiring diagram describes connections between modules. Consult the manufacturers for module designs, data sheets and product names.
