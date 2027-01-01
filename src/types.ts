export interface BumpFile {
	path: string;
	type: 'json' | 'gradle';
	key?: string;
}

export interface VersionCodeConfig {
	multiplier: {
		major: number;
		minor: number;
		patch: number;
	};
	preReleaseOffsets?: Record<string, number>;
}

/** Which versions keep their files. Rules add up: one that applies is enough. */
export interface KeepRules {
	/** The newest versions, pre-releases included. Default 2, at least 1. */
	newest?: number;
	/** The last patch of the newest minor versions of the current major version. Default 3. */
	minors?: number;
	/** The last version of the previous major version. Default true. */
	previousMajor?: boolean;
	/** Everything published within this many days. Default 14. */
	days?: number;
}

export interface AssetType {
	/** For messages, e.g. `apk`. */
	name: string;
	/** File names of this type. The first type that matches counts. */
	match: RegExp;
	/** Overrides `pruneAssets.keep` for this type. */
	keep?: KeepRules;
}

export interface ReleaseConfig {
	repo: string;
	branches?: {
		main?: string;
		development?: string;
		releasePrefix?: string;
	};
	bumpFiles?: BumpFile[];
	changelog?: {
		path?: string;
	};
	publish?: {
		npm?: boolean | { buildCommand?: string | false };
		github?: boolean | { attachment?: boolean };
	};
	versionCode?: VersionCodeConfig;
	preflight?: {
		typecheck?: string | false;
		lint?: string | false;
		test?: string | false;
	};
	/** For `release-kit prune-assets`. A release itself never deletes files. */
	pruneAssets?: {
		types: AssetType[];
		keep?: KeepRules;
	};
}

export function defineConfig(config: ReleaseConfig): ReleaseConfig {
	return config;
}
