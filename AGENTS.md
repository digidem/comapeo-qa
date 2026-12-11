# @comapeo/qa

Guided tool for running CoMapeo mobile's multi-phone e2e scenarios on Android phones

## Commands

```sh
npm test            # types, lint, unused (knip), unit tests
npm run coverage    # unit tests with lcov + text coverage
npm run check:pkg   # publint + attw on the packed tarball
npm run format      # prettier
```

## Conventions

TypeScript with erasable syntax only (no enums, namespaces or parameter properties): Node runs `src/` and `test/` directly by stripping types. Relative imports use `.ts` extensions; `tsc -p tsconfig.build.json` rewrites them to `.js` in `dist/`.
ESM only. No default exports (enforced by ESLint). `#private` class fields.
Errors via `custom-error-creator`, exported from `src/errors`. Prettier with
tabs, no semicolons, single quotes. Conventional Commits, `!` for breaking changes.
Every user-facing change gets a changeset (`npx changeset`); never run
`changeset version` on a branch.
