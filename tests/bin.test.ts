import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// End-to-end smoke test of the published entry point: runs `bin/release-kit.js
// --dry-run` in a throwaway consumer project, the way `npx release-kit` does.
// Guards against loader regressions such as ERR_PACKAGE_PATH_NOT_EXPORTED when
// a dependency (keep-a-changelog >= 3.3) only exports an `import` condition.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin = path.join(repoRoot, 'bin/release-kit.js');

const tmpDirs: string[] = [];

after(() => {
	for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
	const result = spawnSync(
		'git',
		[
			'-c',
			'user.name=release-kit-test',
			'-c',
			'user.email=test@example.invalid',
			'-c',
			'commit.gpgsign=false',
			'-c',
			'core.hooksPath=/dev/null',
			...args,
		],
		{ cwd, encoding: 'utf-8' }
	);
	assert.equal(result.status, 0, result.stderr);
}

function createConsumer(packageType: 'module' | undefined): string {
	const dir = mkdtempSync(path.join(tmpdir(), 'release-kit-bin-'));
	tmpDirs.push(dir);

	writeFileSync(
		path.join(dir, 'package.json'),
		JSON.stringify(
			{
				name: 'consumer',
				version: '0.0.1',
				...(packageType ? { type: packageType } : {}),
			},
			null,
			2
		) + '\n'
	);
	writeFileSync(
		path.join(dir, 'release.config.ts'),
		[
			"import { defineConfig } from '@jhotadhari/release-kit';",
			'',
			'export default defineConfig({',
			"\trepo: 'https://github.com/owner/repo',",
			'\tpublish: { github: false, npm: false },',
			'\tpreflight: { typecheck: false, lint: false, test: false },',
			'});',
			'',
		].join('\n')
	);
	writeFileSync(
		path.join(dir, 'CHANGELOG.md'),
		'# Changelog\n\n## [Unreleased]\n\n### Added\n\n- Something new\n'
	);
	writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.release-kit-state.json\n');

	// Resolve the package the way a consumer install does.
	mkdirSync(path.join(dir, 'node_modules/@jhotadhari'), { recursive: true });
	symlinkSync(repoRoot, path.join(dir, 'node_modules/@jhotadhari/release-kit'), 'dir');

	git(dir, 'init', '-q', '-b', 'release/0.0.2');
	git(dir, 'add', '-A');
	git(dir, 'commit', '-q', '-m', 'init');

	const remote = mkdtempSync(path.join(tmpdir(), 'release-kit-bin-remote-'));
	tmpDirs.push(remote);
	git(remote, 'init', '-q', '--bare');
	git(dir, 'remote', 'add', 'origin', remote);
	git(dir, 'push', '-q', 'origin', 'HEAD:refs/heads/main', 'HEAD:refs/heads/development');

	return dir;
}

function runDryRun(cwd: string) {
	return spawnSync(process.execPath, [bin, '0.0.2', '--dry-run'], {
		cwd,
		encoding: 'utf-8',
		env: { ...process.env, NO_COLOR: '1' },
	});
}

describe('bin/release-kit.js', () => {
	for (const packageType of ['module', undefined] as const) {
		const label = packageType ? '"type": "module"' : 'CommonJS (no "type")';

		it(`passes --dry-run in a ${label} consumer`, () => {
			const result = runDryRun(createConsumer(packageType));
			const output = `${result.stdout}\n${result.stderr}`;

			assert.doesNotMatch(output, /ERR_PACKAGE_PATH_NOT_EXPORTED|ERR_REQUIRE_/);
			assert.equal(result.status, 0, output);
			assert.match(result.stdout, /All pre-flight checks passed/);
		});
	}
});
