import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/cli';

const parse = (...args: string[]) =>
	parseArgs(['node', 'release-kit', ...args]);

describe('parseArgs', () => {
	it('parses the version with defaults', () => {
		assert.deepEqual(parse('1.2.3'), {
			version: '1.2.3',
			dryRun: false,
			test: true,
			lint: true,
			changelogCheck: true,
			noPublish: [],
		});
	});

	it('parses --dry-run, --no-test and --no-lint', () => {
		const args = parse('1.2.3', '--dry-run', '--no-test', '--no-lint');
		assert.equal(args.dryRun, true);
		assert.equal(args.test, false);
		assert.equal(args.lint, false);
	});

	it('--no-publish without targets skips all targets', () => {
		assert.deepEqual(parse('1.2.3', '--no-publish').noPublish, [
			'github',
			'npm',
		]);
	});

	it('--no-publish github skips only github', () => {
		assert.deepEqual(parse('1.2.3', '--no-publish', 'github').noPublish, [
			'github',
		]);
	});

	it('--no-publish github,npm skips both', () => {
		assert.deepEqual(
			parse('1.2.3', '--no-publish', 'github,npm').noPublish,
			['github', 'npm']
		);
	});

	it('--no-publish=npm skips only npm', () => {
		assert.deepEqual(parse('1.2.3', '--no-publish=npm').noPublish, ['npm']);
	});
});
