#!/usr/bin/env node

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { register } from 'tsx/esm/api';

// Load TypeScript through tsx's ESM loader so `import` stays `import`.
// `tsx/cjs/api` compiles imports to `require()`, which fails for dependencies
// whose `exports` map only has an `import` condition (e.g. keep-a-changelog
// >= 3.3). Registered globally rather than via namespaced `tsImport()`: a
// namespace cannot resolve release-kit's sources when they are imported from
// a CommonJS consumer config (a project without `"type": "module"`).
register();

const cwd = process.cwd();

let config;
try {
	const mod = await import(
		pathToFileURL(path.resolve(cwd, 'release.config.ts')).href
	);
	// A CommonJS config arrives as `{ default: module.exports }`.
	config = mod.default?.default ?? mod.default;
} catch (err) {
	console.error('ERROR: Could not load release.config.ts from', cwd);
	console.error(
		'Make sure a release.config.ts file exists in the project root.'
	);
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
}

const { pruneAssets, release } = await import('../src/index.ts');

const run =
	process.argv[2] === 'prune-assets'
		? pruneAssets(config, process.argv.slice(3))
		: release(config);

run.catch((err) => {
	console.error(err?.message ?? err);
	process.exit(1);
});
