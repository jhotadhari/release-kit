import path from 'path';
import { writeFileSync } from 'fs';
import pc from 'picocolors';
import type { SimpleGit } from 'simple-git';
import {
	lateChanges,
	mergeChangelogs,
	misfiledEntries,
	writeChangelog,
} from './changelog';
import { ReleaseStop } from './errors';
import { commitOf, commitsBetween, fileAt, isMerging } from './git';

/**
 * The local way to get a release into `main` and `development`: both merges are
 * made here and pushed together with the tag, all or nothing.
 *
 * The merges are made on a detached HEAD. The local branches move only after
 * GitHub has accepted the push, so a stop before that leaves them alone.
 */
export interface LocalMerge {
	git: SimpleGit;
	cwd: string;
	version: string;
	repo: string;
	releaseBranch: string;
	main: string;
	development: string;
	/** Absolute path. */
	changelogPath: string;
	/** Runs on the commit that gets the tag, before anything is pushed. */
	beforePush?: () => void;
}

const PUSH_ATTEMPTS = 3;
const EMPTY_CHANGELOG = '# Changelog\n';

interface RemoteRefs {
	main?: string;
	development?: string;
	tag?: string;
}

const messageOf = (err: unknown): string =>
	(err instanceof Error ? err.message : String(err)).trim();

const list = (lines: string[], max = 20): string =>
	[
		...lines.slice(0, max).map((line) => `  ${line}`),
		...(lines.length > max ? [`  … and ${lines.length - max} more`] : []),
	].join('\n');

const changelogFile = (m: LocalMerge): string =>
	path.relative(m.cwd, m.changelogPath).split(path.sep).join('/');

/** Asks GitHub itself, not the last fetched state. Throws when it can't be reached. */
async function remoteRefs(m: LocalMerge): Promise<RemoteRefs> {
	const tagRef = `refs/tags/v${m.version}`;
	const output = await m.git.raw([
		'ls-remote',
		'origin',
		`refs/heads/${m.main}`,
		`refs/heads/${m.development}`,
		tagRef,
		`${tagRef}^{}`,
	]);
	const refs = new Map(
		output
			.split('\n')
			.filter(Boolean)
			.map((line) => line.split('\t').reverse() as [string, string])
	);
	return {
		main: refs.get(`refs/heads/${m.main}`),
		development: refs.get(`refs/heads/${m.development}`),
		tag: refs.get(`${tagRef}^{}`) ?? refs.get(tagRef),
	};
}

/** Local branches may be behind GitHub, but must not have commits of their own. */
async function checkNothingUnpushed(m: LocalMerge): Promise<void> {
	for (const branch of [m.main, m.development]) {
		if (!(await commitOf(m.git, `refs/remotes/origin/${branch}`))) {
			throw new ReleaseStop(
				`Branch "${branch}" does not exist on origin.`
			);
		}
		if (!(await commitOf(m.git, `refs/heads/${branch}`))) continue;
		const unpushed = await m.git.raw([
			'log',
			'--format=%h %s',
			`refs/remotes/origin/${branch}..refs/heads/${branch}`,
		]);
		if (unpushed.trim()) {
			throw new ReleaseStop(
				`Local "${branch}" has commits that are not on origin. Push or remove them first:\n` +
					list(unpushed.trim().split('\n'))
			);
		}
	}
}

