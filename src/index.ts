import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import pc from 'picocolors';
import type { ParsedArgs } from './cli';
import { parseArgs } from './cli';
import { resolveConfig } from './config';
import {
	validateVersionIsHigher,
	validateNoSkippedVersions,
	checkCleanWorkingTree,
	checkChangelogHasUnreleased,
	checkChangelogSections,
	checkBranchIsRelease,
	checkGitHubToken,
	checkNpmAuth,
	runPreflights,
} from './checks';
import { fatalError, ReleaseStop } from './errors';
import { getCurrentVersionFromFile, bumpAllFiles } from './version';
import {
	checkSectionsAreUnique,
	parseChangelog,
	readChangelog,
	releaseBodyOf,
	releaseChangelog,
} from './changelog';
import {
	checkout,
	commitOf,
	createGit,
	fileAt,
	getCurrentBranch,
	gitStageAllAndCommit,
} from './git';
import {
	checkLocalMerge,
	isReleaseCommit,
	mergeAndPush,
	releaseCommitMessage,
	type LocalMerge,
} from './local-merge';
import { createGitHubRelease, parseRepoUrl } from './github';
import { npmPublish, publishedOnNpm, runBuild } from './npm';
import {
	STATE_FILE,
	clearState,
	isCompleted,
	loadState,
	saveState,
	type PipelineState,
	type StepKey,
} from './state';
import type { SimpleGit } from 'simple-git';
import type { ReleaseConfig } from './types';

export const release = async (userConfig: ReleaseConfig): Promise<void> => {
	try {
		await runRelease(userConfig);
	} catch (err) {
		if (!(err instanceof ReleaseStop)) throw err;
		console.error(pc.red('ERROR'), err.message);
		process.exit(1);
	}
};

