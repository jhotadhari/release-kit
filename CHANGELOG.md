# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/)
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- When a hotfix (a release branch cut from `main`) conflicts with `development`,
  release-kit says to merge it into `development`. It said to merge
  `development` into it, which would publish unfinished work. Where Git can't
  tell a hotfix from a normal release, it says what to do in either case.

## [0.2.0] - 2027-01-01

### Added

- `release-kit prune-assets` deletes the files (APK, installers, …) of outdated
  GitHub releases. Releases, their notes and tags stay. It only lists them
  unless `--delete` is given. Which files, and how many versions keep them, is
  set in `pruneAssets`; a tag such as `keep/v1.2.3` protects a version.

## [0.1.0] - 2026-12-29

### Added

- Before a release, changelog sections of released versions are compared with
  the changelog at their tag. Entries that came in after the release stop it,
  `--no-changelog-check` allows them.
- Commits on `development` that are not part of the release are listed, in the
  dry run, too.

### Changed

- `main`, `development` and the tag are pushed together, all or nothing, before
  the GitHub release and `npm publish`. A stop before that leaves GitHub and the
  local branches as they were. The merge into `development` was the last step
  before.
- The npm build runs before the push, so a failed build publishes nothing. The
  package is built again and published from the released commit.
- Local `main` and `development` are updated when they are behind origin. With
  unpushed commits on them the release stops.
- The new `[Unreleased]` section is part of the merge into `development`, not a
  commit of its own.
- release-kit stops at a state file of release-kit before 0.1.0, or of another
  version of the project. Finish such a release first.
- `.release-kit-state.json` must be ignored by Git.
- Commits that are only on `main` are listed.

### Fixed

- A merge into `development` during a release no longer breaks it halfway. If it
  happens during the push, release-kit merges again and retries.
- Changelog entries merged into `development` during a release go to the new
  `[Unreleased]` section. They ended up under the version just released.
- An outdated local `main` no longer leads to a public tag without `main`.
- Running release-kit again on another branch no longer deletes the progress.
- A local tag left behind by a failed release is no longer published instead of
  the release.
- Before the push, the release commit is checked for the new version. A resumed
  release could be tagged without the version bump.
- After an error in the version bump, the changelog or the release commit, the
  files are restored, so the command can be run again.
- Files that typecheck, lint or tests leave behind stop the release. They were
  committed with it.
- A release commit that a Git hook refuses without a message is an error.
- `--no-publish` also counts when it is given on resume.
- A version that npm accepted although the connection failed no longer blocks the
  rest of the release.

## [0.0.12] - 2026-12-23

### Fixed

- Works with keep-a-changelog 3.3.0 and later. The CLI now loads its
  TypeScript through tsx's ESM loader (the package is `"type": "module"`)
  instead of `require()`, which failed with
  `ERR_PACKAGE_PATH_NOT_EXPORTED` because keep-a-changelog 3.3.0 only
  exports an `import` condition. Consumers no longer need to pin
  keep-a-changelog via `resolutions`.
- `--no-publish [targets]` is honored. It was always ignored: commander
  stores the negatable option under `publish`, but the CLI read
  `noPublish`, so a dry-run without `GITHUB_TOKEN` failed even with
  `--no-publish github`.

## [0.0.11] - 2026-10-25

### Added

- Gradle-only projects are now supported: when no `package.json` is
  configured in `bumpFiles`, the current version is read from
  `versionName` in the first bump file (JSON files still expose it via
  the `version` key). Single-quoted `versionName` values are accepted.

### Fixed

- `preflight.typecheck: false` is now honored — it previously still ran
  the default `yarn typecheck` command (lint and test already respected
  `false`).

## [0.0.10] - 2026-10-25

### Added

- Release versions are now validated to increase step by step: the new
  version must be a single patch/minor/major step from the current one,
  or a pre-release of such a step (e.g. `0.4.0` → `0.5.0-beta.1`). Typos
  like `0.4.0` → `5.0.0-beta.1` now fail early instead of publishing.

### Fixed

- GitHub releases for pre-release versions (alpha/beta/rc) are now marked
  as pre-releases and never become the "Latest" release — the GitHub step
  previously never set the `prerelease` flag, so betas were published as
  regular releases and stole the Latest badge from stable versions.

## [0.0.9] - 2026-09-24

### Fixed

