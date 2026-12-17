# @comapeo/qa

[![npm version](https://img.shields.io/npm/v/@comapeo/qa.svg)](https://www.npmjs.com/package/@comapeo/qa)
[![CI](https://github.com/digidem/comapeo-qa/actions/workflows/test.yml/badge.svg)](https://github.com/digidem/comapeo-qa/actions/workflows/test.yml)

A guided tool for testing [CoMapeo mobile](https://github.com/digidem/comapeo-mobile) on two or more phones at once: inviting someone to a project, syncing, sharing a map. These are the things one phone, an emulator or a cloud device service can't check. It drives the phones with [Maestro](https://maestro.dev), so a tester only plugs the phones in and answers questions.

## What you need

- A Mac, Windows or Linux computer with [Node.js](https://nodejs.org) 22 or newer.
- Two Android phones with USB debugging turned on, connected by USB, on the same Wi-Fi network, unlocked and set to English.

You don't need adb, Java or Maestro installed. comapeo-qa uses your own copies when they are new enough, and otherwise downloads them (about 375 MB, once) into its own cache folder.

## Running it

```sh
npx @comapeo/qa
```

With no arguments it starts a wizard that:

1. checks the computer, downloading adb, Java and Maestro if needed;
2. waits for the phones and explains how to turn on USB debugging;
3. checks each phone: locked screen, language, battery, Wi-Fi;
4. asks which CoMapeo build to test (a recent release, an APK file or a download link) and installs it;
5. asks which scenario to run and which phone plays which part;
6. runs it, showing each step as it finishes;
7. shows what failed, with a screenshot and whether the app crashed, and writes a report.

**Testing clears CoMapeo's data on the phones.** Projects, observations and settings on them are deleted. The wizard asks you to type each phone's model before doing this.

The report is an HTML page and a zip in the run folder, ready to attach to an issue. In both, the phones' serial numbers, network addresses and names are replaced with labels such as "Phone A". Screenshots are included as taken, so look at them before posting the zip publicly.

## Commands

| Command                                    | What it does                                                  |
| ------------------------------------------ | ------------------------------------------------------------- |
| `comapeo-qa`                               | The wizard.                                                   |
| `comapeo-qa prepare`                       | Find adb, Java and Maestro, downloading any that are missing. |
| `comapeo-qa doctor`                        | Report which tools are ready, without downloading.            |
| `comapeo-qa run <scenario> --phones <A,B>` | Run a scenario without prompts, for scripts and CI.           |

`--out <dir>` sets where runs are saved (default `comapeo-qa-runs`). `--ignore-installed` uses only comapeo-qa's own copies of the tools. `comapeo-qa run --help` lists the rest.

The tools are cached in `~/Library/Caches/comapeo-qa` on macOS, `%LOCALAPPDATA%\comapeo-qa\Cache` on Windows and `~/.cache/comapeo-qa` on Linux. Set `COMAPEO_QA_CACHE` to use another folder, or `ADB` and `MAESTRO` to use specific copies of those tools.

## Scenarios

| Scenario              | Phones | What it checks                                                                         |
| --------------------- | ------ | -------------------------------------------------------------------------------------- |
| `invite`              | 2      | Phone A creates a project and invites Phone B, who joins.                              |
| `exchange`            | 2      | After the invite, each phone adds an observation and both sync.                        |
| `map`                 | 2      | After the invite, A imports a custom map and shares it with B.                         |
| `membership`          | 2      | B declines A's invite, accepts a second one, then A removes B and B is told.           |
| `three-phone-invites` | 3      | B, once invited, invites C. Then A and B both invite C, as a new device, at once.      |
| `three-phone-sync`    | 3      | B, once invited, invites C. A's data reaches C through B, then all three sync at once. |
| `three-phone-map`     | 3      | A shares a custom map with B, who passes it on to C.                                   |
| `three-phone`         | 3      | All of the above, and A and B offering C a map at once.                                |

The Maestro flows are in [`flows/`](flows): each is one step on one phone, and a scenario runs them on several phones in order.

A step that fails ends the scenario. Two known app bugs can cause that now and then: a map offer sent just as two phones swap connections is lost, and an invite not answered within 30 seconds fails on the inviter's phone.

## iOS simulators

On a Mac with Xcode, `run` also takes booted iOS simulators, named by UDID (`xcrun simctl list devices booted`). They find each other over the Mac's own network. Install a simulator build of CoMapeo on each first: in comapeo-mobile, `npm run prebuild:ios:e2e` and `npm run build:ios:e2e` make one. With Xcode 27 the second also needs `IPHONEOS_DEPLOYMENT_TARGET=16.4` added to its `xcodebuild` command.

```sh
comapeo-qa run exchange --phones <UDID>,<UDID> --app-id app.comapeo.rc
```

The map scenarios need Android, because they choose a file in the phone's file picker. The wizard and real iPhones aren't supported. It has been tried on iPhone 17 simulators with iOS 26.5; other screen sizes may not work, because one button is tapped by its position.

## Nightly runs

[`nightly.yml`](.github/workflows/nightly.yml) builds comapeo-mobile's `develop` branch every night and runs the two-phone scenarios on Android emulators, opening an issue when one fails. Pull requests that change the flows or scenarios run it too.

The wizard warns when a build is older than the oldest version the flows support, set in [`flows/supported.json`](flows/supported.json).

## License

MIT
