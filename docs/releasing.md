# Verify a download or prepare a release

## Verify a download

Download `SHA256SUMS` and the files you need from the same [release](https://github.com/Austrust/DAQ261/releases). On Linux, run `sha256sum --check --ignore-missing SHA256SUMS` in the download directory. Confirm an `OK` line for each file you intend to use. On macOS, run `shasum -a 256 analysis.html` and compare the result with the matching line. On Windows, use `Get-FileHash -Algorithm SHA256 .\analysis.html` in PowerShell. Substitute the relevant filename.

These checks detect accidental changes. To cross-check the release against trusted source, use the corresponding tag and reproduce the files below. GitHub adds the source archives separately.

## Reproduce the standalone files

With Node.js 20 or later, run the following command at the root of a clean checkout or extracted source archive.

```sh
node tools/release.cjs
```

The [script](../tools/release.cjs) checks version links, generated pages, the sample digest and documentation links. It creates `dist/v<version>/` with the analyzer, USB setup page, bench record and checksum list. It refuses an existing output directory. It never publishes files. To compare with downloaded assets, run the checksum command from the download directory using the newly generated manifest.

## Maintainer checklist

1. Match the firmware version in [main.cpp](../src/main.cpp), [changes](../CHANGELOG.md) and both [English](../README.md) and [Chinese](../README.zh-CN.md) download links. Keep the evidence for each hardware revision distinct. Document any migration, partition or credential changes.
2. Review the public diff, including sample metadata and screenshots. Regenerate the pages and run the [relevant tests](../CONTRIBUTING.md). Confirm all three [CI jobs](https://github.com/Austrust/DAQ261/actions/workflows/ci.yml) passed for the exact commit. Verify the tag is unused.
3. Stage from that commit. Create a release targeting its full SHA and attach only the four files above. Mark candidates as prereleases. Include a link to the matching [bench procedure](validation.md) and identify any untested configurations. Review [third-party terms](../THIRD_PARTY.md) before considering binary distribution.
4. Download all four assets anonymously into an empty directory. Check `sha256sum --check SHA256SUMS`, compare the manifest to the staged copy and confirm the remote tag resolves to the tested commit. Leave published tags and artifacts intact when making corrections.
5. To update the [demo](https://austrust.github.io/DAQ261/), check out the current `gh-pages` branch in a separate worktree. Copy the tested `host/analysis.html` to `index.html` and update `LICENSE` if needed. Keep `.nojekyll`. Verify that the branch contains exactly those three files. Commit and push normally. Once deployed, compare the HTTPS response byte for byte with the staged analyzer and check the example in a fresh browser.
