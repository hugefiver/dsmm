# DSMM agent guidance

## Scope

- This repository is the complete DSMM project. Do not read build inputs from a
  parent or sibling checkout.
- `src/`, `prompts/`, and `skills/` are maintained sources. Preserve public APIs,
  native DSH ownership, permission ceilings and current runtime behavior unless a
  task explicitly changes them.
- Keep `@dsmm/dsmm`, the package version, and the DSH dependency line declared in package.json
  unchanged unless the task explicitly authorizes a release or compatibility move.

## Permission design principle

- Focus risk controls on preventing common model mistakes in tool selection and
  operation scope, together with basic permission enforcement. Do not aim to
  eliminate every possible privilege-bypass technique or implement a complete
  shell security analyzer.
- Keep checks proportional to those goals. Preserve existing permission
  boundaries and fallback behavior unless a task explicitly changes them;
  unsupported syntax alone is not a reason to add stricter policy.

## Build and verification

Use the existing Node/pnpm toolchain; do not install dependencies without
authorization.

```powershell
pnpm run typecheck
pnpm run build
pnpm run test:list
pnpm run test:module -- <module> [module...]
pnpm run test:integration -- <group> [group...]
pnpm run check:roles
pnpm pack --pack-destination <approved-output-directory>
```

Use the exact DSH version declared under [Roadmap → Version policy](docs/roadmap.md#version-policy) for final Host acceptance. Run compatibility regression against older Hosts once when the declared adaptation target changes. For all other changes, test only the current target. If it is unavailable, report acceptance as pending.

During development and final acceptance, run only the module suites covering the
change and any affected interfaces. Add the relevant explicit integration group
when a Host, browser or package-delivery boundary changes. `pnpm test`, CI and the
release verification job run build plus the fast smoke suite; they do not run all
modules or integrations. `test:diagnostic:all` is an explicit diagnostic command,
not a default acceptance gate. Keep test files serial unless new evidence supports
a narrower concurrency change, and never trade away safety/protocol coverage or
raise timeouts to make a suite faster. See `docs/testing.md`.

`generate:roles` is the only writer for `agent-presets/` and
`prompts/deepwork.md`; follow it with `check:roles`.

## Unit tests, test suites, and cleanup

- **Writing tests and suites**: Extend existing module test files and table-drive
  related cases instead of adding fragmented single-case files or duplicate
  fixtures. Test observable behavior, public/RPC/protocol contracts, and real
  permission, safety, or input boundaries. Avoid prose/doc/constant-table locks,
  self-proving assertions that recompute production helpers, pixel/RGB-literal
  UI locks, and production hooks added solely for tests. Use `.typecheck.ts`
  files for pure compile-time type contracts. Keep `test/suites.mjs` in sync
  when adding, renaming, or removing suites.
- **Retaining and updating tests**: Retain tests that provide non-redundant
  coverage of active behavior, Host/RPC/protocol contracts, permission ceilings,
  and real regressions. When production interfaces, client build externals, or
  preset/role contracts change, update affected test fixtures in the same change
  so suites do not silently rot. Delete tests and fixtures dedicated to removed
  features or obsolete internal modules rather than asserting their absence.
- **Cleaning up one-off tests and scripts**: Never commit one-off repros,
  ad-hoc smoke/probe scripts, debug harnesses, or unreferenced fixtures under
  `test/` or `scripts/`. Do not persist screenshots, traces, or scratch evidence
  files from routine test runs; run disposable probes in isolated temporary
  directories (or designated gitignored paths) and delete temporary scripts and
  artifacts once verification completes.

## Resources and release

- Preserve third-party licenses, notices and attribution in root
  `THIRD_PARTY_NOTICES.md`. Frontend resources use fixed commits and the
  checked-in `scripts/frontend-materialized.json` inventory (kept outside
  `skills/`).
- Build and checks stay offline. `sync:frontend` performs authorized fixed-pin
  network materialization; never make it an implicit build step.
- CI verifies pull requests and branch pushes only. Release tags are
  `v<package-version>` and publication is owned by `.github/workflows/release.yml`.
- Git writes, dependency installation, publishing, tag changes and destructive
  cleanup require explicit authorization for the exact operation.
