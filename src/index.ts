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
import { parseChangelog, releaseBodyOf, releaseChangelog } from './changelog';
import {
	createGit,
	fileAt,
	getCurrentBranch,
	gitStageAllAndCommit,
} from './git';
import { checkLocalMerge, mergeAndPush, type LocalMerge } from './local-merge';
import { createGitHubRelease } from './github';
import { runBuild, npmPublish } from './npm';
import {
	loadState,
	saveState,
	clearState,
	isCompleted,
	type StepKey,
} from './state';
import type { ReleaseConfig } from './types';

/** Ends the process with the message of a `ReleaseStop`, once everything is cleaned up. */
async function stopOnError<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (err) {
		if (err instanceof ReleaseStop) fatalError(err.message);
		throw err;
	}
}

export const release = async (userConfig: ReleaseConfig): Promise<void> => {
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
	const releaseBranch = await getCurrentBranch(git);
	const existingState = loadState(cwd);

	if (existingState) {
		if (existingState.version !== version) {
			console.warn(
				pc.yellow(
					`State file version (${existingState.version}) does not match ${version} — starting fresh.`
				)
			);
			clearState(cwd);
		} else if (
			existingState.releaseBranch !== releaseBranch &&
			!isCompleted(existingState.completedStep, 'push')
		) {
			// After the push the branch no longer matters: the rest runs on the tag.
			fatalError(
				`The release of ${version} was started on ${existingState.releaseBranch}. ` +
					'Check that branch out and run release-kit again, ' +
					'or delete .release-kit-state.json to start over.'
			);
		} else {
			console.log(
				pc.blue(`Resuming from step "${existingState.completedStep}"`)
			);
		}
	}

	const state = loadState(cwd);
	const completedStep = state?.completedStep ?? null;
	const stateBranch = state?.releaseBranch ?? releaseBranch;

	// Restore saved flags on resume (state values take precedence over CLI args).
	// noTest/noLint store inverse semantics: true means "was skipped" (--no-test / --no-lint).
	const effectiveNoPublish = state?.noPublish ?? args.noPublish;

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
	// Clean-tree check: skip if already committed (dirty files from bump/changelog are expected)
	if (!done('commit')) {
		await checkCleanWorkingTree(git);
	} else {
		console.log(pc.yellow('Skipping clean tree check (already committed)'));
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
		releaseBranch: stateBranch,
		main: config.branches!.main!,
		development: config.branches!.development!,
		changelogPath,
		beforePush: () => buildForNpm(),
	};
	if (!done('push')) {
		await checkBranchIsRelease(git, config.branches!.releasePrefix!);
		await stopOnError(() =>
			checkLocalMerge(merge, {
				started: done('changelog'),
				changelogCheck: args.changelogCheck,
			})
		);
	} else if (!(await git.status()).isClean()) {
		fatalError(
			'Uncommitted changes. Commit or stash them: the rest of the release runs on the released commit.'
		);
	}
	if (shouldPublish('github') && !done('github_release')) {
		checkGitHubToken();
	}
	if (shouldPublish('npm') && !done('npm_publish')) {
		checkNpmAuth();
	}
	if (!done('push')) {
		// Re-apply saved flags on resume
		const preflightTest = state?.noTest ? false : args.test;
		const preflightLint = state?.noLint ? false : args.lint;
		runPreflights(config, cwd, {
			test: preflightTest,
			lint: preflightLint,
		});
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
			releaseBranch: stateBranch,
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
		save(key);
	};

	let built = false;
	function buildForNpm(): void {
		const npmConfig = config.publish?.npm;
		const buildCommand =
			typeof npmConfig === 'object' && npmConfig.buildCommand;
		if (built || !buildCommand || !shouldPublish('npm')) return;
		runBuild(buildCommand, cwd);
		built = true;
	}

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
		gitStageAllAndCommit(git, `chore: release v${version}`)
	);

	// 7. Merge into main and development, build for npm, push both and the tag at once
	await step('push', async () => {
		await stopOnError(() => mergeAndPush(merge));
	});

	// From here on the release is public. Everything below uses the released
	// commit, never development, which may already have newer work.
	const tag = `v${version}`;
	try {
		await git.raw([
			'checkout',
			'--quiet',
			'--detach',
			`refs/tags/${tag}`,
		]);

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
			const changelog = await fileAt(
				git,
				`refs/tags/${tag}`,
				changelogFile
			);
			const githubConfig = config.publish?.github;
			await createGitHubRelease(
				version,
				config.repo,
				releaseBodyOf(version, parseChangelog(changelog ?? '')),
				typeof githubConfig === 'object' ? githubConfig : undefined
			);
		});

		// 9. npm publish. On resume the build is repeated here: the files of the
		// first one may be gone, or come from another branch by now.
		await step('npm_publish', () => {
			if (shouldPublish('npm')) {
				buildForNpm();
				npmPublish(version, false, cwd);
			} else if (effectiveNoPublish.includes('npm')) {
				console.log(pc.yellow('Skipping npm publish'));
			}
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
			await git.raw([
				'checkout',
				'--quiet',
				merge.development,
			]);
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

// Re-export for consumers
export { defineConfig } from './types';
export type { ReleaseConfig, BumpFile, VersionCodeConfig } from './types';
