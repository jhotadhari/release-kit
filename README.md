# release-kit

Generic release pipeline for libraries and apps — bumps versions, manages changelogs, publishes to npm and GitHub.

> **Note:** release-kit currently publishes to npm and GitHub Releases only. Play Store and F-Droid publishing are on the [roadmap](./ROADMAP.md).

## Quick start

```sh
yarn add --dev @jhotadhari/release-kit
```

Create a `release.config.ts` in your project root:

```ts
import { defineConfig } from '@jhotadhari/release-kit';

export default defineConfig({
    repo: 'https://github.com/your-org/your-repo',
});
```

Create a `CHANGELOG.md` with an `[Unreleased]` section:

```md
# Changelog

## [Unreleased]
```

Cut a release:

```sh
git checkout development
git checkout -b release/1.2.0
npx release-kit 1.2.0
```

## How it works

1. **Validates** — clean tree, correct branch, `[Unreleased]` exists, version is higher, typecheck/lint/tests pass
2. **Bumps** — version strings in configured files (JSON, Gradle)
3. **Changelogs** — dates and renames `[Unreleased]` → new version
4. **Commits** — on the release branch
5. **Merges** — into `main` and `development` (no-ff), with a fresh `[Unreleased]` section
6. **Builds** — for npm (optional), on the commit that gets the tag
7. **Pushes** — `main`, `development` and the tag together, all or nothing
8. **GitHub Release** — from the changelog section
9. **npm publish** — from the tag, with auto-detected dist-tag for prereleases

Run with `--dry-run` to validate without mutating.

## Documentation

- [Configuration](./docs/configuration.md) — full `ReleaseConfig` reference
- [Workflow](./docs/workflow.md) — branching model and release process
- [Version bumping](./docs/version-bumping.md) — JSON, Gradle, and versionCode
- [CLI reference](./docs/cli.md) — arguments, options, env vars

## Apps/libraries using @jhotadhari/release-kit

Originally created as part of the release pipeline for **[straymap](https://github.com/jhotadhari/straymap)** and its dependencies, this package was later extracted as a standalone, reusable tool.

## License

[MIT](./LICENSE)
