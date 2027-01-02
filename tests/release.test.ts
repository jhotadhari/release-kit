import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Whole releases with the real command: a bare repository stands in for GitHub,
// a second clone for a colleague, stubs for the npm client and GitHub's API.

const repoRoot = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	'..'
);
const realGit = spawnSync('sh', ['-c', 'command -v git'], {
	encoding: 'utf-8',
}).stdout.trim();
const realNpm = spawnSync('sh', ['-c', 'command -v npm'], {
	encoding: 'utf-8',
}).stdout.trim();

const dirs: string[] = [];
after(() => {
	for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const CHANGELOG = `# Changelog

About.

## [Unreleased]

### Added

- First.
- Second.

## [0.1.0] - 2026-01-01

### Added

- Start.
`;

interface Options {
	npm?: string;
	github?: boolean;
	repo?: string;
	/** Command that runs between the checks and the first change. */
	preflight?: string;
}

class Project {
	readonly dir = mkdtempSync(path.join(tmpdir(), 'release-kit-e2e-'));
	readonly remote = path.join(this.dir, 'remote.git');
	readonly mine = path.join(this.dir, 'mine');
	readonly colleague = path.join(this.dir, 'colleague');
	readonly bin = path.join(this.dir, 'bin');
	readonly env: NodeJS.ProcessEnv;
	/** The version that `release()` releases. */
	version = '0.1.1';

	constructor(options: Options = {}) {
		dirs.push(this.dir);
		mkdirSync(this.bin);
		writeFileSync(
			path.join(this.dir, 'gitconfig'),
			'[user]\n\tname = test\n\temail = test@example.invalid\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n'
		);
		this.env = {
			...process.env,
			PATH: `${this.bin}:${process.env.PATH}`,
			GIT_CONFIG_GLOBAL: path.join(this.dir, 'gitconfig'),
			GIT_CONFIG_NOSYSTEM: '1',
			GITHUB_TOKEN: 'none',
			NO_COLOR: '1',
			LC_ALL: 'C',
		};
		this.git(this.dir, 'init', '-q', '--bare', this.remote);
		this.git(this.dir, 'clone', '-q', this.remote, this.mine);
		this.write(
			'package.json',
			'{\n\t"name": "consumer",\n\t"type": "module",\n\t"version": "0.1.0"\n}\n'
		);
		this.write(
			'.gitignore',
			'node_modules\n.release-kit-state.json\nlib\n'
		);
		// Instead of .gitignore, so that lib is packed.
		this.write('.npmignore', 'release.config.ts\n');
		this.write('CHANGELOG.md', CHANGELOG);
		this.write('code.txt', 'one\n');
		this.write(
			'release.config.ts',
			`export default {
	repo: '${options.repo ?? 'https://github.com/owner/repo'}',
	publish: { github: ${options.github ?? false}, npm: ${options.npm ? `{ buildCommand: ${JSON.stringify(options.npm)} }` : false} },
	preflight: { typecheck: ${options.preflight ? JSON.stringify(options.preflight) : false}, lint: false, test: false },
};
`
		);
		this.commit(this.mine, 'init');
		this.git(this.mine, 'tag', 'v0.1.0');
		this.git(this.mine, 'push', '-q', '-u', 'origin', 'main', 'v0.1.0');
		this.git(this.mine, 'checkout', '-q', '-b', 'development');
		this.git(this.mine, 'push', '-q', '-u', 'origin', 'development');
		this.git(this.dir, 'clone', '-q', this.remote, this.colleague);
		this.git(this.colleague, 'checkout', '-q', 'development');
		mkdirSync(path.join(this.mine, 'node_modules/@jhotadhari'), {
			recursive: true,
		});
		symlinkSync(
			repoRoot,
			path.join(this.mine, 'node_modules/@jhotadhari/release-kit'),
			'dir'
		);
		this.git(this.mine, 'checkout', '-q', '-b', 'release/0.1.1');
	}

	git(cwd: string, ...args: string[]): string {
		const result = spawnSync(realGit, args, {
			cwd,
			env: this.env,
			encoding: 'utf-8',
		});
		assert.equal(result.status, 0, `git ${args.join(' ')}\n${result.stderr}`);
		return result.stdout.trim();
	}

	write(file: string, content: string, dir = this.mine): void {
		writeFileSync(path.join(dir, file), content);
	}

	read(file: string): string {
		return readFileSync(path.join(this.mine, file), 'utf-8');
	}

	commit(cwd: string, message: string): void {
		this.git(cwd, 'add', '.');
		this.git(cwd, 'commit', '-q', '-m', message);
	}

	/** Shell lines with which the colleague pushes a commit to a branch. */
	colleaguePushes(branch: string, change: string): string {
		return [
			`cd '${this.colleague}'`,
			'unset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE GIT_PREFIX',
			`'${realGit}' checkout -q ${branch}`,
			`'${realGit}' pull -q`,
			change,
			`'${realGit}' add .`,
			`'${realGit}' commit -q --allow-empty -m "colleague on ${branch}"`,
			`'${realGit}' push -q`,
		].join(' && ');
	}

	sh(script: string): void {
		const result = spawnSync('sh', ['-c', script], {
			env: this.env,
			encoding: 'utf-8',
		});
		assert.equal(result.status, 0, result.stderr);
	}

	executable(file: string, script: string): void {
		writeFileSync(file, `#!/bin/sh\n${script}\n`);
		chmodSync(file, 0o755);
	}

	/** Runs before every push, after git has asked the remote for its branches. */
	prePush(script: string): void {
		this.executable(path.join(this.mine, '.git/hooks/pre-push'), script);
	}

	/** Replaces git for release-kit: `$1` is the subcommand. */
	stubGit(script: string): void {
		this.executable(
			path.join(this.bin, 'git'),
			`git='${realGit}'\n${script}\nexec "$git" "$@"`
		);
	}

	unstubGit(): void {
		rmSync(path.join(this.bin, 'git'));
	}

	/** Replaces npm: `publish` packs into published/, unless a file npm-down exists. */
	stubNpm(): void {
		mkdirSync(path.join(this.dir, 'published'), { recursive: true });
		this.executable(
			path.join(this.bin, 'npm'),
			`case "$1" in
	whoami) echo test ;;
	view) echo "$*" >> '${this.dir}/published/asked'; cat '${this.dir}/published/view' 2>/dev/null || exit 1 ;;
	publish)
		[ -e '${this.dir}/npm-down' ] && exit 1
		'${realGit}' rev-parse HEAD > '${this.dir}/published/commit'
		'${realNpm}' pack --silent --pack-destination '${this.dir}/published'
		echo "{\\"version\\":\\"0.1.1\\",\\"gitHead\\":\\"$('${realGit}' rev-parse HEAD)\\"}" > '${this.dir}/published/view'
		[ -e '${this.dir}/npm-answer-lost' ] && exit 1
		exit 0 ;;
esac`
		);
	}

	published(file: string): string | null {
		const result = spawnSync(
			'tar',
			[
				'-xOf',
				path.join(this.dir, 'published/consumer-0.1.1.tgz'),
				`package/${file}`,
			],
			{ encoding: 'utf-8' }
		);
		return result.status === 0 ? result.stdout : null;
	}

	release(...args: string[]): { status: number | null; output: string } {
		const result = spawnSync(
			process.execPath,
			[path.join(repoRoot, 'bin/release-kit.js'), this.version, ...args],
			{ cwd: this.mine, env: this.env, encoding: 'utf-8' }
		);
		return {
			status: result.status,
			output: `${result.stdout}\n${result.stderr}`,
		};
	}

	onRemote(ref: string): string | null {
		const result = spawnSync(realGit, ['rev-parse', '-q', '--verify', ref], {
			cwd: this.remote,
			encoding: 'utf-8',
		});
		return result.status === 0 ? result.stdout.trim() : null;
	}

	remoteRefs(): string {
		return this.git(this.remote, 'for-each-ref');
	}

	localRefs(): string {
		return this.git(
			this.mine,
			'for-each-ref',
			'refs/heads/main',
			'refs/heads/development',
			'refs/tags'
		);
	}

	branch(): string {
		return this.git(this.mine, 'branch', '--show-current');
	}

	changelogOn(ref: string): string {
		return this.git(this.remote, 'show', `${ref}:CHANGELOG.md`);
	}

	section(ref: string, heading: string): string {
		const text = this.changelogOn(ref);
		const start = text.indexOf(`## [${heading}]`);
		assert.notEqual(start, -1, `no [${heading}] in\n${text}`);
		const end = text.indexOf('\n## [', start);
		return text.slice(start, end === -1 ? undefined : end).trim();
	}

	get hasState(): boolean {
		return existsSync(path.join(this.mine, '.release-kit-state.json'));
	}

	assertReleased(): void {
		assert.equal(this.onRemote('main'), this.onRemote('v0.1.1'));
		this.git(
			this.remote,
			'merge-base',
			'--is-ancestor',
			'main^2',
			'development'
		);
		assert.match(this.section('v0.1.1', '0.1.1'), /- First\.\n- Second\.$/);
		assert.match(
			this.section('development', '0.1.1'),
			/- First\.\n- Second\.$/
		);
		assert.equal(
			this.changelogOn('development').match(/\[Unreleased\]$/gm)?.length,
			1
		);
		for (const branch of ['main', 'development']) {
			assert.equal(
				this.git(this.mine, 'rev-parse', branch),
				this.onRemote(branch)
			);
		}
		assert.equal(
			this.git(this.mine, 'rev-parse', 'v0.1.1'),
			this.onRemote('v0.1.1')
		);
		assert.equal(this.branch(), 'development');
		assert.equal(this.git(this.mine, 'status', '--porcelain'), '');
		assert.equal(this.hasState, false);
	}

	/** Runs a release that has to stop without a trace on GitHub or in the local branches. */
	assertStops(message: RegExp, ...args: string[]): string {
		const remote = this.remoteRefs();
		const local = this.localRefs();
		const result = this.release(...args);
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, message);
		assert.equal(this.onRemote(`v${this.version}`), null);
		assert.equal(this.localRefs(), local);
		assert.equal(this.branch(), `release/${this.version}`);
		assert.equal(this.git(this.mine, 'status', '--porcelain'), '');
		return remote;
	}

	assertSucceeds(...args: string[]): string {
		const result = this.release(...args);
		assert.equal(result.status, 0, result.output);
		return result.output;
	}
}

const LATE =
	"sed -i.bak 's/^- Second\\.$/- Second.\\n- Late./' CHANGELOG.md && rm CHANGELOG.md.bak && echo late > late.txt";

describe('a release', () => {
	it('gets main, development and the tag to GitHub', () => {
		const project = new Project();
		project.assertSucceeds();
		project.assertReleased();
		assert.match(project.read('package.json'), /"version": "0\.1\.1"/);
	});

	it('changes nothing in a dry run', () => {
		const project = new Project();
		const before = project.remoteRefs() + project.localRefs();
		project.assertSucceeds('--dry-run');
		assert.equal(project.remoteRefs() + project.localRefs(), before);
		assert.equal(project.hasState, false);
	});

	it('updates local branches that are only behind', () => {
		const project = new Project();
		project.sh(project.colleaguePushes('main', 'echo x > hotfix.txt'));
		project.assertSucceeds();
		project.assertReleased();
	});

	for (const branch of ['main', 'development']) {
		it(`stops when local ${branch} has unpushed commits`, () => {
			const project = new Project();
			project.git(project.mine, 'checkout', '-q', branch);
			project.git(
				project.mine,
				'commit',
				'-q',
				'--allow-empty',
				'-m',
				'forgotten'
			);
			project.git(project.mine, 'checkout', '-q', 'release/0.1.1');
			project.assertStops(/not on origin[^]*forgotten/, '--dry-run');
			project.assertStops(/not on origin[^]*forgotten/);
			assert.equal(project.hasState, false);
		});
	}

	it('stops at a local tag that is not on GitHub', () => {
		const project = new Project();
		project.git(project.mine, 'tag', 'v0.1.1', 'v0.1.0');
		project.assertStops(/git tag -d v0\.1\.1/, '--dry-run');
		project.assertStops(/git tag -d v0\.1\.1/);
		project.git(project.mine, 'tag', '-d', 'v0.1.1');
		project.assertSucceeds();
		project.assertReleased();
	});

	it('works with signed tags, annotated local tags and other Git settings', () => {
		const project = new Project();
		project.git(project.mine, 'tag', '-a', '-m', 'private', 'private');
		for (const [key, value] of [
			['tag.gpgsign', 'true'],
			['push.followTags', 'true'],
			['merge.ff', 'only'],
			['fetch.prune', 'true'],
		] as const) {
			project.git(project.mine, 'config', key, value);
		}
		project.assertSucceeds();
		project.assertReleased();
		assert.equal(project.onRemote('refs/tags/private'), null);
	});

	it('notices commits made on development after the checks', () => {
		const project = new Project({
			preflight:
				'git update-ref refs/heads/development $(git commit-tree -p development -m quick development^{tree})',
		});
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /not on origin[^]*quick/);
		assert.equal(project.onRemote('v0.1.1'), null);
	});

	it('notices a local tag made after the checks', () => {
		const project = new Project({ preflight: 'git tag v0.1.1 v0.1.0' });
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /git tag -d v0\.1\.1/);
		assert.equal(project.onRemote('v0.1.1'), null);
	});

	for (const change of ['echo x > coverage.txt', 'echo x >> code.txt']) {
		it(`stops when the checks leave files behind (${change})`, () => {
			const project = new Project({ preflight: change });
			const result = project.release();
			assert.equal(result.status, 1);
			assert.match(result.output, /The checks[^]*left changes[^]*(coverage|code)\.txt/);
			assert.equal(project.onRemote('v0.1.1'), null);
			assert.match(project.read('package.json'), /0\.1\.0/);
		});
	}

	it('stops before the first change when it conflicts with main', () => {
		const project = new Project();
		project.write('code.txt', 'mine\n');
		project.commit(project.mine, 'mine');
		project.sh(project.colleaguePushes('main', 'echo theirs > code.txt'));
		project.assertStops(/conflicts with main in:\n {2}code\.txt/, '--dry-run');
	});

	it('stops at a changelog with a version twice', () => {
		const project = new Project();
		project.write('CHANGELOG.md', `${CHANGELOG}\n## [0.1.0] - 2026-01-01\n`);
		project.commit(project.mine, 'twice');
		project.assertStops(/more than one section \[0\.1\.0\]/, '--dry-run');
	});

	it('lists commits that are only on main', () => {
		const project = new Project();
		project.sh(project.colleaguePushes('main', 'echo x > hotfix.txt'));
		assert.match(
			project.assertSucceeds('--dry-run'),
			/Also in this release: 1 commit[^]*colleague on main/
		);
	});

	it('does not overwrite an ignored file that main still tracks', () => {
		const project = new Project();
		project.sh(project.colleaguePushes('main', 'echo theirs > local.cfg'));
		project.write('.gitignore', `${project.read('.gitignore')}local.cfg\n`);
		project.commit(project.mine, 'ignore local.cfg');
		project.write('local.cfg', 'private\n');
		const result = project.release();
		assert.equal(result.status, 1);
		assert.equal(project.read('local.cfg'), 'private\n');
		assert.equal(project.onRemote('v0.1.1'), null);
	});

	it('works in a subfolder, with the changelog above it', () => {
		const project = new Project();
		const app = path.join(project.mine, 'app');
		mkdirSync(app);
		for (const file of ['package.json', 'release.config.ts'])
			project.git(project.mine, 'mv', file, `app/${file}`);
		project.write(
			'app/release.config.ts',
			project
				.read('app/release.config.ts')
				.replace('publish:', "changelog: { path: '../CHANGELOG.md' },\n\tpublish:")
		);
		project.commit(project.mine, 'subfolder');
		project.git(project.mine, 'push', '-q', 'origin', 'HEAD:development');
		project.sh(project.colleaguePushes('development', LATE));
		const result = spawnSync(
			process.execPath,
			[path.join(repoRoot, 'bin/release-kit.js'), '0.1.1'],
			{ cwd: app, env: project.env, encoding: 'utf-8' }
		);
		assert.equal(result.status, 0, result.stdout + result.stderr);
		project.assertReleased();
		assert.match(project.section('development', 'Unreleased'), /- Late\.$/);
	});

	it('needs the state file to be ignored', () => {
		const project = new Project();
		project.write('.gitignore', 'node_modules\n');
		project.commit(project.mine, 'gitignore');
		project.assertStops(/Add \.release-kit-state\.json to \.gitignore/, '--dry-run');
	});

	for (const repo of [
		'nonsense',
		'git@github.com:owner/repo.git',
		'https://gitlab.com/owner/repo',
		'http://',
	]) {
		it(`does not accept ${repo} as the address of the repository`, () => {
			const project = new Project({ github: true, repo });
			project.assertStops(
				/Could not parse GitHub owner\/repo/,
				'--dry-run'
			);
		});
	}

	it('stops when the tag exists already', () => {
		const project = new Project();
		project.git(project.colleague, 'push', '-q', 'origin', 'HEAD:refs/tags/v0.1.1');
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /v0\.1\.1 already exists/);
	});

	it('refuses to continue on another branch, and keeps the progress', () => {
		const project = new Project();
		project.executable(
			path.join(project.remote, 'hooks/pre-receive'),
			'exit 1'
		);
		project.assertStops(/Nothing was pushed/);
		project.git(project.mine, 'checkout', '-q', 'development');
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /started on release\/0\.1\.1/);
		assert.equal(project.hasState, true);
	});
});

