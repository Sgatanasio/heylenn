// Backups (ADR-0009): hourly dumps of the database, kept in the bucket beside the PDFs. A dump
// still holds whatever is withdrawn after it, so none may outlive 24 hours. The backup job deletes
// old ones itself, because the bucket's own expiry rules count in days.
import type { Clock } from '../ports/clock';
import type { FileStore } from '../ports/file-store';

const PREFIX = 'backups/';
const SUFFIX = '.dump';
const HOUR_MS = 60 * 60_000;

/**
 * Dumps older than this are deleted. The next hourly run may start a little late, so what would
 * pass 23 hours before then goes now.
 */
export const BACKUP_RETENTION_MS = 23 * HOUR_MS - HOUR_MS - 10 * 60_000;

export interface Backup {
	key: string;
	takenAt: Date;
}

export function createBackups({ files, clock }: { files: FileStore; clock: Clock }) {
	/** Every dump in the bucket, oldest first. */
	async function list(): Promise<Backup[]> {
		return (await files.list(PREFIX))
			.map((key) => ({ key, takenAt: new Date(key.slice(PREFIX.length, -SUFFIX.length)) }))
			.filter(({ key, takenAt }) => key.endsWith(SUFFIX) && !Number.isNaN(takenAt.getTime()))
			.sort((a, b) => a.takenAt.getTime() - b.takenAt.getTime());
	}

	return {
		list,

		/** Stores a dump under the current time and gives its key. */
		async store(dump: Uint8Array): Promise<string> {
			const key = `${PREFIX}${clock.now().toISOString()}${SUFFIX}`;
			await files.put(key, dump);
			return key;
		},

		/** Erases every dump that is too old, and gives how many. Fails if any couldn't be erased. */
		async deleteOld(): Promise<number> {
			const oldest = clock.now().getTime() - BACKUP_RETENTION_MS;
			const old = (await list()).filter(({ takenAt }) => takenAt.getTime() < oldest);
			const results = await Promise.allSettled(old.map(({ key }) => files.delete(key)));
			if (results.some((result) => result.status === 'rejected'))
				throw new Error('some old backups could not be deleted');
			return old.length;
		},

		/** A dump's bytes: the one under `key`, or the newest. `null` when there is none. */
		async open(key?: string): Promise<{ key: string; bytes: Uint8Array } | null> {
			const wanted = key ?? (await list()).at(-1)?.key;
			const stream = wanted ? await files.stream(wanted) : null;
			if (!wanted || !stream) return null;
			return { key: wanted, bytes: new Uint8Array(await new Response(stream).arrayBuffer()) };
		}
	};
}
