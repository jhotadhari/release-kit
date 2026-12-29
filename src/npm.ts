import { execSync, spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import pc from 'picocolors';
import { ReleaseStop } from './errors';
import { getNpmTag } from './version';

export function runBuild(command: string, root: string): void {
	console.log(pc.blue(`Building (${command})…`));
	try {
		execSync(command, { stdio: 'inherit', cwd: root });
	} catch {
		throw new ReleaseStop(
			'Build failed. Fix build errors before publishing.'
		);
	}
	console.log(pc.green('Build completed'));
}

/** What the registry knows about a version: `null` if it isn't there or can't be asked. */
export function publishedOnNpm(
	version: string,
	root: string
): { gitHead?: string } | null {
	try {
		const { name, publishConfig = {} } = JSON.parse(
			readFileSync(path.join(root, 'package.json'), 'utf-8')
		) as { name: string; publishConfig?: Record<string, unknown> };
		// `npm publish` uses these, `npm view` would not.
		const registries = Object.entries(publishConfig)
			.filter(([key]) => key === 'registry' || key.endsWith(':registry'))
			.map(([key, value]) => `--${key}=${String(value)}`);
		const result = spawnSync(
			'npm',
			[
				'view',
				`${name}@${version}`,
				'version',
				'gitHead',
				'--json',
				...registries,
			],
			{ cwd: root, encoding: 'utf-8' }
		);
		if (result.status !== 0 || !result.stdout.trim()) return null;
		const data = JSON.parse(result.stdout) as
			string | { version?: string; gitHead?: string };
		if (typeof data === 'string') return data === version ? {} : null;
		return data.version === version ? { gitHead: data.gitHead } : null;
	} catch {
		return null;
	}
}

export function npmPublish(
	version: string,
	dryRun: boolean,
	root: string
): void {
	const tag = getNpmTag(version);
	const args: string[] = ['publish'];
	if (tag) args.push('--tag', tag);
	if (dryRun) args.push('--dry-run');

	const label = dryRun ? 'Dry-running npm publish' : 'Publishing to npm';
	const tagLabel = tag ? ` (tag: ${tag})` : '';
	console.log(pc.blue(`${label}${tagLabel}…`));

	try {
		execSync('npm ' + args.join(' '), {
			stdio: 'inherit',
			cwd: root,
		});
	} catch {
		throw new ReleaseStop('npm publish failed');
	}

	if (dryRun) {
		console.log(pc.green('npm publish dry-run completed'));
	} else {
		console.log(
			pc.green(
				`Published ${version} to npm${tag ? ` (tag: ${tag})` : ''}`
			)
		);
	}
}
