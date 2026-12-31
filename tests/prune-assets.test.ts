import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	protectedTagsOf,
	rateAssets,
	resolveAssetTypes,
	type Release,
} from '../src/prune-assets';
import type { AssetType, KeepRules } from '../src/types';

const NOW = new Date('2027-06-30T12:00:00Z');
const OLD = '2027-01-01T00:00:00Z';
const TYPES: AssetType[] = [
	{ name: 'exe', match: /\.exe$/ },
	{ name: 'apk', match: /\.apk$/ },
];

let nextId = 1;
/** A release with one file per type; the file names carry the tag. */
const release = (
	tag_name: string,
	{ types = ['exe', 'apk'], ...rest }: Partial<Release> & { types?: string[] } = {}
): Release => ({
	tag_name,
	published_at: OLD,
	draft: false,
	assets: [...types, 'tar.gz'].map((type) => ({
		id: nextId++,
		name: `app-${tag_name}.${type}`,
		size: 1024 * 1024,
		state: 'uploaded',
	})),
	...rest,
});
const releases = (...tags: string[]) => tags.map((tag) => release(tag));
const resolve = (types = TYPES, keep?: KeepRules) =>
	resolveAssetTypes({ repo: 'owner/repo', pruneAssets: { types, keep } });
const outdated = (
	list: Release[],
	protectedTags: string[] = [],
	types = resolve()
) =>
	rateAssets(list, types, protectedTags, NOW)
		.filter(({ reason }) => reason === null)
		.map(({ asset }) => asset.name);
/** The tags whose exe files are outdated; the apk files must be judged the same. */
const outdatedTags = (
	list: Release[],
	protectedTags?: string[],
	keep?: KeepRules
) => {
	const names = outdated(list, protectedTags, resolve(TYPES, keep));
	const tags = (type: string) =>
		names
			.filter((name) => name.endsWith(type))
			.map((name) => name.slice('app-'.length, -type.length));
	assert.deepEqual(tags('.apk'), tags('.exe'));
	return tags('.exe');
};

const EXAMPLE = releases(
	'v0.9.2',
	'v1.8.0',
	'v1.9.3',
	'v2.1.7',
	'v2.2.0',
	'v2.3.4',
	'v2.3.5',
	'v2.4.0-beta.2',
	'v2.4.0',
	'v2.4.1'
);