describe('a run that did not finish', () => {
	it('starts from the beginning after an error before the commit', () => {
		const project = new Project();
		const hook = path.join(project.mine, '.git/hooks/pre-commit');
		project.executable(hook, "echo 'lint failed' >&2; exit 1");
		project.assertStops(/lint failed/);
		assert.equal(project.hasState, false);
		assert.match(project.read('package.json'), /0\.1\.0/);
		rmSync(hook);
		project.assertSucceeds();
		project.assertReleased();
	});

	it('never tags a commit with another version', () => {
		const project = new Project();
		project.executable(
			path.join(project.remote, 'hooks/pre-receive'),
			'exit 1'
		);
		project.assertStops(/Nothing was pushed/);
		rmSync(path.join(project.remote, 'hooks/pre-receive'));
		project.write(
			'package.json',
			project.read('package.json').replace('0.1.1', '0.1.0')
		);
		project.commit(project.mine, 'broken');
		project.assertStops(/package\.json has version 0\.1\.0 in the release commit/);
	});

	it('is not forgotten when another version is released', () => {
		const project = new Project();
		project.write(
			'.release-kit-state.json',
			'{ "format": 2, "version": "0.2.0", "completedStep": "commit", "releaseBranch": "release/0.2.0" }'
		);
		project.assertStops(/release of 0\.2\.0 is not finished/, '--dry-run');
		assert.equal(project.hasState, true);
	});

	it('says how to get rid of the changes of a run killed before the commit', () => {
		const project = new Project();
		project.stubGit(
			'case " $* " in *" commit "*) kill -9 $PPID; exit 1 ;; esac'
		);
		assert.notEqual(project.release().status, 0);
		project.unstubGit();
		assert.match(
			project.release().output,
			/Uncommitted changes\.[^]*git reset --hard/
		);
		project.git(project.mine, 'reset', '-q', '--hard');
		project.assertSucceeds();
		project.assertReleased();
	});

	it('restores the files when a hook refuses the commit without a word', () => {
		const project = new Project();
		const hook = path.join(project.mine, '.git/hooks/pre-commit');
		project.executable(hook, 'exit 1');
		project.assertStops(/Could not commit "chore: release v0\.1\.1"/);
		assert.equal(project.hasState, false);
		rmSync(hook);
		project.assertSucceeds();
		project.assertReleased();
	});

	it('restores a bump file that Git ignores, too', () => {
		const project = new Project();
		project.write('ignored.json', '{\n  "version": "0.1.0"\n}\n');
		project.write(
			'.gitignore',
			`${project.read('.gitignore')}ignored.json\n`
		);
		project.write(
			'release.config.ts',
			project
				.read('release.config.ts')
				.replace(
					'publish:',
					"bumpFiles: [{ path: 'package.json', type: 'json' }, { path: 'ignored.json', type: 'json' }],\n\tpublish:"
				)
		);
		project.commit(project.mine, 'ignored bump file');
		const hook = path.join(project.mine, '.git/hooks/pre-commit');
		project.executable(hook, "echo 'lint failed' >&2; exit 1");
		project.assertStops(/lint failed/);
		assert.match(project.read('ignored.json'), /0\.1\.0/);
	});

	it('recognises its commit when a hook changed the message', () => {
		const project = new Project();
		project.executable(
			path.join(project.mine, '.git/hooks/commit-msg'),
			'printf "ABC-1 %s\\n" "$(cat "$1")" > "$1"'
		);
		project.stubGit(
			'case " $* " in *" commit "*) "$git" "$@"; kill -9 $PPID; exit 1 ;; esac'
		);
		assert.notEqual(project.release().status, 0);
		project.unstubGit();
		project.assertSucceeds();
		project.assertReleased();
	});

	it('is not guessed when the tag is public and the progress is gone', () => {
		const project = new Project();
		project.assertSucceeds();
		project.git(project.mine, 'checkout', '-q', 'release/0.1.1');
		const remote = project.remoteRefs();
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /already exists on origin\. There is no .*finish it by hand/);
		assert.equal(project.remoteRefs(), remote);
	});

	it('never tags a commit without the section in the changelog', () => {
		const project = new Project();
		const hook = path.join(project.remote, 'hooks/pre-receive');
		project.executable(hook, 'exit 1');
		project.assertStops(/Nothing was pushed/);
		rmSync(hook);
		project.write(
			'CHANGELOG.md',
			project.read('CHANGELOG.md').replace('## [0.1.1]', '## [0.1.2]')
		);
		project.commit(project.mine, 'broken');
		project.assertStops(/Cannot find release 0\.1\.1/);
	});

	it('does not take the tag of someone else for its own', () => {
		const project = new Project();
		const hook = path.join(project.remote, 'hooks/pre-receive');
		project.executable(hook, 'exit 1');
		project.assertStops(/Nothing was pushed/);
		rmSync(hook);
		project.git(project.colleague, 'push', '-q', 'origin', 'HEAD:refs/tags/v0.1.1');
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /exists on origin, but not from release\/0\.1\.1/);
	});

	it('does not go on with uncommitted changes', () => {
		const project = new Project({ npm: 'true' });
		project.stubNpm();
		const hook = path.join(project.remote, 'hooks/pre-receive');
		project.executable(hook, 'exit 1');
		project.assertStops(/Nothing was pushed/);
		rmSync(hook);
		project.write('code.txt', 'unfinished\n');
		assert.match(project.release().output, /ERROR Unable to publish\. Uncommitted changes/);
		assert.equal(project.read('code.txt'), 'unfinished\n');
		project.git(project.mine, 'checkout', 'code.txt');

		writeFileSync(path.join(project.dir, 'npm-down'), '');
		assert.match(project.release().output, /npm publish failed/);
		rmSync(path.join(project.dir, 'npm-down'));
		project.write('code.txt', 'unfinished\n');
		assert.match(project.release().output, /ERROR Unable to publish\. Uncommitted changes/);
		assert.equal(existsSync(path.join(project.dir, 'published/commit')), false);
	});

	for (const [when, command] of [
		['after', 'commit'],
		['before', 'push'],
		['after', 'push'],
	] as const) {
		it(`continues when it was killed right ${when} git ${command}`, () => {
			const project = new Project();
			project.stubGit(
				`case " $* " in *" ${command} "*) true ;; *) false ;; esac && { ${when === 'after' ? '"$git" "$@";' : ''} kill -9 $PPID; exit 1; }`
			);
			assert.notEqual(project.release().status, 0);
			project.unstubGit();
			if (project.branch() === '')
				project.git(project.mine, 'checkout', '-q', 'release/0.1.1');
			project.assertSucceeds();
			project.assertReleased();
		});
	}
});

