# Branching model and release workflow

## Branch structure

```
main           ← releases only (no direct commits)
  └─ development ← active development, feature branches target this
       └─ release/<version> ← cut from development for each release
```

- **`main`** — Only release commits. release-kit merges here automatically.
- **`development`** — Ongoing work. All feature branches and PRs target this branch.
- **`release/<version>`** — Temporary branch where release-kit runs. Created from `development`, merged into `main` and back into `development` by release-kit.

## Cutting a release

### 1. Ensure the changelog is up to date

Before cutting a release, add your changes under the `[Unreleased]` section in `CHANGELOG.md`:

```md
# Changelog

## [Unreleased]
### Added
- New feature X
### Fixed
- Bug Y
```

### 2. Create a release branch

```sh
git checkout development
git pull
git checkout -b release/1.2.0
```

### 3. Run release-kit

```sh
# Dry-run first to validate
npx release-kit 1.2.0 --dry-run

# If everything passes, run for real
npx release-kit 1.2.0
```

### 4. What happens automatically

| Step | Action |
|---|---|
| Pre-flight | Validates clean tree, correct branch, no unpushed commits on `main` or `development`, changelog, version > current, typecheck/lint/tests pass |
| Bump | Updates version in configured files (`package.json`, `build.gradle`, etc.) |
| Changelog | Renames `[Unreleased]` → `[1.2.0]` with today's date |
| Commit | `chore: release v1.2.0` on `release/1.2.0` |
| Merge | No-fast-forward merges into `main` and `development`, prepared without touching your local branches. `development` gets a new `[Unreleased]` section |
| Build | Runs the npm build command (if configured) on the commit that gets the tag, to see that it works. It must leave no changes that Git doesn't ignore |
| Push | Pushes `main`, `development` and the tag `v1.2.0` together: GitHub takes all or nothing. Then your local branches follow |
| GitHub | Creates a GitHub Release with the changelog section at the tag as body |
| npm | Builds again and runs `npm publish` on the released commit (with dist-tag for prereleases) |

You end up on `development`. Until the push, nothing is public: a conflict, a failed build or a rejected push
stops the release and leaves GitHub and your local `main` and `development` as they were.

### Other people keep merging

Nobody has to wait for a release.

- Local `main` and `development` may be behind GitHub, release-kit updates them. If they have commits that are not
  on GitHub, it stops.
- What was merged into `development` after the release branch was cut is not part of the release. release-kit lists
  it (in the dry run, too), the tag and the npm package don't contain it, and its changelog entries go to the new
  `[Unreleased]`. Plain Git would file them under the version just released, without a conflict.
- If `development` moves during the push, release-kit merges again and retries, up to three times. After any other
  error it stops and shows it.
- It stops when `development` changed or reworded a changelog entry of this release, or a file conflicts. The dry
  run finds this, too. For a hotfix, see [Hotfixes](#hotfixes).
- Commits that are only on `main` become part of the release and are listed. `development` does not
  get them.

### Changelog entries under the wrong version

A branch from before a release that is merged after it can bring its changelog entry into the section of the version
already released. Before a release, release-kit compares each released section with the changelog at that version's
tag and stops when there are more entries than there were, naming them. Move them to the version that contains the
change, or to `[Unreleased]`. Rewording entries is fine. If an entry is right where it is, use `--no-changelog-check`.

### 5. Clean up

The `release/1.2.0` branch can be deleted after a successful release:

```sh
git branch -d release/1.2.0
```

## Hotfixes

A hotfix is an urgent fix for the released version while `development` is not ready to be released. It contains the
released version plus the fix, nothing else. If `development` is ready, make a normal release instead.

1. Cut `hotfix/<name>` from an up-to-date `main` and install the packages again: `main` may use other versions than
   `development`. release-kit has to be 0.1.0 or newer there.
2. Fix the bug. `main` has no `[Unreleased]` section in `CHANGELOG.md`, add it above the last version:

   ```md
   ## [Unreleased]
   ### Fixed
   - Bug Y
   ```

3. Merge `hotfix/<name>` into `development` **first**, solve conflicts there, run the checks and push. In
   `CHANGELOG.md`, keep the entries of both under `[Unreleased]`, each worded as on its branch.
4. Cut `release/<next patch version>` from `hotfix/<name>` and release as usual. release-kit lists the commits of
   `development` that are not part of the release. The entry of the fix moves to the new version, the others stay
   under `[Unreleased]`.

If step 3 was left out or is incomplete and release-kit finds a conflict, it says to merge the release branch into
`development`. Don't merge `development` into a hotfix: that would publish unfinished work. Up to release-kit 0.2.0
it advises exactly that, don't follow it for a hotfix.

Git can't always tell a hotfix from a normal release, for example while `development` contains all of `main`, or when
the release branch is cut from an earlier release branch. release-kit then says what to do in either case.

While a pre-release is on `main` (such as `1.3.0-beta.1`), there is no hotfix for the older stable version:
release-kit puts pre-releases on `main` too, and stops at a lower version. The fix goes into the next pre-release.

## Prereleases

Release alpha, beta, or rc versions with semver prerelease syntax:

```sh
npx release-kit 1.2.0-alpha.1
npx release-kit 1.2.0-beta.1
npx release-kit 1.2.0-rc.1
```

npm dist-tags are auto-detected from the prerelease label: `alpha`, `beta`, `rc`, etc. This means `npm publish --tag alpha` is used for `1.2.0-alpha.1`, preventing accidental `latest` tagging.

## Skipping preflight checks

```sh
npx release-kit 1.2.0 --no-test   # skip tests
npx release-kit 1.2.0 --no-lint   # skip lint
npx release-kit 1.2.0 --no-changelog-check   # allow new entries under released versions
npx release-kit 1.2.0 --dry-run   # validate only, no mutations
```

## Skipping publish steps

Skip publishing without editing `release.config.ts`:

```sh
npx release-kit 1.2.0 --no-publish          # skip all publish steps
npx release-kit 1.2.0 --no-publish github   # skip GitHub release only
npx release-kit 1.2.0 --no-publish npm      # skip npm publish only
```

## Resuming after a failure

Fix the problem and run the same command again. release-kit saves its progress to `.release-kit-state.json` from
the release commit on and continues where it left off.

- **Before the release commit:** after an error the changed files are restored, and the next run starts from the
  beginning. After Ctrl-C they are not: `git reset --hard` removes the changes.
- **Before the push:** run it on the release branch.
- **After the push** (GitHub Release or npm failed): run it from any branch, without uncommitted changes. It builds
  and publishes from the released commit, whatever happened on `development` since. A version that already arrived on
  npm is not published twice.
- **The connection dropped during the push:** release-kit can't know whether GitHub took it. It undoes nothing and
  keeps the progress. The next run asks GitHub first.

The state file is removed on success. `.release-kit-state.json` must be in your project's `.gitignore`. release-kit
stops when it finds one of another version of your project, or one written before release-kit 0.1.0.

## Requirements

- The remote is called `origin`.
- `repo` in `release.config.ts` is `https://github.com/<owner>/<repo>`.
- Typecheck, lint and tests leave no changes that Git doesn't ignore.
- Git 2.38 or newer, for the dry run to find file conflicts. With an older one the release still stops before the push.
- Changelog headings are `[Unreleased]` or a SemVer version, each only once.
- Files that Git ignores can still be part of the npm package. The build command should clean its output folder first.