- **CHANGELOG section validation** — release-kit now validates that every `###` heading inside the `[Unreleased]` block is a standard Keep a Changelog section (Added, Changed, Deprecated, Removed, Fixed, Security). A non-standard heading (e.g. `### Dependencies`) previously crashed the `keep-a-changelog` serializer with a cryptic `TypeError` mid-release; it now fails the pre-flight with a clear message.

## [0.0.8] - 2026-08-07

### Fixed

- Resume after `merge_main` no longer fails on branch-name check — now validates the correct expected branch per pipeline phase (release → main → development) instead of unconditionally requiring a release branch.

## [0.0.7] - 2026-08-07

### Added

- `publish.github` now supports `{ attachment: true }` to auto-attach platform binaries (APK/AAB/IPA) to GitHub Releases.
- New `docs/app-release-workflow.md` — guide for consuming apps to set up CI that builds and attaches native artifacts on release.
- README: clarified current scope (npm + GitHub only) and linked `ROADMAP.md`.
- `ROADMAP.md` — planned store publishing features (metadata scaffolding, changelog extraction, F-Droid, Play Store upload).

### Changed

- Migrated from Claude Code to OpenCode — renamed `CLAUDE.md` to `AGENTS.md` and updated edit tool guidance.

## [0.0.6] - 2026-07-02

### Changed

- **Breaking:** Renamed npm package from `release-kit` to `@jhotadhari/release-kit` to resolve name conflict with `releasekit`. The binary name stays `release-kit`, so `npx release-kit` still works.

## [0.0.5] - 2026-07-02

### Added

- `--no-publish` CLI flag to skip publish steps at runtime (`--no-publish`, `--no-publish github`, `--no-publish npm`)
- Resume support: if the pipeline fails, re-running the same command picks up where it left off via `.release-kit-state.json`
- Pipeline steps now use string keys (`'bump'`, `'changelog'`, …) instead of fragile numeric identifiers, with legacy migration for existing state files

### Fixed

- `checkCleanWorkingTree` now guarded on resume: dirty bump/changelog files after a partial run no longer block recovery
- Branch-mismatch detection preserves state after `merge_main` — the branch change to `main` is expected and no longer clears the resume checkpoint
- `--no-publish` flags are now restored from saved state on resume (was saved but never read back, unlike `--no-test`/`--no-lint`)
- `save()` preserves `noTest`/`noLint` from existing state so flags survive across multiple crash-resume cycles
- State file writes are now atomic (temp file + rename) to prevent truncated state on crash
- `isCompleted` has a runtime guard for unknown step keys
- Legacy numeric step migration map is derived from `STEP_ORDER` so it stays in sync automatically
- `loadState` validates `version`/`releaseBranch` types and distinguishes JSON parse errors from I/O errors

## [0.0.3] - 2026-07-02

### Fixed

- `GITHUB_TOKEN` is now checked in pre-flight (step 2), before any mutations — no more mid-pipeline failures
- npm authentication is now checked in pre-flight (step 2), before any mutations
- `buildCommand` now defaults to `false` (skip build); packages that need a build step set `buildCommand: 'yarn prepare'` explicitly

## [0.0.2] - 2026-07-02

## [0.0.1] - 2026-07-02

### Added

- Initial release pipeline: version bumping, changelog management, git operations, GitHub Releases, npm publishing
- CLI with `--dry-run`, `--no-test`, `--no-lint` flags
- Version bumping for JSON (`package.json`) and Gradle (`build.gradle`) files
- Android `versionCode` computation from semver with prerelease ordering
- Comprehensive documentation
- Unit test suite

[Unreleased]: https://github.com/jhotadhari/release-kit/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/jhotadhari/release-kit/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/jhotadhari/release-kit/compare/v0.0.12...v0.1.0
[0.0.12]: https://github.com/jhotadhari/release-kit/compare/v0.0.11...v0.0.12
[0.0.11]: https://github.com/jhotadhari/release-kit/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/jhotadhari/release-kit/compare/v0.0.9...v0.0.10
[0.0.9]: https://github.com/jhotadhari/release-kit/compare/v0.0.8...v0.0.9
[0.0.8]: https://github.com/jhotadhari/release-kit/compare/v0.0.7...v0.0.8
[0.0.7]: https://github.com/jhotadhari/release-kit/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/jhotadhari/release-kit/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/jhotadhari/release-kit/compare/v0.0.3...v0.0.5
[0.0.3]: https://github.com/jhotadhari/release-kit/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/jhotadhari/release-kit/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/jhotadhari/release-kit/releases/tag/v0.0.1
