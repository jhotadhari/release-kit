import { existsSync } from 'fs';
import path from 'path';
import pc from 'picocolors';
import simpleGit from 'simple-git';
import type { SimpleGit } from 'simple-git';
import { ReleaseStop } from './errors';

export function createGit(root: string): SimpleGit {
	return simpleGit(root);
}

export async function getCurrentBranch(git: SimpleGit): Promise<string> {
	return (await git.status()).current ?? '';
}

/** Commits everything. The tree must be clean before the caller changes it. */
export async function gitStageAllAndCommit(
	git: SimpleGit,
	message: string
): Promise<void> {
	const before = await commitOf(git, 'HEAD');
	await git.add('-A');
	await git.commit(message);
	// A hook that fails without a message is not an error for simple-git.
	if ((await commitOf(git, 'HEAD')) === before) {
		throw new ReleaseStop(
			`Could not commit "${message}". Does a Git hook refuse it?`
		);
	}
	console.log(pc.green(`Committed: ${message}`));
}

/** The commit a ref points to, `null` if it doesn't exist. */
export async function commitOf(
	git: SimpleGit,
	ref: string
): Promise<string | null> {
	try {
		return (
			(
				await git.raw([
					'rev-parse',
					'--verify',
					'--quiet',
					`${ref}^{commit}`,
				])
			).trim() || null
		);
	} catch {
		return null;
	}
}

/** Subjects of the commits in `to` that are not in `from`, newest first, without merge commits. */
export async function commitsBetween(
	git: SimpleGit,
	from: string,
	to: string
): Promise<string[]> {
	const log = await git.raw([
		'log',
		'--no-merges',
		'--format=%h %s',
		`${from}..${to}`,
	]);
	return log.split('\n').filter(Boolean);
}

/** A file (path relative to the project) as it is in `ref`, `null` if it isn't there. */
export async function fileAt(
	git: SimpleGit,
	ref: string,
	relativePath: string
): Promise<string | null> {
	try {
		return await git.raw(['show', `${ref}:./${relativePath}`]);
	} catch {
		return null;
	}
}

export async function isMerging(git: SimpleGit, cwd: string): Promise<boolean> {
	const file = (
		await git.raw([
			'rev-parse',
			'--git-path',
			'MERGE_HEAD',
		])
	).trim();
	return existsSync(path.resolve(cwd, file));
}

/** Switches without overwriting files that Git ignores but the target tracks. */
export async function checkout(
	git: SimpleGit,
	...target: string[]
): Promise<void> {
	await git.raw([
		'checkout',
		'--quiet',
		'--no-overwrite-ignore',
		...target,
	]);
}

/**
 * Files in which merging `theirs` into `ours` conflicts, without touching the
 * working tree. Empty when Git is too old for it (< 2.38).
 */
export async function conflictsBetween(
	git: SimpleGit,
	ours: string,
	theirs: string
): Promise<string[]> {
	try {
		const output = await git.raw([
			'merge-tree',
			'--write-tree',
			'--name-only',
			'--no-messages',
			'-z',
			ours,
			theirs,
		]);
		return output.split('\0').slice(1).filter(Boolean);
	} catch {
		return [];
	}
}
