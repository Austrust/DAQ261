# Contribute to DAQ261

English and Chinese reports are welcome. 欢迎用中文提交问题、实测报告和改进建议。

One especially useful contribution is a repeatable [bench result](docs/validation.md#test-your-own-build) on an independent module build. Include your revision, module type, circuit, reference, rate and timing observations. Mark simulations and earlier firmware versions clearly. Share only measurements you are free to publish. Use the [security channel](SECURITY.md) for sensitive reports.

## Change the host tools

Use Node.js 20 or newer. Edit [the shared panel](host/panel.html), [capture client](host/capture.js), [viewer](host/viewer.js), [record reader](host/record.js) or [spectral analysis](host/spectrum.js), then regenerate both standalone pages. The [USB wizard](host/setup.html) is a separate source file. Keep the English and Chinese controls aligned.

```sh
node tools/build.cjs
node tools/build.cjs --check
node tests/distribution.cjs
node tests/signal.cjs
node tests/cli.cjs
node tests/setup.cjs
node tests/ui.cjs
node tools/timing.cjs
```

`DAQ_OUT` selects a separate output root for generation and UI tests. Commit both generated pages when the source changes. Test data and transports are synthetic except for the included bench example. These tests never contact a board.

The optional real browser check uses Chrome and Playwright Core. To run it from a POSIX shell with installed Chrome, use a temporary dependency directory. Set `CHROME_BIN` if Chrome is outside `/usr/bin/google-chrome`.

```sh
deps=$(mktemp -d)
npm install --prefix "$deps" --no-save --ignore-scripts playwright-core@1.66.1
NODE_PATH="$deps/node_modules" node tests/browser.cjs
```

## Change the firmware

The [driver](include/ads1220.h) timestamps DRDY edges. [Capture logic](include/window.h) publishes complete frames, [plan validation](include/plan.h) checks channel order and resource limits, and [configuration](include/settings.h) validates profiles. Maintain the separation between acquisition and host analysis. Preserve the meaning of archived files across changes.

```sh
pio run -e esp32s3
mkdir -p build
for test in settings plan; do
  g++ -std=c++17 -Wall -Wextra -Werror -Iinclude -I.pio/libdeps/esp32s3/ArduinoJson/src "tests/$test.cpp" -o "build/$test" && "build/$test" || exit 1
done
```

The [CI workflow](.github/workflows/ci.yml) documents the build environment. No hardware is attached to CI. Use [the wiring guide](docs/hardware.md) for electrical checks and test changes to the ADC path on real hardware when possible. State which tests you ran and what remains unverified.

To reproduce the standalone downloads or update the public demo, follow the [release checklist](docs/releasing.md).

## Submit a change

- Keep a pull request focused. Explain the impact on existing records, connections and measurements. Add a failing example for bug fixes, using generated signals when possible.
- Use the repository formatting rules for C++ and JavaScript. Keep the host runtime dependency-free. Check `git diff --check` and review the staged filenames and contents before publishing.
- Keep profiles, secrets, logs, private data, build directories and images of device flash out of Git. Inspect any screenshots for identifying information.
- By contributing, you agree to license your original contribution under the [project license](LICENSE). Identify third-party material and its license separately.
