// The hourly backup (ADR-0009): `node build/back-up.js <dump file>`, run by the CronJob in
// deploy/wuolalt/backup.yaml after pg_dump has written the file. Deletes the old dumps first, so
// they go even when the new one failed, then stores the new one.
import { existsSync, readFileSync } from 'node:fs';
import { createDatabase } from './lib/server/db';
import { createBackups } from './lib/server/backup';
import { createAcademicCatalogue } from './lib/server/contexts/academic-catalogue';
import { exitOnUncaughtError, logFailure } from './lib/server/logging';
import { systemClock } from './lib/server/ports/clock';
import { alertsFromEnvironment } from './lib/server/adapters/ntfy-alerts';
import { createS3FileStore, s3SettingsFromEnvironment } from './lib/server/adapters/s3-file-store';

const url = process.env.DATABASE_URL;
const path = process.argv[2];
if (!url) throw new Error('DATABASE_URL is not set');
if (!path) {
	console.error('Usage: node build/back-up.js <dump file>');
	process.exit(2);
}

const files = createS3FileStore(s3SettingsFromEnvironment());
exitOnUncaughtError();

/**
 * Whether the database has a catalogue. Nothing ever removes one, so a database without it is new:
 * on a rebuilt laptop, the dumps in the bucket are what is about to be restored. A database that
 * can't be read counts as having one, so old dumps are still deleted while it is down.
 */
async function isInUse(databaseUrl: string): Promise<boolean> {
	const db = createDatabase(databaseUrl);
	try {
		return (await createAcademicCatalogue(db).snapshot()).universities.length > 0;
	} catch (error) {
		logFailure('backup: reading the catalogue', error);
		return true;
	} finally {
		await db.$disconnect();
	}
}

try {
	if (await isInUse(url)) {
		const backups = createBackups({ files, clock: systemClock });
		console.log(`Old backups deleted: ${await backups.deleteOld()}.`);
		if (!existsSync(path)) throw new Error('pg_dump left no dump');
		console.log(`Backup stored: ${await backups.store(readFileSync(path))}`);
	} else {
		console.log('The database has no catalogue yet: nothing backed up, and no backup deleted.');
	}
} catch (error) {
	logFailure('backup', error);
	process.exitCode = 1;
	await alertsFromEnvironment()
		.raise('backup-failed')
		.catch((alertError: unknown) => logFailure('backup: sending an alert', alertError));
}