/** Everything that can be checked before the first change, also in a dry run. */
export async function checkLocalMerge(
	m: LocalMerge,
	options: { started: boolean; changelogCheck: boolean }
): Promise<void> {
	await m.git.fetch(['origin', '--tags']);
	await checkNothingUnpushed(m);
	if (options.started) return;

	if ((await remoteRefs(m)).tag) {
		throw new ReleaseStop(`Tag v${m.version} already exists on origin.`);
	}

	const development = `refs/remotes/origin/${m.development}`;
	const notIncluded = await commitsBetween(m.git, 'HEAD', development);
	if (notIncluded.length > 0) {
		console.log(
			pc.yellow(
				`Not in this release: ${notIncluded.length} commit(s) on ${m.development} that are not on ${m.releaseBranch}:\n` +
					list(notIncluded)
			)
		);
	}

	const file = changelogFile(m);
	const base = (
		await m.git.raw([
			'merge-base',
			'HEAD',
			development,
		])
	).trim();
	try {
		lateChanges(
			(await fileAt(m.git, base, file)) ?? EMPTY_CHANGELOG,
			(await fileAt(m.git, development, file)) ?? EMPTY_CHANGELOG
		);
	} catch (err) {
		if (!(err instanceof ReleaseStop)) throw err;
		throw new ReleaseStop(
			`${err.message}\nMerge origin/${m.development} into ${m.releaseBranch} and run release-kit again.`
		);
	}

	if (options.changelogCheck) await checkReleasedSections(m.git, file);
}

/** No section of a released version may have entries its tag doesn't know. */
export async function checkReleasedSections(
	git: SimpleGit,
	file: string
): Promise<void> {
	const current = (await fileAt(git, 'HEAD', file)) ?? EMPTY_CHANGELOG;
	const found: string[] = [];
	for (const tag of (
		await git.raw([
			'tag',
			'--list',
			'v*',
		])
	).split('\n')) {
		if (!tag) continue;
		const atTag = await fileAt(git, `refs/tags/${tag}`, file);
		if (atTag === null) continue;
		const entries = misfiledEntries(tag.slice(1), current, atTag);
		if (entries.length > 0) {
			found.push(
				`[${tag.slice(1)}], one or more of:`,
				...entries.map((entry) => `  - ${entry.slice(0, 160)}`)
			);
		}
	}
	if (found.length > 0) {
		throw new ReleaseStop(
			'CHANGELOG.md has entries under versions that were released without them:\n' +
				list(found) +
				'\nMove them to the version that contains the change, or to [Unreleased]. ' +
				'If they are right where they are: --no-changelog-check.'
		);
	}
}

/** Aborts an unfinished merge and goes back to where the release was started. */
async function returnToReleaseBranch(m: LocalMerge): Promise<void> {
	try {
		if (await isMerging(m.git, m.cwd))
			await m.git.raw(['merge', '--abort']);
		await m.git.raw([
			'checkout',
			'--quiet',
			m.releaseBranch,
		]);
	} catch (err) {
		console.warn(
			pc.yellow(
				`Could not go back to ${m.releaseBranch}: ${messageOf(err)}`
			)
		);
	}
}

const startOver = (m: LocalMerge, source: string): string =>
	`To include ${source} in this release, on ${m.releaseBranch}: drop the release commit ` +
	`(git reset --hard HEAD~1), delete .release-kit-state.json, git merge ${source}, and run release-kit again.`;

/** Merges the release branch into HEAD. `resolve` may settle the files it returns before the commit. */
async function mergeReleaseBranch(
	m: LocalMerge,
	target: string,
	message: string,
	resolve?: () => Promise<string>
): Promise<string> {
	const before = await commitOf(m.git, 'HEAD');
	let error = '';
	try {
		await m.git.raw([
			'merge',
			'--no-ff',
			'--no-commit',
			m.releaseBranch,
		]);
	} catch (err) {
		error = messageOf(err);
	}
	if (!(await isMerging(m.git, m.cwd))) {
		throw new ReleaseStop(
			`Could not merge ${m.releaseBranch} into ${target}. ${error}`
		);
	}
	if (resolve) await m.git.add(await resolve());

	const conflicts = (
		await m.git.raw([
			'diff',
			'--name-only',
			'--diff-filter=U',
		])
	).trim();
	if (conflicts) {
		throw new ReleaseStop(
			`${m.releaseBranch} conflicts with ${target} in:\n` +
				`${list(conflicts.split('\n'))}\n` +
				startOver(m, `origin/${target}`)
		);
	}

	await m.git.raw([
		'commit',
		'-m',
		message,
	]);
	const after = await commitOf(m.git, 'HEAD');
	if (!after || after === before) {
		throw new ReleaseStop(`Could not commit the merge into ${target}.`);
	}
	return after;
}

