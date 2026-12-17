# @comapeo/qa

Guided tool for running CoMapeo mobile's multi-phone e2e scenarios on Android phones and iOS simulators

## Commands

```sh
npm test            # types, lint, unused (knip), unit tests
npm run coverage    # unit tests with lcov + text coverage
npm run check:pkg   # publint + attw on the packed tarball
npm run format      # prettier
```

## How it fits together

`src/run.ts` runs a scenario (`src/scenarios/`) on phones. A scenario is an async function that runs flows with `ctx.step` and `ctx.parallel`. `MaestroPhone` (`src/phone.ts`) runs a flow on one phone; `Device` (`src/device.ts`, `src/simulator.ts`) is everything else a platform does. The wizard (`src/wizard/`) only gathers answers for `run.ts`. Keep OS differences between computers in `src/platform.ts`.

## Flows

- One flow does one step on one phone, and works on Android and iOS. Prefer a testID or accessibility label both have over branching on `platform`.
- iOS reads a button or row as one label with its icon, e.g. `Next, <icon>`: match `(.*, )?Next(, .*)?`.
- The app can ignore the first tap after the map screen opens, so retry it as `open-menu.yaml` does.
- Don't assert a screen that the other phone's action can replace, such as "Waiting for Device to Accept Invite".
- A scenario should pass or fail on what users end up with. If an app bug breaks one, file it and let it fail rather than teach the runner to expect it.
- Unit tests check that steps and flows match; only a run on phones, simulators or the nightly's emulators shows that a flow works.

## Conventions

TypeScript with erasable syntax only (no enums, namespaces or parameter properties): Node runs `src/` and `test/` directly by stripping types. Relative imports use `.ts` extensions; `tsc -p tsconfig.build.json` rewrites them to `.js` in `dist/`.
ESM only. No default exports (enforced by ESLint). `#private` class fields.
Errors via `custom-error-creator`, exported from `src/errors`. Prettier with
tabs, no semicolons, single quotes. Conventional Commits, `!` for breaking changes.
Every user-facing change gets a changeset (`npx changeset`); never run
`changeset version` on a branch.