const runRelease = async (userConfig: ReleaseConfig): Promise<void> => {
	const cwd = process.cwd();
	const config = resolveConfig(cwd, userConfig);

	// 1. Parse version and flags from CLI args
	const args: ParsedArgs = parseArgs();
	const { version, dryRun } = args;

	if (dryRun) {
		console.log(pc.yellow('--dry-run: no mutations will be made'));
	}
	if (args.noPublish.length > 0) {
		console.log(
			pc.yellow(`--no-publish: skipping ${args.noPublish.join(', ')}`)
		);
	}
	console.log(
		pc.blue(`Publishing v${version}${dryRun ? ' (dry-run)' : ''}…`)
	);

	const git = createGit(cwd);

	// Guard: bumpFiles must be configured
	const pkgs = config.bumpFiles;
	if (!pkgs || pkgs.length === 0) {
		fatalError(
			'No bumpFiles configured. At least one file (e.g. package.json) is required.'
		);
	}
	// The version source of truth: package.json when present, otherwise the
	// first bump file (e.g. a gradle file in Android-only projects).
	const versionFilePath =
		pkgs.find((bf) => bf.path.endsWith('package.json'))?.path ??
		pkgs[0]!.path;
	const changelogPath = config.changelog?.path;
	if (!changelogPath) {
		fatalError(
			'changelog.path is required. Set changelog.path in your release config.'
		);
	}

	// Check for resume state before pre-flight (some checks depend on it)
	const currentBranch = await getCurrentBranch(git);
	const progress = loadState(cwd);
	const state =
		progress ?? (await committedBefore(git, version, currentBranch));
	const releaseBranch = state?.releaseBranch ?? currentBranch;
	const completedStep = state?.completedStep ?? null;

	if (state && state.version !== version) {
		fatalError(
			`The release of ${state.version} is not finished (last step: ${state.completedStep}). ` +
				`Finish it with release-kit ${state.version}. If you don't want it any more, delete ${STATE_FILE}.`
		);
	}
	if (
		state &&
		releaseBranch !== currentBranch &&
		!isCompleted(state.completedStep, 'push')
	) {
		// After the push the branch no longer matters: the rest runs on the released commit.
		fatalError(
			`The release of ${version} was started on ${releaseBranch}. Check that branch out and run release-kit again. ` +
				'If Git refuses because a merge was interrupted: git merge --abort, or git reset --hard, which drops uncommitted changes.'
		);
	}
	if (state) {
		console.log(pc.blue(`Resuming from step "${state.completedStep}"`));
	}

	// Restore saved flags on resume, a flag of either run counts.
	// noTest/noLint store inverse semantics: true means "was skipped" (--no-test / --no-lint).
	const effectiveNoPublish = [
		...new Set([...(state?.noPublish ?? []), ...args.noPublish]),
	];

	let released = state?.released;

	const done = (step: StepKey) =>
		completedStep ? isCompleted(completedStep, step) : false;

	// Helper: should we attempt to publish to a given target?
	const shouldPublish = (target: 'github' | 'npm'): boolean => {
		if (effectiveNoPublish.includes(target)) return false;
		if (target === 'github') return config.publish?.github !== false;
		if (target === 'npm') return !!config.publish?.npm;
		return false;
	};

	// 2. Pre-flight validations (some skipped on resume)
	// First, because changes of an interrupted run would confuse the other checks
	await checkCleanWorkingTree(git);
	if (!done('bump')) {
		const currentVersion = await validateVersionIsHigher(
			version,
			versionFilePath,
			git
		);
		validateNoSkippedVersions(currentVersion, version);
	} else {
		console.log(pc.yellow('Skipping version check (already bumped)'));
	}
	if (config.changelog && !done('changelog')) {
		checkChangelogHasUnreleased(changelogPath);
		checkChangelogSections(changelogPath);
	} else if (config.changelog) {
		console.log(
			pc.yellow('Skipping [Unreleased] check (already released)')
		);
	}
	const merge: LocalMerge = {
		git,
		cwd,
		version,
		repo: config.repo,
		releaseBranch,
		main: config.branches!.main!,
		development: config.branches!.development!,
		changelogPath,
		beforePush: () => {
			checkReleaseContent();
			buildForNpm();
		},
	};
	if (!done('push')) {
		await checkBranchIsRelease(git, config.branches!.releasePrefix!);
		if (!(await git.raw(['check-ignore', STATE_FILE]).catch(() => ''))) {
			fatalError(
				`Add ${STATE_FILE} to .gitignore: release-kit keeps its progress there.`
			);
		}
		if (!done('commit')) {
			checkSectionsAreUnique(readChangelog(changelogPath), '');
		}
		await checkLocalMerge(merge, {
			started: done('commit'),
			maybePushed: progress !== null,
			changelogCheck: args.changelogCheck,
		});
	}
	if (shouldPublish('github')) parseRepoUrl(config.repo);
	if (shouldPublish('github') && !done('github_release')) {
		checkGitHubToken();
	}
	if (shouldPublish('npm') && !done('npm_publish')) {
		checkNpmAuth();
		if (!done('push') && publishedOnNpm(version, cwd)) {
			fatalError(`${version} is already on npm.`);
		}
	}
	if (!done('push')) {
		// Re-apply saved flags on resume
		const preflightTest = state?.noTest ? false : args.test;
		const preflightLint = state?.noLint ? false : args.lint;
		runPreflights(config, cwd, {
			test: preflightTest,
			lint: preflightLint,
		});
		await checkCleanWorkingTree(
			git,
			'The checks (typecheck, lint, tests) left changes. Commit them, or let Git ignore them:'
		);
	}

	// 3. Dry-run: stop here, before any mutations
	if (dryRun) {
		console.log(
			pc.green(
				'All pre-flight checks passed. Ready to publish v' +
					version +
					'.'
			)
		);
		console.log(pc.yellow('Run again without --dry-run to publish.'));
		return;
	}

	// On resume, preserve the originally-saved noTest/noLint flags so they
	// survive through subsequent save() calls.
	const save = (step: StepKey) =>
		saveState(cwd, {
			version,
			completedStep: step,
			releaseBranch,
			released,
			noPublish:
				effectiveNoPublish.length > 0 ? effectiveNoPublish : undefined,
			// Inverse semantics: true means "was skipped" (--no-test / --no-lint)
			noTest: state?.noTest ?? (args.test ? undefined : true),
			noLint: state?.noLint ?? (args.lint ? undefined : true),
		});

	/** Runs a step unless an earlier run completed it. New steps: add the key to `STEP_ORDER`, too. */
	const step = async (
		key: StepKey,
		run: () => void | Promise<void>
	): Promise<void> => {
		if (done(key)) return;
		await run();
		// Until the commit there is only changed files, which are restored on an error.
		if (isCompleted(key, 'commit')) save(key);
	};

	/** Before the push: the commit that gets the tag must be this version, whatever happened before. */
	function checkReleaseContent(): void {
		for (const { path: file, type, key } of pkgs!) {
			const found = getCurrentVersionFromFile(file, type, key);
			if (found !== version) {
				fatalError(
					`${path.relative(cwd, file)} has version ${found} in the release commit, not ${version}. Nothing was pushed.`
				);
			}
		}
	}

	function buildForNpm(): void {
		const npmConfig = config.publish?.npm;
		const buildCommand =
			typeof npmConfig === 'object' && npmConfig.buildCommand;
		if (buildCommand && shouldPublish('npm')) runBuild(buildCommand, cwd);
	}

	const filesBefore = new Map(
		[...pkgs.map((bumpFile) => bumpFile.path), changelogPath].map(
			(file) => [file, readFileSync(file)] as const
		)
	);
	try {
		// 4. Bump version in all configured files
		await step('bump', () => {
			const currentVersion = getCurrentVersionFromFile(versionFilePath);
			bumpAllFiles(config, currentVersion, version);
		});

		// 5. Release changelog
		await step('changelog', () =>
			releaseChangelog(version, changelogPath, config.repo)
		);

		// 6. Stage & commit on release branch
		await step('commit', () =>
			gitStageAllAndCommit(git, releaseCommitMessage(version))
		);
	} catch (err) {
		// The tree was clean before, so the next run can start from the beginning.
		if (!done('commit')) {
			try {
				for (const [file, content] of filesBefore)
					writeFileSync(file, content);
				await git.raw(['reset', '--quiet']);
			} catch (restoreError) {
				console.warn(
					pc.yellow(
						`Could not restore the changed files, git status shows them: ${String(restoreError)}`
					)
				);
			}
		}
		throw err;
	}

	// 7. Merge into main and development, build for npm, push both and the tag at once
	await step('push', async () => {
		released = await mergeAndPush(merge);
	});

	// From here on the release is public. Everything below uses the released
	// commit by its hash: a branch or a local tag could be something else.
	const tag = `v${version}`;
	try {
		await checkout(git, '--detach', released!);

		// 8. GitHub release
		await step('github_release', async () => {
			if (!shouldPublish('github')) {
				console.log(pc.yellow('Skipping GitHub release'));
				return;
			}
			const changelogFile = path
				.relative(cwd, changelogPath)
				.split(path.sep)
				.join('/');
			const changelog = await fileAt(git, released!, changelogFile);
			const githubConfig = config.publish?.github;
			await createGitHubRelease(
				version,
				config.repo,
				releaseBodyOf(version, parseChangelog(changelog ?? '')),
				typeof githubConfig === 'object' ? githubConfig : undefined
			);
		});

		// 9. npm publish. The build before the push only showed that it works: since
		// then, a Git hook or another branch may have changed its output.
		await step('npm_publish', async () => {
			if (!shouldPublish('npm')) {
				if (effectiveNoPublish.includes('npm')) {
					console.log(pc.yellow('Skipping npm publish'));
				}
				return;
			}
			const onNpm = publishedOnNpm(version, cwd);
			if (onNpm) {
				if (onNpm.gitHead && onNpm.gitHead !== released) {
					fatalError(
						`${version} on npm was published from another commit (${onNpm.gitHead}).`
					);
				}
				console.log(pc.green(`${version} is already on npm`));
				return;
			}
			buildForNpm();
			if (
				(await commitOf(git, 'HEAD')) !== released ||
				!(await git.status()).isClean()
			) {
				fatalError(
					'The build changed the released files or commit. Nothing was published to npm.'
				);
			}
			npmPublish(version, false, cwd);
		});
	} catch (err) {
		console.error(
			pc.yellow(
				`${tag} is on GitHub, but the release is not finished. Fix the problem and run the same command again.`
			)
		);
		await goToDevelopment();
		fatalError(err instanceof Error ? err.message : String(err));
	}
	await goToDevelopment();

	async function goToDevelopment(): Promise<void> {
		try {
			await checkout(git, merge.development);
		} catch (err) {
			console.warn(
				pc.yellow(
					`Could not check out ${merge.development}: ${err instanceof Error ? err.message : String(err)}`
				)
			);
		}
	}

	clearState(cwd);
	console.log(pc.green(`Done — v${version} published successfully.`));
};

/**
 * The state of a run that was interrupted between the release commit and saving
 * its progress.
 */
async function committedBefore(
	git: SimpleGit,
	version: string,
	releaseBranch: string
): Promise<PipelineState | null> {
	const last = await git
		.raw([
			'log',
			'-1',
			'--format=%s',
		])
		.catch(() => '');
	return isReleaseCommit(last, version)
		? { version, completedStep: 'commit', releaseBranch }
		: null;
}

// Re-export for consumers
export { defineConfig } from './types';
export { pruneAssets } from './prune-assets';
export type {
	AssetType,
	BumpFile,
	KeepRules,
	ReleaseConfig,
	VersionCodeConfig,
} from './types';