describe('rateAssets', () => {
	it('says why a file is kept', () => {
		const rated = rateAssets(EXAMPLE, resolve(), ['v1.8.0'], NOW)
			.filter(({ asset }) => asset.name.endsWith('.exe'))
			.map(({ tag, reason }) => [tag, reason]);
		assert.deepEqual(Object.fromEntries(rated), {
			'v0.9.2': null,
			'v1.8.0': 'keep/ tag',
			'v1.9.3': 'previous major version',
			'v2.1.7': null,
			'v2.2.0': 'last patch of a recent minor version',
			'v2.3.4': null,
			'v2.3.5': 'last patch of a recent minor version',
			'v2.4.0-beta.2': null,
			'v2.4.0': 'newest',
			'v2.4.1': 'newest',
		});
	});

	it('follows changed rules', () => {
		assert.deepEqual(
			outdatedTags(EXAMPLE, [], { minors: 1, previousMajor: false }),
			EXAMPLE.map(({ tag_name }) => tag_name).slice(0, -2)
		);
		assert.deepEqual(outdatedTags(EXAMPLE, [], { minors: 4 }), [
			'v0.9.2',
			'v1.8.0',
			'v2.3.4',
			'v2.4.0-beta.2',
		]);
	});

	it('a type can have its own rules, here only the newest file', () => {
		const newest = { newest: 1, minors: 0, previousMajor: false, days: 0 };
		const types = resolve([
			{ name: 'exe', match: /\.exe$/ },
			{ name: 'apk', match: /\.apk$/, keep: newest },
		]);
		const fresh = release('v1.1.0', { published_at: NOW.toISOString() });
		assert.deepEqual(
			outdated([...releases('v1.0.0', 'v1.2.0'), fresh], [], types),
			['app-v1.0.0.apk', 'app-v1.1.0.apk']
		);
	});

	it('a release without files does not take the place of one that has them', () => {
		const broken = (tag: string) => release(tag, { types: [] });
		assert.deepEqual(
			outdatedTags([
				...releases('v2.4.0', 'v2.4.1'),
				broken('v2.4.2'),
				release('v2.4.3'),
			]),
			['v2.4.0']
		);
		assert.deepEqual(
			outdatedTags([
				...releases('v2.2.0', 'v2.3.5', 'v2.4.1', 'v2.4.2'),
				broken('v3.0.0'),
			]),
			[]
		);
	});

	it('judges every type on its own: without a new apk the old ones stay', () => {
		const noApk = (tag: string) => release(tag, { types: ['exe'] });
		assert.deepEqual(
			outdated([
				...releases('v1.0.0', 'v1.0.1'),
				noApk('v1.0.2'),
				noApk('v1.0.3'),
			]),
			['app-v1.0.0.exe', 'app-v1.0.1.exe']
		);
	});

	it('several files of one type in a release count as one version', () => {
		const two = (tag: string) =>
			release(tag, { types: ['arm64.apk', 'x64.apk'] });
		assert.deepEqual(
			outdated([
				two('v1.0.0'),
				two('v1.0.1'),
				two('v1.0.2'),
			]),
			['app-v1.0.0.arm64.apk', 'app-v1.0.0.x64.apk']
		);
	});

	it('a broken upload does not count, and is not touched', () => {
		const broken = release('v2.4.2', { types: ['exe'] });
		broken.assets[0]!.state = 'starter';
		assert.deepEqual(
			outdated([
				release('v2.4.1'),
				broken,
				release('v2.4.3'),
			]),
			[]
		);
	});

	it('compares versions, not texts or dates', () => {
		assert.deepEqual(
			outdatedTags(
				releases(
					'v0.1.0-alpha.9',
					'v0.1.0-alpha.10',
					'v0.1.0-alpha.2',
					'v0.1.0-beta.1'
				)
			),
			['v0.1.0-alpha.9', 'v0.1.0-alpha.2']
		);
		const late = release('v1.2.1', {
			published_at: '2027-06-01T00:00:00Z',
		});
		assert.deepEqual(
			outdatedTags([
				...releases('v1.2.0', 'v1.3.0', 'v1.4.0', 'v1.4.1'),
				late,
			]),
			['v1.2.0']
		);
	});

	it('new pre-releases do not push out finished versions', () => {
		assert.deepEqual(
			outdatedTags(
				releases(
					'v1.0.0',
					'v1.1.0',
					'v1.2.0-rc.1',
					'v1.2.0-rc.2',
					'v1.2.0-rc.3'
				)
			),
			['v1.2.0-rc.1']
		);
	});

	it('the previous major version keeps its last release, also when a number was skipped', () => {
		assert.deepEqual(
			outdatedTags(releases('v0.9.0', 'v1.9.3', 'v3.0.0', 'v3.0.1')),
			['v0.9.0']
		);
	});

	it('keeps everything younger than 14 days', () => {
		assert.deepEqual(
			outdatedTags([
				release('v0.1.0-alpha.1', {
					published_at: '2027-06-16T11:59:00Z',
				}),
				release('v0.1.0-alpha.2', {
					published_at: '2027-06-16T12:01:00Z',
				}),
				...releases('v0.1.0-alpha.3', 'v0.1.0-alpha.4'),
			]),
			['v0.1.0-alpha.1']
		);
	});

	it('does not touch drafts and tags that are not a version', () => {
		assert.deepEqual(
			outdatedTags([
				release('v0.0.1', { draft: true }),
				release('v0.0.2', { published_at: null }),
				...releases(
					'nightly',
					'v1',
					'v0.0.3+a',
					'v01.0.0',
					'v1.0.0-01',
					'v0.1.0',
					'v1.0.0',
					'v1.0.1',
					'v1.0.2'
				),
			]),
			['v1.0.0']
		);
	});

	it('finds every file with a regular expression that has the flag g', () => {
		assert.equal(
			outdated(EXAMPLE, [], resolve([{ name: 'exe', match: /\.exe$/g }]))
				.length,
			5
		);
	});
});

describe('resolveAssetTypes', () => {
	it('stops without types and with rules that make no sense', () => {
		assert.throws(
			() => resolveAssetTypes({ repo: 'owner/repo' }),
			/pruneAssets\.types is missing/
		);
		assert.throws(() => resolve([]), /pruneAssets\.types is missing/);
		assert.throws(() => resolve(TYPES, { newest: 0 }), /keep\.newest/);
		assert.throws(() => resolve(TYPES, { minors: -1 }), /keep\.minors/);
		assert.throws(() => resolve(TYPES, { days: NaN }), /keep\.days/);
		assert.throws(
			() => resolve(TYPES, { newest: undefined }),
			/keep\.newest/
		);
	});
});

