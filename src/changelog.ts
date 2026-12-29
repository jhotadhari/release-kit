import { readFileSync, writeFileSync } from 'fs';
import pc from 'picocolors';
import { parser, Release } from 'keep-a-changelog';
import type { Change, Changelog } from 'keep-a-changelog';
import { fatalError, ReleaseStop } from './errors';

export function readChangelog(changelogPath: string): Changelog {
	return parseChangelog(readFileSync(changelogPath, 'utf-8'));
}

export function parseChangelog(content: string): Changelog {
	return parser(content, { autoSortReleases: true });
}

export function writeChangelog(
	changelog: Changelog,
	changelogPath: string,
	repoUrl: string
): void {
	changelog.url = repoUrl;
	changelog.format = 'markdownlint';
	writeFileSync(changelogPath, changelog.toString(), 'utf-8');
}

export function releaseChangelog(
	version: string,
	changelogPath: string,
	repoUrl: string
): void {
	const changelog = readChangelog(changelogPath);

	const unreleased = changelog.releases.find((r) => !r.version);
	if (!unreleased) {
		fatalError('No unreleased section found in CHANGELOG.md');
	}

	unreleased.setVersion(version);
	unreleased.setDate(new Date());

	writeChangelog(changelog, changelogPath, repoUrl);
	console.log(pc.green(`Released changelog: [Unreleased] → [${version}]`));
}

type Changes = Release['changes'];

/** The parser accepts these, but writing the file again would mix up or lose sections. */
export function checkSectionsAreUnique(
	changelog: Changelog,
	where: string
): void {
	const seen = new Set<string>();
	for (const { version } of changelog.releases) {
		const heading = version ?? 'Unreleased';
		if (seen.has(heading)) {
			throw new ReleaseStop(
				`CHANGELOG.md ${where} has more than one section [${heading}]` +
					(version
						? '.'
						: ' (headings that are not a SemVer version count as [Unreleased], too).')
			);
		}
		seen.add(heading);
	}
}

function parseUnique(content: string, where: string): Changelog {
	const changelog = parseChangelog(content);
	checkSectionsAreUnique(changelog, where);
	return changelog;
}

const unreleasedOf = (changelog: Changelog): Release =>
	changelog.releases.find((r) => !r.version) ?? new Release();

/** The changes whose text is not in `known`. A text that is there once more than in `known` is left once. */
function without(changes: Change[], known: Change[]): Change[] {
	const texts = known.map(String);
	return changes.filter((change) => {
		const i = texts.indexOf(String(change));
		if (i !== -1) texts.splice(i, 1);
		return i === -1;
	});
}

/**
 * The entries that came into `[Unreleased]` on development after the release
 * branch was cut (`base`: the changelog at that point). Stops when an entry
 * that is part of the release was changed or removed on development: which text
 * is right can't be decided here.
 */
export function lateChanges(base: string, development: string): Changes {
	const before = unreleasedOf(
		parseUnique(base, 'where the release branch was cut')
	);
	const now = unreleasedOf(parseUnique(development, 'on development'));
	const late: Changes = new Release().changes;
	const lost: string[] = [];

	if (before.description.trim() !== now.description.trim()) {
		lost.push(before.description.trim() || now.description.trim());
	}
	for (const [type, changes] of now.changes) {
		const known = before.changes.get(type) ?? [];
		late.set(type, without(changes, known));
		lost.push(...without(known, changes).map(String));
	}

	if (lost.length > 0) {
		throw new ReleaseStop(
			'Changelog entries of this release were changed or removed on development in the meantime:\n' +
				lost.join('\n')
		);
	}
	return late;
}

/** Three-way merge of one part: the side that changed it wins, both is a conflict. */
function pick<T>(
	base: T,
	development: T,
	release: T,
	text: (part: T) => string,
	what: string
): T {
	if (text(base) === text(development)) return release;
	if (text(base) === text(release)) return development;
	if (text(development) === text(release)) return development;
	throw new ReleaseStop(
		`CHANGELOG.md: ${what} was changed on development and on the release branch.`
	);
}

/**
 * The changelog of development after a release: the released section as it is on
 * the release branch, and above it `[Unreleased]` with what was merged into
 * development in the meantime.
 *
 * Git must not merge this file: it adds late entries to the released section
 * without reporting a conflict, because only the heading above them changed.
 */
