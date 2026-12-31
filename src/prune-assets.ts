import { appendFileSync } from 'fs';
import { Command } from 'commander';
import { Octokit } from '@octokit/rest';
import pc from 'picocolors';
import semver, { type SemVer } from 'semver';
import { checkGitHubToken } from './checks';
import { fatalError, ReleaseStop } from './errors';
import { parseRepoUrl } from './github';
import type { AssetType, KeepRules, ReleaseConfig } from './types';

const DEFAULT_KEEP: Required<KeepRules> = {
	newest: 2,
	minors: 3,
	previousMajor: true,
	days: 14,
};

/** `keep/v1.2.3` protects the files of v1.2.3. */
const KEEP_REF = 'refs/tags/keep/';
const VERSION_TAG = /^v\d+\.\d+\.\d+(-[\w.-]+)?$/;
const DAY = 24 * 60 * 60 * 1000;

export interface Asset {
	id: number;
	name: string;
	size: number;
	state: string;
}

/** The part of a release of GitHub's API that is used here. */
export interface Release {
	tag_name: string;
	draft: boolean;
	published_at: string | null;
	assets: Asset[];
}

export interface RatedAsset {
	tag: string;
	asset: Asset;
	/** Why it is kept, `null` when it is outdated. */
	reason: string | null;
}

interface Entry {
	tag: string;
	version: SemVer;
	publishedAt: number;
	asset: Asset;
}

export type ResolvedAssetType = Required<Pick<AssetType, 'name' | 'match'>> & {
	keep: Required<KeepRules>;
};

/** Fills in the default rules, and refuses what could delete more than intended. */
export function resolveAssetTypes(config: ReleaseConfig): ResolvedAssetType[] {
	const { types, keep } = config.pruneAssets ?? {};
	if (!types || types.length === 0) {
		fatalError(
			'pruneAssets.types is missing in release.config.ts: it says which files may be deleted.'
		);
	}
	return types.map((type) => {
		if (!(type.match instanceof RegExp)) {
			fatalError(
				`pruneAssets: match of "${type.name}" must be a regular expression.`
			);
		}
		const rules = { ...DEFAULT_KEEP, ...keep, ...type.keep };
		for (const [key, minimum] of [
			['newest', 1],
			['minors', 0],
			['days', 0],
		] as const) {
			if (!Number.isInteger(rules[key]) || rules[key] < minimum) {
				fatalError(
					`pruneAssets: keep.${key} of "${type.name}" must be a whole number of at least ${minimum}.`
				);
			}
		}
		if (typeof rules.previousMajor !== 'boolean') {
			fatalError(
				`pruneAssets: keep.previousMajor of "${type.name}" must be true or false.`
			);
		}
		return { name: type.name, match: type.match, keep: rules };
	});
}

/**
 * Release tags protected by hand. Stops for one without a release: probably a
 * typo, and the version it was meant for would not be protected.
 */
export function protectedTagsOf(refs: string[], releases: Release[]): string[] {
	const tags = refs.map((ref) => ref.slice(KEEP_REF.length));
	const unknown = tags.filter(
		(tag) => !releases.some((release) => release.tag_name === tag)
	);
	if (unknown.length > 0) {
		fatalError(`No release for keep/ tag: ${unknown.join(', ')}`);
	}
	return tags;
}

/** Why the rules keep releases: tag -> reason. A tag that is missing is outdated. */
function reasonsToKeep(
	entries: Entry[],
	rules: Required<KeepRules>,
	protectedTags: string[],
	now: Date
): Map<string, string> {
	const sorted = [...entries].sort((a, b) =>
		semver.rcompare(a.version, b.version)
	);
	const stable = sorted.filter(
		({ version }) => version.prerelease.length === 0
	);
	const major = stable[0]?.version.major ?? 0;
	const seenMinors = new Set<number>();
	const lastPatches = stable.filter(({ version }) => {
		if (version.major !== major || seenMinors.has(version.minor))
			return false;
		seenMinors.add(version.minor);
		return true;
	});
	const youngest = now.getTime() - rules.days * DAY;

	const reasons = new Map(protectedTags.map((tag) => [tag, 'keep/ tag']));
	const keep = (kept: Entry[], reason: string): void => {
		for (const { tag } of kept)
			if (!reasons.has(tag)) reasons.set(tag, reason);
	};
	// Covers pre-releases, too: those newer than the newest stable release come first.
	keep(sorted.slice(0, rules.newest), 'newest');
	keep(
		lastPatches.slice(0, rules.minors),
		'last patch of a recent minor version'
	);
	if (rules.previousMajor) {
		keep(
			stable.filter(({ version }) => version.major < major).slice(0, 1),
			'previous major version'
		);
	}
	keep(
		sorted.filter(({ publishedAt }) => publishedAt > youngest),
		`younger than ${rules.days} days`
	);
	return reasons;
}