describe('work merged into development in the meantime', () => {
	const assertLateIsNext = (project: Project) => {
		project.assertReleased();
		assert.match(
			project.section('development', 'Unreleased'),
			/### Added\n\n- Late\.$/
		);
		assert.ok(project.onRemote('development:late.txt'));
		assert.equal(project.onRemote('v0.1.1:late.txt'), null);
		assert.doesNotMatch(project.changelogOn('v0.1.1'), /Late/);
	};

	it('is listed, and its changelog entry goes to the next version', () => {
		const project = new Project();
		project.sh(project.colleaguePushes('development', LATE));
		const listed = /Not in this release: 1 commit[^]*colleague on development/;
		assert.match(project.assertSucceeds('--dry-run'), listed);
		assert.match(project.assertSucceeds(), listed);
		assertLateIsNext(project);
	});

	it('does not conflict in the changelog, where both sides add entries', () => {
		const project = new Project();
		project.write(
			'CHANGELOG.md',
			CHANGELOG.replace('- Second.\n', '- Second.\n- Mine.\n')
		);
		project.commit(project.mine, 'mine');
		project.sh(project.colleaguePushes('development', LATE));
		project.assertSucceeds();
		assert.match(project.section('development', 'Unreleased'), /\n\n- Late\.$/);
		assert.match(
			project.section('development', '0.1.1'),
			/- First\.\n- Second\.\n- Mine\.$/
		);
	});

	it('is taken in with another attempt when it comes during the push', () => {
		const project = new Project();
		project.prePush(
			`[ -e '${project.dir}/done' ] && exit 0; touch '${project.dir}/done'; ${project.colleaguePushes('development', LATE)}`
		);
		assert.match(project.assertSucceeds(), /moved on GitHub, merging again/);
		assertLateIsNext(project);
	});

	it('stops after three attempts, and the next run gets through', () => {
		const project = new Project();
		project.prePush(
			`echo x >> '${project.dir}/pushes'; ${project.colleaguePushes('development', 'true')}`
		);
		project.assertStops(/moved on GitHub during each of 3 attempts/);
		assert.equal(
			readFileSync(path.join(project.dir, 'pushes'), 'utf-8'),
			'x\nx\nx\n'
		);
		rmSync(path.join(project.mine, '.git/hooks/pre-push'));
		project.assertSucceeds();
		project.assertReleased();
	});

	it('stops when it conflicts with the release only during the push', () => {
		const project = new Project();
		project.write('code.txt', 'mine\n');
		project.commit(project.mine, 'mine');
		project.prePush(
			project.colleaguePushes('development', 'echo theirs > code.txt')
		);
		project.assertStops(
			/conflicts with development in:\n {2}code\.txt\nFirst, on release[^]*git reset --hard HEAD~1[^]*\nIf this is a hotfix[^]*\nOtherwise, to include origin\/development/
		);
	});

	it('stops when it conflicts with the release', () => {
		const project = new Project();
		project.write('code.txt', 'mine\n');
		project.commit(project.mine, 'mine');
		project.sh(
			project.colleaguePushes('development', 'echo theirs > code.txt')
		);
		project.assertStops(
			/conflicts with development in:\n {2}code\.txt/,
			'--dry-run'
		);
	});

	it('stops before the first change when it rewords an entry of the release', () => {
		const project = new Project();
		project.sh(
			project.colleaguePushes(
				'development',
				"sed -i.bak 's/^- First\\.$/- The first./' CHANGELOG.md && rm CHANGELOG.md.bak"
			)
		);
		project.assertStops(
			/- First\.\nIf this is a hotfix, merge release\/0\.1\.1 into development[^]*\nOtherwise merge origin\/development into release\/0\.1\.1/
		);
		assert.equal(project.hasState, false);
	});
});

