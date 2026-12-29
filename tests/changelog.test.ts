import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	readChangelog,
	writeChangelog,
	releaseChangelog,
	extractReleaseBody,
	lateChanges,
	mergeChangelogs,
	misfiledEntries,
} from '../src/changelog';

const repoUrl = 'https://github.com/owner/repo';
let tmpDir: string;

// Suppress console.log noise from changelog functions during tests
const originalLog = console.log;
console.log = () => {};
process.on('exit', () => {
	console.log = originalLog;
});

function createChangelog(content: string, dir?: string): string {
	const base = dir ?? tmpDir;
	const path = join(base, 'CHANGELOG.md');
	writeFileSync(path, content, 'utf-8');
	return path;
}

describe('readChangelog', () => {
	before(() => {
		tmpDir = join(tmpdir(), `release-kit-test-${Date.now()}`);
		mkdirSync(tmpDir);
	});

	after(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('parses a changelog with an unreleased section', () => {
		const path = createChangelog(
			'# Changelog\n\n## [Unreleased]\n### Added\n- New feature\n',
		);

		const changelog = readChangelog(path);
		const unreleased = changelog.releases.find((r) => !r.version);
		assert.ok(unreleased);
		assert.equal(unreleased!.version, undefined);
	});

	it('parses a changelog with released versions', () => {
		const path = createChangelog(
			'# Changelog\n\n## [1.0.0] - 2024-01-15\n### Added\n- Initial release\n',
		);

		const changelog = readChangelog(path);
		const release = changelog.findRelease('1.0.0');
		assert.ok(release);
		assert.equal(release!.version, '1.0.0');
	});
});

describe('releaseChangelog', () => {
	before(() => {
		tmpDir = join(tmpdir(), `release-kit-test-${Date.now()}`);
		mkdirSync(tmpDir);
	});

	after(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('renames [Unreleased] to the given version with a date', () => {
		const path = createChangelog(
			'# Changelog\n\n## [Unreleased]\n### Added\n- New feature\n',
		);

		releaseChangelog('1.2.0', path, repoUrl);

		const content = readFileSync(path, 'utf-8');
		assert.ok(content.includes('[1.2.0]'));
		assert.ok(!content.includes('[Unreleased]'));
	});
});

describe('extractReleaseBody', () => {
	before(() => {
		tmpDir = join(tmpdir(), `release-kit-test-${Date.now()}`);
		mkdirSync(tmpDir);
	});

	after(() => {
		rmSync(tmpDir, { recursive: true, force: true });
	});

	it('extracts the body of a released version', () => {
		const path = createChangelog(
			[
				'# Changelog',
				'',
				'## [1.0.0] - 2024-01-15',
				'',
				'Initial release description.',
				'',
				'### Added',
				'- Feature A [#123](https://github.com/owner/repo/issues/123)',
				'',
				'### Fixed',
				'- Bug B',
				'',
			].join('\n'),
		);

		const body = extractReleaseBody('1.0.0', path);

		assert.ok(body.includes('Initial release description.'));
		assert.ok(body.includes('### Added'));
		assert.ok(body.includes('Feature A'));
		assert.ok(body.includes('### Fixed'));
		assert.ok(body.includes('Bug B'));
	});

	it('extracts body without description', () => {
		const path = createChangelog(
			[
				'# Changelog',
				'',
				'## [1.0.0] - 2024-01-15',
				'### Changed',
				'- Some change',
				'',
			].join('\n'),
		);

		const body = extractReleaseBody('1.0.0', path);

		assert.ok(body.includes('### Changed'));
		assert.ok(body.includes('Some change'));
	});
});

describe('writeChangelog', () => {
	it('sets the repo URL and markdownlint format on the changelog object', () => {
		const dir = join(tmpdir(), `release-kit-test-${Date.now()}`);
		mkdirSync(dir);

		try {
			const path = createChangelog(
				'# Changelog\n\n## [Unreleased]\n',
				dir,
			);
			const changelog = readChangelog(path);
			writeChangelog(changelog, path, repoUrl);

			assert.equal(changelog.url, repoUrl);
			assert.equal(changelog.format, 'markdownlint');

			// File should be written (not empty)
			const content = readFileSync(path, 'utf-8');
			assert.ok(content.length > 0);
			assert.ok(content.includes('Unreleased'));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

const HEAD = '# Changelog\n\nAbout.\n\n';
const OLD = '## [0.1.0] - 2026-01-01\n\n### Added\n\n- Start.\n';

describe('mergeChangelogs', () => {
	const base = `${HEAD}## [Unreleased]\n\n### Added\n\n- First.\n\n${OLD}`;
	const release = `${HEAD}## [0.2.0] - 2026-02-01\n\n### Added\n\n- First.\n\n${OLD}`;
	const merge = (development: string, other: Partial<{ release: string }> = {}) => {
		const merged = mergeChangelogs('0.2.0', {
			base,
			development,
			release: other.release ?? release,
		});
		merged.url = repoUrl;
		return merged.toString();
	};

	it('adds an empty [Unreleased] when nothing else was merged', () => {
		const text = merge(base);
		assert.match(text, /## \[Unreleased\]\n\n## \[0\.2\.0\]/);
		assert.equal(text.match(/First\./g)?.length, 1);
	});

	it('files late entries under [Unreleased], below their own heading', () => {
		const text = merge(
			base.replace(
				'- First.\n',
				'- First.\n- Late,\n  on two lines.\n\n### Fixed\n\n- Late fix.\n'
			)
		);
		assert.match(
			text,
			/## \[Unreleased\]\n### Added\n- Late,\n {2}on two lines\.\n\n### Fixed\n- Late fix\.\n\n## \[0\.2\.0\] - 2026-02-01\n### Added\n- First\.\n\n## \[0\.1\.0\]/
		);
	});

	it('does not repeat an entry that the release has as well', () => {
		const text = merge(base.replace('- First.\n', '- First.\n- Both.\n'), {
			release: release.replace('- First.\n', '- First.\n- Both.\n'),
		});
		assert.equal(text.match(/Both\./g)?.length, 1);
	});

	it('keeps corrections of older sections from either side', () => {
		const fixed = (text: string) => text.replace('- Start.', '- The start.');
		assert.match(merge(fixed(base)), /The start\./);
		assert.match(merge(base, { release: fixed(release) }), /The start\./);
		assert.throws(
			() =>
				merge(fixed(base), {
					release: release.replace('- Start.', '- Begin.'),
				}),
			/the section 0\.1\.0 was changed on development and on the release branch/
		);
	});

	it('stops when development changed an entry of the release', () => {
		const changed = base.replace('- First.', '- The first.');
		assert.throws(() => merge(changed), /changed or removed.*\n- First\./);
		assert.throws(() => lateChanges(base, changed), /- First\./);
	});

	it('keeps a late entry whose text the release has already', () => {
		const text = merge(base.replace('- First.\n', '- First.\n- First.\n'));
		assert.match(text, /\[Unreleased\]\n### Added\n- First\.\n\n## \[0\.2\.0\]/);
		const other = merge(
			base.replace('- First.\n', '- First.\n\n### Fixed\n\n- First.\n')
		);
		assert.match(other, /\[Unreleased\]\n### Fixed\n- First\.\n\n## \[0\.2\.0\]/);
	});

	it('keeps what was written on the release branch after the release commit', () => {
		const text = merge(base, {
			release: release.replace(
				'## [0.2.0]',
				'## [Unreleased]\n\n### Fixed\n\n- Afterwards.\n\n## [0.2.0]'
			),
		});
		assert.match(text, /\[Unreleased\]\n### Fixed\n- Afterwards\.\n\n## \[0\.2\.0\]/);
	});

	it('stops at two sections of one version, and at headings without a version', () => {
		assert.throws(() => merge(`${base}\n${OLD}`), /more than one section \[0\.1\.0\]/);
		assert.throws(
			() => merge(`${base}\n## [0.1] - 2025-01-01\n\n- Old.\n`),
			/not a SemVer version/
		);
	});

	it('stops at a second [Unreleased]', () => {
		assert.throws(
			() => merge(base.replace('## [Unreleased]', '## [Unreleased]\n\n## [Unreleased]')),
			/more than one section \[Unreleased\]/
		);
	});
});

describe('misfiledEntries', () => {
	const at1 = `${HEAD}## [1.0.0] - 2026-01-01\n\n### Added\n\n- Topics (44 ready).\n- Second,\n  long.\n`;
	const current = (one: string, two = '- Other.\n') =>
		`${HEAD}## [1.1.0] - 2026-02-01\n\n### Added\n\n${two}\n## [1.0.0] - 2026-01-01\n\n### Added\n\n${one}\n[1.0.0]: https://example.invalid\n`;

	it('accepts an unchanged section, other line breaks and rewording', () => {
		const texts = [
			'- Topics (44 ready).\n- Second, long.\n',
			'- Topics (45 ready).\n- Second,\n  long.\n',
		];
		for (const text of texts)
			assert.deepEqual(misfiledEntries('1.0.0', current(text), at1), []);
	});

	it('finds an entry that came in after the release', () => {
		assert.deepEqual(
			misfiledEntries(
				'1.0.0',
				current('- Topics (44 ready).\n- Second,\n  long.\n- New.\n'),
				at1
			),
			['New.']
		);
	});

	it('accepts moving a misfiled entry to the version that contains it', () => {
		const at11 = current('- Topics (44 ready).\n- Second,\n  long.\n- New.\n');
		const repaired = current(
			'- Topics (44 ready).\n- Second,\n  long.\n',
			'- Other.\n- New.\n'
		);
		assert.deepEqual(misfiledEntries('1.1.0', repaired, at11), []);
		assert.deepEqual(misfiledEntries('1.0.0', repaired, at1), []);
	});

	it('ignores a version its tag has no section for', () => {
		assert.deepEqual(misfiledEntries('0.9.0', current('- X.\n'), at1), []);
	});
});