async function mergeIntoDevelopment(
	m: LocalMerge,
	developmentBase: string
): Promise<string> {
	await m.git.raw([
		'checkout',
		'--quiet',
		'--detach',
		developmentBase,
	]);
	const file = changelogFile(m);
	const base = (
		await m.git.raw([
			'merge-base',
			developmentBase,
			m.releaseBranch,
		])
	).trim();

	return mergeReleaseBranch(
		m,
		m.development,
		`Merge branch '${m.releaseBranch}' into ${m.development}`,
		async () => {
			const at = async (ref: string) =>
				(await fileAt(m.git, ref, file)) ?? EMPTY_CHANGELOG;
			let merged;
			try {
				merged = mergeChangelogs(m.version, {
					base: await at(base),
					development: await at(developmentBase),
					release: await at(m.releaseBranch),
				});
			} catch (err) {
				if (!(err instanceof ReleaseStop)) throw err;
				throw new ReleaseStop(
					`${err.message}\n${startOver(m, `origin/${m.development}`)}`
				);
			}
			// The merge may have left conflict markers, or removed the file.
			writeFileSync(m.changelogPath, '');
			writeChangelog(merged, m.changelogPath, m.repo);
			return file;
		}
	);
}

/** Moves the local branches to what is on GitHub now. The release is public, so problems only warn. */
async function followOrigin(m: LocalMerge, released: string): Promise<void> {
	try {
		if (!(await commitOf(m.git, `refs/tags/v${m.version}`))) {
			await m.git.raw([
				'tag',
				`v${m.version}`,
				released,
			]);
		}
		for (const branch of [m.main, m.development]) {
			const remote = `refs/remotes/origin/${branch}`;
			const local = await commitOf(m.git, `refs/heads/${branch}`);
			if (!local) {
				await m.git.raw([
					'branch',
					'--track',
					branch,
					`origin/${branch}`,
				]);
			} else if (local !== (await commitOf(m.git, remote))) {
				// Checked for unpushed commits before, `fetch` refuses anything but a fast-forward.
				await m.git.raw([
					'fetch',
					'--quiet',
					'.',
					`${remote}:refs/heads/${branch}`,
				]);
			}
		}
	} catch (err) {
		console.warn(
			pc.yellow(
				`v${m.version} is pushed, but a local branch could not be updated. Run git pull there. ${messageOf(err)}`
			)
		);
	}
}

/** True if the tag on GitHub is the merge of this release branch. */
async function isThisRelease(m: LocalMerge, tag: string): Promise<boolean> {
	await m.git.fetch(['origin', '--tags']);
	const tip = await commitOf(m.git, `refs/heads/${m.releaseBranch}`);
	return tip !== null && (await commitOf(m.git, `${tag}^2`)) === tip;
}

const unreachable = (m: LocalMerge, err: unknown): ReleaseStop =>
	new ReleaseStop(
		`GitHub can't be reached, so it is not known whether v${m.version} arrived there. ` +
			'Nothing was undone and the progress is kept. ' +
			'Run the same command again when the connection is back: it checks GitHub first.\n' +
			messageOf(err)
	);

/**
 * Merges, runs `beforePush` and pushes. Returns the released commit. If an
 * earlier run already got the push through, only the local branches follow.
 */