describe('a hotfix', () => {
	/**
	 * 0.1.1 is released, development has unfinished work in the same file as the
	 * fix. Leaves `release/0.1.2` checked out, cut from a hotfix branch from main.
	 */
	const projectWithHotfix = () => {
		const project = new Project();
		project.assertSucceeds();
		project.write('code.txt', 'unfinished\n');
		project.write(
			'CHANGELOG.md',
			project
				.read('CHANGELOG.md')
				.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Added\n\n- Unfinished.\n')
		);
		project.commit(project.mine, 'unfinished');
		project.git(project.mine, 'push', '-q', 'origin', 'development');
		project.git(project.mine, 'checkout', '-q', '-b', 'hotfix/bug', 'main');
		project.write('code.txt', 'fixed\n');
		project.write(
			'CHANGELOG.md',
			project
				.read('CHANGELOG.md')
				.replace('## [0.1.1]', '## [Unreleased]\n\n### Fixed\n\n- Bug.\n\n## [0.1.1]')
		);
		project.commit(project.mine, 'fix');
		project.git(project.mine, 'checkout', '-q', '-b', 'release/0.1.2');
		project.version = '0.1.2';
		return project;
	};

	/** The fix goes into development first, the conflicts are solved there. */
	const mergeIntoDevelopment = (project: Project) => {
		project.git(project.mine, 'checkout', '-q', 'development');
		spawnSync(realGit, ['merge', '--no-ff', 'release/0.1.2'], {
			cwd: project.mine,
			env: project.env,
		});
		project.write('code.txt', 'unfinished and fixed\n');
		project.write(
			'CHANGELOG.md',
			`${project.git(project.mine, 'show', 'HEAD:CHANGELOG.md')}\n`
		);
		project.write(
			'CHANGELOG.md',
			project
				.read('CHANGELOG.md')
				.replace('- Unfinished.\n', '- Unfinished.\n\n### Fixed\n\n- Bug.\n')
		);
		project.commit(project.mine, 'merge the fix');
		project.git(project.mine, 'push', '-q', 'origin', 'development');
		project.git(project.mine, 'checkout', '-q', 'release/0.1.2');
	};

	const ADVICE =
		/This is a hotfix, cut from main: don't merge development into release\/0\.1\.2[^]*Instead, merge release\/0\.1\.2 into development/;

	it('that conflicts is to be merged into development first, and then works', () => {
		const project = projectWithHotfix();
		project.assertStops(/conflicts with development in:\n {2}code\.txt/, '--dry-run');
		project.assertStops(ADVICE);
		assert.doesNotMatch(
			project.release().output,
			/Merge origin\/development into/
		);
		mergeIntoDevelopment(project);
		assert.match(
			project.assertSucceeds(),
			/Not in this release: 1 commit[^]*unfinished/
		);
		assert.equal(project.git(project.remote, 'show', 'main:code.txt'), 'fixed');
		assert.equal(
			project.git(project.remote, 'show', 'development:code.txt'),
			'unfinished and fixed'
		);
		assert.match(project.section('v0.1.2', '0.1.2'), /### Fixed\n\n- Bug\.$/);
		assert.doesNotMatch(project.changelogOn('main'), /Unfinished/);
		assert.match(
			project.section('development', 'Unreleased'),
			/### Added\n\n- Unfinished\.$/
		);
	});

	it('gets the same advice when development rewords its entry', () => {
		const project = projectWithHotfix();
		mergeIntoDevelopment(project);
		project.sh(
			project.colleaguePushes(
				'development',
				"sed -i.bak 's/^- Bug\\.$/- The bug./' CHANGELOG.md && rm CHANGELOG.md.bak"
			)
		);
		project.assertStops(/- Bug\.\nThis is a hotfix/);
	});

	it('gets the same advice when a conflict comes during the push', () => {
		const project = projectWithHotfix();
		mergeIntoDevelopment(project);
		project.prePush(
			project.colleaguePushes(
				'development',
				`sed -i.bak 's/"0\\.1\\.1"/"0.1.9"/' package.json && rm package.json.bak`
			)
		);
		project.assertStops(
			/conflicts with development in:\n {2}package\.json\nFirst[^]*git reset --hard HEAD~1[^]*This is a hotfix/
		);
		assert.doesNotMatch(
			project.release().output,
			/git merge origin\/development/
		);
	});

	it('is not possible while a newer pre-release is on main', () => {
		const project = new Project();
		project.version = '0.2.0-beta.1';
		project.git(project.mine, 'branch', '-m', 'release/0.2.0-beta.1');
		project.assertSucceeds();
		project.git(project.mine, 'checkout', '-q', '-b', 'release/0.1.1', 'main');
		project.version = '0.1.1';
		project.assertStops(
			/New version \(0\.1\.1\) must be higher than current version \(0\.2\.0-beta\.1\)/,
			'--dry-run'
		);
	});
});

describe('a conflict where Git can or cannot tell a hotfix', () => {
	const EITHER =
		/If this is a hotfix, merge (release\/\S+) into development[^]*\nOtherwise merge origin\/development into \1 /;

	const conflict = (project: Project) => {
		project.write('code.txt', 'fixed\n');
		project.commit(project.mine, 'fix');
		project.sh(
			project.colleaguePushes('development', 'echo unfinished > code.txt')
		);
	};

	it('gives both ways while main is still part of development', () => {
		const project = new Project();
		conflict(project);
		project.assertStops(EITHER, '--dry-run');
		assert.doesNotMatch(project.release().output, /This is a hotfix,/);
	});

	it('gives both ways for a branch cut from an earlier release branch', () => {
		const project = new Project();
		project.assertSucceeds();
		project.git(project.colleague, 'pull', '-q');
		project.git(project.mine, 'checkout', '-q', '-b', 'release/0.1.2', 'release/0.1.1');
		project.version = '0.1.2';
		project.write(
			'CHANGELOG.md',
			project
				.read('CHANGELOG.md')
				.replace('## [0.1.1]', '## [Unreleased]\n\n### Fixed\n\n- Bug.\n\n## [0.1.1]')
		);
		conflict(project);
		project.assertStops(EITHER, '--dry-run');
	});

	it('still gives both ways after the branch was merged into development', () => {
		const project = new Project();
		project.write('code.txt', 'fixed\n');
		project.commit(project.mine, 'fix');
		const branch = project.git(project.mine, 'branch', '--show-current');
		project.git(project.mine, 'checkout', '-q', 'development');
		project.git(project.mine, 'merge', '-q', '--no-ff', '-m', 'merge the fix', branch);
		project.git(project.mine, 'push', '-q', 'origin', 'development');
		project.git(project.mine, 'checkout', '-q', branch);
		project.sh(
			project.colleaguePushes('development', 'echo unfinished > code.txt')
		);
		project.prePush(
			project.colleaguePushes(
				'development',
				`sed -i.bak 's/"0\\.1\\.0"/"0.1.9"/' package.json && rm package.json.bak`
			)
		);
		project.assertStops(/conflicts with development in:[^]*If this is a hotfix[^]*Otherwise/);
	});

	it('advises a normal release to merge development only', () => {
		const project = new Project();
		project.write('earlier.txt', 'x\n');
		project.commit(project.mine, 'earlier work');
		project.git(project.mine, 'push', '-q', 'origin', 'HEAD:development');
		project.git(project.colleague, 'pull', '-q');
		conflict(project);
		project.assertStops(
			/code\.txt\nMerge origin\/development into release\/0\.1\.1/,
			'--dry-run'
		);
		assert.doesNotMatch(project.release().output, /hotfix/);
	});
});

describe('a failed push', () => {
	it('stops when main moved: someone else made a release', () => {
		const project = new Project();
		project.prePush(project.colleaguePushes('main', 'true'));
		project.assertStops(/main or tag v0\.1\.1 changed on GitHub/);
	});

	it('is not repeated for any other reason, and shows it', () => {
		const project = new Project();
		const hook = path.join(project.remote, 'hooks/pre-receive');
		project.executable(
			hook,
			`echo x >> '${project.dir}/pushes'; echo 'protected branch' >&2; exit 1`
		);
		const before = project.assertStops(
			/Nothing was pushed\.[^]*protected branch/
		);
		assert.equal(project.remoteRefs(), before);
		assert.equal(
			readFileSync(path.join(project.dir, 'pushes'), 'utf-8'),
			'x\n'
		);
		rmSync(hook);
		project.assertSucceeds();
		project.assertReleased();
	});

	it('that did arrive counts as pushed', () => {
		const project = new Project();
		project.stubGit(
			`[ "$1" = push ] && { "$git" "$@"; echo 'connection lost' >&2; exit 1; }`
		);
		project.assertSucceeds();
		project.assertReleased();
	});

	for (const arrived of [true, false]) {
		it(`undoes nothing while GitHub can't be reached (${arrived ? 'arrived' : 'not arrived'})`, () => {
			const project = new Project();
			const offline = path.join(project.dir, 'offline');
			project.stubGit(
				`if [ "$1" = push ]; then ${arrived ? '"$git" "$@";' : ''} touch '${offline}'; echo 'connection lost' >&2; exit 1; fi
[ -e '${offline}' ] && case "$1" in fetch|ls-remote) echo 'could not resolve host' >&2; exit 1;; esac`
			);
			const local = project.localRefs();
			const result = project.release();
			assert.equal(result.status, 1);
			assert.match(
				result.output,
				/GitHub can't be reached[^]*Nothing was undone and the progress is kept/
			);
			assert.equal(project.hasState, true);
			assert.equal(project.localRefs(), local);

			const pushed = project.onRemote('v0.1.1');
			assert.equal(pushed !== null, arrived);
			project.unstubGit();
			const output = project.assertSucceeds();
			project.assertReleased();
			if (arrived) {
				assert.match(output, /already on GitHub/);
				assert.equal(project.onRemote('v0.1.1'), pushed);
			}
		});
	}
});

describe('the changelog of released versions', () => {
	it('must not have entries the version was released without', () => {
		const project = new Project();
		project.write(
			'CHANGELOG.md',
			CHANGELOG.replace('- Start.\n', '- Start.\n- Too late.\n')
		);
		project.commit(project.mine, 'misfiled');
		project.assertStops(/\[0\.1\.0\][^]*- Too late\./, '--dry-run');
		project.assertSucceeds('--no-changelog-check');
	});
});

describe('the npm package', () => {
	const BUILD =
		'mkdir -p lib && cat code.txt > lib/code.txt && ls > lib/files.txt';

	const assertPackage = (project: Project) => {
		assert.equal(
			readFileSync(
				path.join(project.dir, 'published/commit'),
				'utf-8'
			).trim(),
			project.onRemote('v0.1.1')
		);
		assert.match(project.published('package.json')!, /"0\.1\.1"/);
		assert.equal(project.published('code.txt'), 'one\n');
		assert.equal(project.published('late.txt'), null);
		assert.equal(project.published('lib/code.txt'), 'one\n');
		assert.doesNotMatch(project.published('lib/files.txt')!, /late/);
	};
	const projectWithNewerWork = (npm: string) => {
		const project = new Project({ npm });
		project.stubNpm();
		project.sh(
			project.colleaguePushes(
				'development',
				`${LATE} && echo two > code.txt`
			)
		);
		return project;
	};

	it('has exactly the released commit, not newer work from development', () => {
		const project = projectWithNewerWork(BUILD);
		project.assertSucceeds();
		project.assertReleased();
		assert.equal(
			project.git(project.remote, 'show', 'development:code.txt'),
			'two'
		);
		assertPackage(project);
	});

	it('is not changed by a Git hook that builds during the push', () => {
		const project = projectWithNewerWork(BUILD);
		project.prePush(`cd '${project.mine}' && ${BUILD}`);
		project.assertSucceeds();
		assertPackage(project);
	});

	for (const [what, command] of [
		['files', 'echo x >> code.txt'],
		['commit', 'git commit -q --allow-empty -m build'],
	] as const) {
		it(`is not published when the last build changes the ${what}`, () => {
			const project = new Project({
				npm: `if [ -e ../built ]; then ${command}; fi; touch ../built`,
			});
			project.stubNpm();
			const result = project.release();
			assert.equal(result.status, 1);
			assert.match(result.output, /Nothing was published to npm/);
			assert.equal(
				existsSync(path.join(project.dir, 'published/commit')),
				false
			);
		});
	}

	it('from another commit is not taken for this release', () => {
		const project = new Project({ npm: BUILD });
		project.stubNpm();
		writeFileSync(path.join(project.dir, 'npm-down'), '');
		assert.match(project.release().output, /npm publish failed/);
		writeFileSync(
			path.join(project.dir, 'published/view'),
			'{ "version": "0.1.1", "gitHead": "123" }'
		);
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /published from another commit \(123\)/);
	});

	it('is looked up in the registry it is published to', () => {
		const project = new Project({ npm: BUILD });
		project.stubNpm();
		project.write(
			'package.json',
			project
				.read('package.json')
				.replace(
					'"type"',
					'"publishConfig": { "access": "public", "registry": "https://npm.example.invalid/" },\n\t"type"'
				)
		);
		project.commit(project.mine, 'registry');
		project.assertSucceeds('--dry-run');
		assert.match(
			readFileSync(path.join(project.dir, 'published/asked'), 'utf-8'),
			/^view consumer@0\.1\.1 .*--registry=https:\/\/npm\.example\.invalid\/$/m
		);
	});

	it('counts as published when only the answer of npm was lost', () => {
		const project = new Project({ npm: BUILD });
		project.stubNpm();
		writeFileSync(path.join(project.dir, 'npm-answer-lost'), '');
		assert.match(project.release().output, /npm publish failed/);
		writeFileSync(path.join(project.dir, 'npm-down'), '');
		assert.match(project.assertSucceeds(), /already on npm/);
		project.assertReleased();
	});

	it('stops when npm has the version already', () => {
		const project = new Project({ npm: BUILD });
		project.stubNpm();
		writeFileSync(path.join(project.dir, 'published/view'), '"0.1.1"');
		project.assertStops(/0\.1\.1 is already on npm/, '--dry-run');
	});

	it('is skipped on resume when either run said --no-publish npm', () => {
		const project = new Project({ npm: BUILD });
		project.stubNpm();
		writeFileSync(path.join(project.dir, 'npm-down'), '');
		assert.equal(project.release('--no-publish', 'github').status, 1);
		rmSync(path.join(project.dir, 'npm-down'));
		project.assertSucceeds('--no-publish', 'npm');
		assert.equal(existsSync(path.join(project.dir, 'published/commit')), false);
	});

	it('is built before the push: a failed build publishes nothing', () => {
		const project = projectWithNewerWork('exit 1');
		const before = project.assertStops(/Build failed/);
		assert.equal(project.remoteRefs(), before);
		assert.equal(existsSync(path.join(project.dir, 'published/commit')), false);
	});

	it('is not published when the build changes the released files', () => {
		const project = new Project({ npm: 'echo built >> code.txt' });
		project.stubNpm();
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /The build left changes[^]*code\.txt/);
		assert.equal(project.onRemote('v0.1.1'), null);
	});

	it('is built again from the tag when npm failed before', () => {
		const project = projectWithNewerWork(BUILD);
		const down = path.join(project.dir, 'npm-down');
		writeFileSync(down, '');
		const result = project.release();
		assert.equal(result.status, 1);
		assert.match(result.output, /v0\.1\.1 is on GitHub[^]*npm publish failed/);
		assert.equal(project.branch(), 'development');
		const pushed = project.remoteRefs();

		// Work goes on: files built from development lie around.
		project.sh(`cd '${project.mine}' && ${BUILD}`);
		rmSync(down);
		project.assertSucceeds();
		project.assertReleased();
		assert.equal(project.remoteRefs(), pushed);
		assertPackage(project);
	});
});

describe('the GitHub release', () => {
	it('has the notes from the tag', () => {
		const project = new Project({ github: true });
		const requests = path.join(project.dir, 'requests');
		const stub = path.join(project.dir, 'fetch.mjs');
		writeFileSync(
			stub,
			`import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, { method, body }) => {
	appendFileSync(${JSON.stringify(requests)}, JSON.stringify({ method, url: String(url), body: body && JSON.parse(body) }) + '\\n');
	return new Response(JSON.stringify(method === 'GET' ? { message: 'Not Found' } : { id: 1 }), {
		status: method === 'GET' ? 404 : 201,
		headers: { 'content-type': 'application/json' },
	});
};
`
		);
		project.env.NODE_OPTIONS = `--import ${stub}`;
		project.sh(project.colleaguePushes('development', LATE));
		project.assertSucceeds();
		project.assertReleased();
		const created = readFileSync(requests, 'utf-8')
			.trim()
			.split('\n')
			.map((line) => JSON.parse(line))
			.find(({ method }) => method === 'POST');
		assert.equal(created.body.tag_name, 'v0.1.1');
		assert.equal(created.body.body, '### Added\n- First.\n- Second.');
	});
});
