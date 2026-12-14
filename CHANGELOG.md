# @comapeo/qa

## 0.1.0

### Minor Changes

- [`ab2dc8a`](https://github.com/digidem/comapeo-qa/commit/ab2dc8a0c99d08b242b148cec202062e9f5cca45) - Watch each phone's crash log during a run and report when the app crashed, warn about app versions older than the supported one, and write an HTML report and a zip with serials, IP addresses and device names replaced by labels.

- [`ab2dc8a`](https://github.com/digidem/comapeo-qa/commit/ab2dc8a0c99d08b242b148cec202062e9f5cca45) - Add `comapeo-qa prepare` and `doctor`: download adb, a Java runtime and Maestro into the tool's cache, checked against pinned checksums, and use an installed copy instead when it is new enough. Maestro is started through Java directly.

- [#1](https://github.com/digidem/comapeo-qa/pull/1) [`e47120b`](https://github.com/digidem/comapeo-qa/commit/e47120ba845e2c79fcabfa8ef5bf41f1e55c3f7c) - Add the `exchange` scenario: after the invite, each phone adds an observation, both exchange, and each checks it has both.

- [`ab2dc8a`](https://github.com/digidem/comapeo-qa/commit/ab2dc8a0c99d08b242b148cec202062e9f5cca45) - Running `comapeo-qa` with no arguments starts a guided wizard: connect and choose phones, check them, choose and install a build, pick a scenario, run it and read the report.

### Patch Changes

- [#1](https://github.com/digidem/comapeo-qa/pull/1) [`60986ef`](https://github.com/digidem/comapeo-qa/commit/60986efef16e44dcf5f09e8608856d7da0b12a50) - Retry a flow once when Maestro fails before any step runs (for example "Failure calling service package: Broken pipe").

- [#4](https://github.com/digidem/comapeo-qa/pull/4) [`110f6d9`](https://github.com/digidem/comapeo-qa/commit/110f6d9c3d1e7d3be2e93dbbc70acd99bc51810d) - Keep the backslashes in an APK path typed or dragged into the wizard on Windows.
