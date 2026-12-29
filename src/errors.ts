import pc from 'picocolors';

export function fatalError(message: string): never {
	console.error(pc.red('ERROR'), message);
	process.exit(1);
}

/** Stops the release like `fatalError`, but lets the callers clean up first. */
export class ReleaseStop extends Error {}
