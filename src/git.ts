import { existsSync } from 'fs';
import path from 'path';
import pc from 'picocolors';
import simpleGit from 'simple-git';
import type { SimpleGit } from 'simple-git';

export function createGit(root: string): SimpleGit {
	return simpleGit(root);
}

export async function getCurrentBranch(git: SimpleGit): Promise<string> {
	return (await git.status()).current ?? '';
}

export async function gitStageAllAndCommit(
	git: SimpleGit,
	message: string
): Promise<void> {
	await git.add('.');
	await git.commit(message);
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