export async function mergeAndPush(m: LocalMerge): Promise<string> {
	if (!(await m.git.status()).isClean()) {
		throw new ReleaseStop(
			'Uncommitted changes. Commit or remove them, then run release-kit again.'
		);
	}
	let remote: RemoteRefs;
	let isOurs = false;
	try {
		remote = await remoteRefs(m);
		if (remote.tag) isOurs = await isThisRelease(m, remote.tag);
	} catch (err) {
		throw unreachable(m, err);
	}
	if (remote.tag) {
		if (!isOurs) {
			throw new ReleaseStop(
				`Tag v${m.version} exists on origin, but not from ${m.releaseBranch}.`
			);
		}
		console.log(
			pc.green(
				`v${m.version} is already on GitHub, continuing after the push`
			)
		);
		await m.git.raw([
			'checkout',
			'--quiet',
			'--detach',
			remote.tag,
		]);
		await followOrigin(m, remote.tag);
		return remote.tag;
	}

	try {
		const released = await prepareAndPush(m);
		console.log(
			pc.green(
				`Pushed ${m.main}, ${m.development} and tag v${m.version} together`
			)
		);
		await followOrigin(m, released);
		return released;
	} catch (err) {
		await returnToReleaseBranch(m);
		throw err;
	}
}

async function prepareAndPush(m: LocalMerge): Promise<string> {
	const { git } = m;
	await git.fetch(['origin', '--tags']);
	await checkNothingUnpushed(m);

	const mainBase = (await commitOf(git, `refs/remotes/origin/${m.main}`))!;
	console.log(pc.blue(`Merging ${m.releaseBranch} into ${m.main}…`));
	await git.raw([
		'checkout',
		'--quiet',
		'--detach',
		mainBase,
	]);
	const released = await mergeReleaseBranch(
		m,
		m.main,
		`Merge branch '${m.releaseBranch}'`
	);

	if (m.beforePush) {
		m.beforePush();
		const changed = (
			await git.raw([
				'diff',
				'--name-only',
				'HEAD',
			])
		).trim();
		if (changed) {
			throw new ReleaseStop(
				'The build changed files that are under version control, so the package would differ from the release:\n' +
					list(changed.split('\n'))
			);
		}
	}

	for (let attempt = 1; ; attempt++) {
		const developmentBase = (await commitOf(
			git,
			`refs/remotes/origin/${m.development}`
		))!;
		console.log(
			pc.blue(`Merging ${m.releaseBranch} into ${m.development}…`)
		);
		const merged = await mergeIntoDevelopment(m, developmentBase);

		try {
			await git.raw([
				'push',
				'--atomic',
				'origin',
				`${released}:refs/heads/${m.main}`,
				`${merged}:refs/heads/${m.development}`,
				`${released}:refs/tags/v${m.version}`,
			]);
			return released;
		} catch (pushError) {
			// A failed push may still have arrived. GitHub knows.
			let remote: RemoteRefs;
			try {
				remote = await remoteRefs(m);
			} catch (err) {
				throw unreachable(m, err);
			}
			if (remote.tag === released) {
				await git.fetch(['origin', '--tags']).catch(() => undefined);
				return released;
			}
			if (remote.tag || remote.main !== mainBase) {
				throw new ReleaseStop(
					`Nothing was pushed: ${m.main} or tag v${m.version} changed on GitHub in the meantime. Did someone else make a release?`
				);
			}
			if (remote.development === developmentBase) {
				throw new ReleaseStop(
					`Nothing was pushed. ${messageOf(pushError)}`
				);
			}
			if (attempt === PUSH_ATTEMPTS) {
				throw new ReleaseStop(
					`Nothing was pushed: ${m.development} moved on GitHub during each of ${PUSH_ATTEMPTS} attempts. Run the same command again.`
				);
			}
			await git.fetch(['origin', '--tags']);
			console.log(
				pc.yellow(
					`${m.development} moved on GitHub, merging again. Not in this release:\n` +
						list(
							await commitsBetween(
								git,
								developmentBase,
								`refs/remotes/origin/${m.development}`
							)
						)
				)
			);
		}
	}
}