it('protectedTagsOf reads keep/ tags and refuses one without a release', () => {
	const list = releases('v1.0.0', 'v1.1.0');
	assert.deepEqual(protectedTagsOf(['refs/tags/keep/v1.0.0'], list), [
		'v1.0.0',
	]);
	assert.throws(
		() => protectedTagsOf(['refs/tags/keep/v1.0.9'], list),
		/keep\/ tag: v1\.0\.9/
	);
});

describe('release-kit prune-assets', () => {
	const bin = path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		'../bin/release-kit.js'
	);
	const dir = mkdtempSync(path.join(tmpdir(), 'release-kit-prune-'));
	after(() => rmSync(dir, { recursive: true, force: true }));
	const log = path.join(dir, 'deleted');
	const stub = path.join(dir, 'fetch.mjs');
	// The command uses the real date, so these must be old on any day.
	const list = ['v1.0.0', 'v1.0.1', 'v1.0.2'].map((tag) =>
		release(tag, { published_at: '2020-01-01T00:00:00Z' })
	);
	writeFileSync(
		path.join(dir, 'release.config.ts'),
		`export default { repo: 'owner/repo', pruneAssets: { types: [{ name: 'apk', match: /\\.apk$/ }] } };\n`
	);
	// Stands in for GitHub: two pages of releases, one keep/ tag, deleting.
	writeFileSync(
		stub,
		`import { appendFileSync } from 'node:fs';
const releases = ${JSON.stringify(list)};
const json = (data, headers = {}) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', ...headers } });
globalThis.fetch = async (url, { method }) => {
	const { pathname, searchParams, origin } = new URL(url);
	if (method === 'DELETE') {
		appendFileSync(${JSON.stringify(log)}, pathname + '\\n');
		return new Response(null, { status: 204 });
	}
	if (pathname.includes('/git/matching-refs/')) return json(process.env.KEEP ? [{ ref: 'refs/tags/keep/' + process.env.KEEP }] : []);
	if (pathname !== '/repos/owner/repo/releases') throw new Error('unexpected ' + url);
	if (searchParams.get('page') === '2') return process.env.PAGE_FAILS ? new Response('{}', { status: 500 }) : json(releases.slice(0, 1));
	return json(releases.slice(1), { link: '<' + origin + pathname + '?page=2>; rel="next"' });
};
`
	);
	const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
		writeFileSync(log, '');
		const result = spawnSync(
			process.execPath,
			[
				'--import',
				stub,
				bin,
				'prune-assets',
				...args,
			],
			{
				cwd: dir,
				encoding: 'utf-8',
				env: {
					...process.env,
					GITHUB_TOKEN: 'none',
					GITHUB_STEP_SUMMARY: '',
					NO_COLOR: '1',
					...env,
				},
			}
		);
		return { ...result, deleted: readFileSync(log, 'utf-8') };
	};

	it('only lists the files without --delete', () => {
		const { status, stdout, stderr, deleted } = run([]);
		assert.equal(status, 0, stderr);
		assert.match(stdout, /Dry run, would delete: 1 files, 1 MB/);
		assert.match(stdout, /v1\.0\.0 \| app-v1\.0\.0\.apk \| \*\*outdated/);
		assert.equal(deleted, '');
	});

	it('--delete deletes the outdated files and nothing else', () => {
		const { status, stderr, deleted } = run(['--delete']);
		assert.equal(status, 0, stderr);
		const { id } = list[0]!.assets.find(({ name }) =>
			name.endsWith('.apk')
		)!;
		assert.equal(deleted, `/repos/owner/repo/releases/assets/${id}\n`);
	});

	it('a keep/ tag protects a version', () => {
		assert.equal(run(['--delete'], { KEEP: 'v1.0.0' }).deleted, '');
	});

	it('deletes nothing when something is wrong', () => {
		for (const [args, env] of [
			[['--delete'], { PAGE_FAILS: '1' }],
			[['--delete'], { KEEP: 'v9.9.9' }],
			[['--delete'], { GITHUB_TOKEN: '' }],
			[['--delete', '--unknown'], {}],
			[['--delete', '1.0.0'], {}],
		] as [string[], NodeJS.ProcessEnv][]) {
			const { status, deleted } = run(args, env);
			assert.equal(status, 1, JSON.stringify([args, env]));
			assert.equal(deleted, '');
		}
	});
});
