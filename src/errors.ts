/** Stops the release with a message for the user. `release()` prints it. */
export class ReleaseStop extends Error {
	override name = 'ReleaseStop';
}

/** Throws instead of ending the process, so that callers can clean up. */
export function fatalError(message: string): never {
	throw new ReleaseStop(message);
}
