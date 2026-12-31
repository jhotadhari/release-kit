# Configuration

`release.config.ts` exports a `ReleaseConfig` object via the `defineConfig` helper (provides type-checking).

## Full schema

```ts
interface ReleaseConfig {
    repo: string;                              // required
    branches?: {
        main?: string;                         // default: 'main'
        development?: string;                  // default: 'development'
        releasePrefix?: string;                // default: 'release'
    };
    bumpFiles?: BumpFile[];                    // default: [{ path: 'package.json', type: 'json', key: 'version' }]
    changelog?: {                              // set to false to disable changelog management
        path?: string;                         // default: 'CHANGELOG.md'
    };
    publish?: {
        npm?: boolean | {                     // default: false
            buildCommand?: string | false;    // default: false (skip build)
        };
        github?: boolean;                     // default: true
    };
    versionCode?: VersionCodeConfig;          // required only for Gradle bumpFiles
    preflight?: {
        typecheck?: string | false;           // default: 'yarn typecheck'
        lint?: string | false;                // default: 'yarn lint'
        test?: string | false;                // default: 'yarn test'
    };
    pruneAssets?: {                           // only for `release-kit prune-assets`
        types: AssetType[];
        keep?: KeepRules;
    };
}
```

## `BumpFile`

```ts
interface BumpFile {
    path: string;                             // relative to project root
    type: 'json' | 'gradle';
    key?: string;                             // JSON key to bump (default: 'version')
}
```

## `VersionCodeConfig`

Used to compute Android `versionCode` from a semver version. See [Version bumping](./version-bumping.md) for details.

```ts
interface VersionCodeConfig {
    multiplier: {
        major: number;
        minor: number;
        patch: number;
    };
    preReleaseOffsets?: Record<string, number>;
}
```

## `pruneAssets`

Which files of old GitHub releases `release-kit prune-assets` may delete, and which
versions keep them. A release itself never deletes anything.

```ts
interface AssetType {
    name: string;                             // for messages
    match: RegExp;                            // file names; the first type that matches counts
    keep?: KeepRules;                         // overrides pruneAssets.keep for this type
}

interface KeepRules {
    newest?: number;                          // default: 2, at least 1; pre-releases included
    minors?: number;                          // default: 3; last patch of the newest minor versions
    previousMajor?: boolean;                  // default: true; last version of the major before
    days?: number;                            // default: 14; everything younger
}
```

A file is kept when one of the rules applies. Each type is judged on its own, among
the releases that have such a file: when a build is missing in a release, the older
file stays. Files that match no type, drafts and tags that are not `v<version>` are
never touched.

```ts
pruneAssets: {
    types: [
        { name: 'apk', match: /\.apk$/ },
        // Only the newest one
        {
            name: 'aab',
            match: /\.aab$/,
            keep: { newest: 1, minors: 0, previousMajor: false, days: 0 },
        },
    ],
},
```

## Defaults

| Key | Default |
|---|---|
| `branches.main` | `'main'` |
| `branches.development` | `'development'` |
| `branches.releasePrefix` | `'release'` |
| `bumpFiles` | `[{ path: 'package.json', type: 'json', key: 'version' }]` |
| `changelog.path` | `'CHANGELOG.md'` |
| `publish.npm` | `false` |
| `publish.github` | `true` |
| `preflight.typecheck` | `'yarn typecheck'` |
| `preflight.lint` | `'yarn lint'` |
| `preflight.test` | `'yarn test'` |

Disable any preflight check by setting it to `false`:

```ts
export default defineConfig({
    repo: 'https://github.com/your-org/your-repo',
    preflight: {
        typecheck: 'yarn tsc --noEmit',   // custom command
        lint: false,                       // disabled
        test: 'yarn test --coverage',      // custom command
    },
});
```