/**
 * Every file of a configured type, with the reason to keep it. The rules are
 * applied to each type on its own, among the releases that have it: a release
 * whose build failed must not take the place of the last one that can be
 * installed. Drafts, tags that are not a version, unknown files and broken
 * uploads are left out: they are never touched and don't count.
 */
export function rateAssets(
	releases: Release[],
	types: ResolvedAssetType[],
	protectedTags: string[],
	now: Date
): RatedAsset[] {
	const byType = new Map<ResolvedAssetType, Entry[]>();
	for (const { tag_name: tag, draft, published_at, assets } of releases) {
		const version = VERSION_TAG.test(tag) ? semver.parse(tag) : null;
		if (draft || !published_at || !version) continue;
		for (const asset of assets) {
			// search() and not test(), which remembers its position with the flag g.
			const type = types.find(
				({ match }) => asset.name.search(match) >= 0
			);
			if (!type || asset.state !== 'uploaded') continue;
			const entries = byType.get(type) ?? [];
			entries.push({
				tag,
				version,
				publishedAt: Date.parse(published_at),
				asset,
			});
			byType.set(type, entries);
		}
	}
	return [...byType].flatMap(
		([
			type,
			entries,
		]) => {
			// Several files of one type in a release count as one version.
			const perTag = [
				...new Map(entries.map((entry) => [entry.tag, entry])).values(),
			];
			const reasons = reasonsToKeep(
				perTag,
				type.keep,
				protectedTags,
				now
			);
			return entries.map(({ tag, asset }) => ({
				tag,
				asset,
				reason: reasons.get(tag) ?? null,
			}));
		}
	);
}

/** Markdown, because GitHub Actions shows it as the summary of the run. */
function reportOf(rated: RatedAsset[], really: boolean): string {
	const outdated = rated.filter(({ reason }) => reason === null);
	const bytes = outdated.reduce((sum, { asset }) => sum + asset.size, 0);
	return [
		`${really ? 'Deleting' : 'Dry run, would delete'}: ${outdated.length} files, ${Math.round(bytes / 1024 / 1024)} MB`,
		'',
		'| Release | File | |',
		'|---|---|---|',
		...rated.map(
			({ tag, asset, reason }) =>
				`| ${tag} | ${asset.name} | ${reason === null ? '**outdated**' : `kept: ${reason}`} |`
		),
	].join('\n');
}

async function runPruneAssets(
	config: ReleaseConfig,
	argv: string[]
): Promise<void> {
	const program = new Command()
		.name('release-kit prune-assets')
		.description(
			'Delete the files of outdated GitHub releases. Releases, their notes and tags stay.'
		)
		.option(
			'--delete',
			'Really delete them, otherwise they are only listed'
		)
		.allowExcessArguments(false)
		.parse(argv, { from: 'user' });
	const really = program.opts<{ delete?: boolean }>().delete === true;

	const types = resolveAssetTypes(config);
	checkGitHubToken();
	const octokit = new Octokit({ auth: process.env.GITHUB_TOKEN });
	const target = parseRepoUrl(config.repo);

	// A page that fails throws, so nothing is decided on half a list.
	const releases: Release[] = await octokit.paginate(
		octokit.rest.repos.listReleases,
		{ ...target, per_page: 100 }
	);
	const refs = await octokit.paginate(octokit.rest.git.listMatchingRefs, {
		...target,
		ref: 'tags/keep/',
	});
	const rated = rateAssets(
		releases,
		types,
		protectedTagsOf(
			refs.map(({ ref }) => ref),
			releases
		),
		new Date()
	);

	const report = reportOf(rated, really);
	console.log(report);
	if (process.env.GITHUB_STEP_SUMMARY) {
		appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report}\n`);
	}
	if (!really) {
		console.log(pc.yellow('Run again with --delete to delete them.'));
		return;
	}
	for (const { asset, reason } of rated) {
		if (reason !== null) continue;
		await octokit.rest.repos.deleteReleaseAsset({
			...target,
			asset_id: asset.id,
		});
		console.log(pc.green(`Deleted ${asset.name}`));
	}
}

export const pruneAssets = async (
	config: ReleaseConfig,
	argv: string[]
): Promise<void> => {
	try {
		await runPruneAssets(config, argv);
	} catch (err) {
		if (!(err instanceof ReleaseStop)) throw err;
		console.error(pc.red('ERROR'), err.message);
		process.exit(1);
	}
};
