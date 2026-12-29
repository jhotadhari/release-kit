# release-kit

Generic release pipeline for libraries and apps — bumps versions, manages changelogs, publishes to npm and GitHub.

## Quick start

```sh
yarn add --dev @jhotadhari/release-kit
```

Create a `release.config.ts` in your project root:

```ts
import { defineConfig } from '@jhotadhari/release-kit';

export default defineConfig({
    repo: 'https://github.com/your-org/your-repo',
    bumpFiles: [
        { path: 'package.json', type: 'json', key: 'version' },
    ],
});
```

Create a `CHANGELOG.md` with an `[Unreleased]` section:

```md
# Changelog

## [Unreleased]
```

Cut a release from a `release/` branch:

```sh
git checkout development
git checkout -b release/1.2.0
npx release-kit 1.2.0
```

## How it works

release-kit automates a full release pipeline in a single command:

1. **Validates** pre-conditions (clean tree, correct branch, changelog has `[Unreleased]`, version is higher, typecheck/lint/tests pass)
2. **Bumps** version strings in configured files (JSON, Gradle)
3. **Releases** the changelog — dates and renames `[Unreleased]` to the new version
4. **Commits** the changes on the release branch
5. **Merges** to `main` and `development` (no-fast-forward), with a fresh `[Unreleased]` section on `development`
6. **Builds** for npm (optional), on the commit that gets the tag
7. **Pushes** `main`, `development` and the tag together, all or nothing
8. **Creates** a GitHub Release from the changelog section
9. **Publishes** to npm from the tag (optional, with auto-detected dist-tag for prereleases)

Run with `--dry-run` to validate without making any changes.

## Apps that ship native artifacts

release-kit creates the GitHub Release and pushes the `v*` tag, but it cannot
build native binaries (Android APK/AAB, iOS, desktop). Repos that ship such
artifacts need their own `.github/workflows/release.yml` triggered on the `v*`
tag to build and attach them. See
[app-release-workflow.md](./app-release-workflow.md) for the race-free
`softprops/action-gh-release` pattern and a reference Android workflow.

## Further docs

- [workflow.md](./workflow.md) — branching model and the release-kit pipeline
- [configuration.md](./configuration.md) — `release.config.ts` options
- [cli.md](./cli.md) — CLI flags (`--dry-run`, `--no-publish`, etc.)
- [version-bumping.md](./version-bumping.md) — how versions are bumped