export function mergeChangelogs(
	version: string,
	contents: { base: string; development: string; release: string }
): Changelog {
	const base = parseUnique(contents.base, 'where the release branch was cut');
	const development = parseUnique(contents.development, 'on development');
	const release = parseUnique(contents.release, 'on the release branch');

	const released = release.findRelease(version);
	if (!released) {
		throw new ReleaseStop(`Cannot find release ${version} in CHANGELOG.md`);
	}

	const result = parseChangelog(contents.development);
	result.releases = [];
	for (const key of [
		'title',
		'description',
		'footer',
		'flag',
	] as const) {
		result[key] = pick(
			base[key],
			development[key],
			release[key],
			(part) => part?.trim() ?? '',
			`the ${key}`
		) as string;
	}

	const unreleased = new Release();
	const before = unreleasedOf(base).changes;
	const late = lateChanges(contents.base, contents.development);
	for (const [type, changes] of late) {
		// Entries of the release that came in on the release branch itself may be on development as well.
		const own = without(
			released.changes.get(type) ?? [],
			before.get(type) ?? []
		);
		unreleased.changes.set(type, without(changes, own));
	}
	// Written on the release branch after its changelog was released.
	const leftOver = unreleasedOf(release);
	for (const [type, changes] of leftOver.changes) {
		const target = unreleased.changes.get(type)!;
		target.push(...without(changes, target));
	}
	unreleased.description = leftOver.description;
	result.addRelease(unreleased);
	result.addRelease(released);

	const older = new Set(
		[...development.releases, ...release.releases]
			.map((r) => r.version)
			.filter((v) => v !== undefined && v !== released.version)
	);
	for (const v of older) {
		const section = pick(
			base.findRelease(v),
			development.findRelease(v),
			release.findRelease(v),
			(part) => part?.toString() ?? '',
			`the section ${v}`
		);
		if (section) result.addRelease(section);
	}
	return result;
}

/** Entries per section heading, compared without line breaks and escapes. */
function entriesBySection(content: string): Map<string, string[]> {
	const sections = new Map<string, string[]>();
	let entries: string[] | undefined;
	let open = false;
	for (const line of content.split('\n')) {
		const heading = /^## \[?v?([^\]\s]+)/.exec(line);
		if (heading) {
			entries = [];
			sections.set(heading[1]!, entries);
			open = false;
		} else if (/^#|^\[[^\]]+\]: |^---/.test(line)) {
			open = false;
		} else if (entries && /^ ?[-*+] /.test(line)) {
			entries.push(line.trimStart().slice(2));
			open = true;
		} else if (entries && open) {
			entries[entries.length - 1] += ` ${line}`;
		}
	}
	for (const list of sections.values()) {
		list.forEach((entry, i) => {
			list[i] = entry.replace(/\\/g, '').replace(/\s+/g, ' ').trim();
		});
	}
	return sections;
}

/**
 * Entries in the section of a released version that the release can't contain:
 * the changelog at its tag doesn't know them. This happens when a branch from
 * before a release is merged after it. Rewording entries is fine, and so is
 * moving one to the version that did contain it.
 */
export function misfiledEntries(
	version: string,
	current: string,
	atTag: string
): string[] {
	const tagSections = entriesBySection(atTag);
	const then = tagSections.get(version);
	if (!then) return [];
	const now = entriesBySection(current).get(version) ?? [];
	const known = new Set([...tagSections.values()].flat());
	const added = now.filter((entry) => !known.has(entry));
	const gone = then.filter((entry) => !now.includes(entry));
	return added.length > gone.length ? added : [];
}

export function extractReleaseBody(
	version: string,
	changelogPath: string
): string {
	return releaseBodyOf(version, readChangelog(changelogPath));
}

export function releaseBodyOf(version: string, changelog: Changelog): string {
	const release = changelog.findRelease(version);
	if (!release) {
		fatalError(`Cannot find release ${version} in CHANGELOG.md`);
	}

	const parts: string[] = [];

	if (release.description?.trim()) {
		parts.push(release.description.trim());
		parts.push('');
	}

	release.changes.forEach((changes, type) => {
		if (changes.length === 0) return;
		parts.push(`### ${type.charAt(0).toUpperCase() + type.slice(1)}`);
		changes.forEach((change) => {
			parts.push(change.toString());
		});
		parts.push('');
	});

	return parts.join('\n').trim();
}
