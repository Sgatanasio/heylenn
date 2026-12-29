// Fetches a backup to restore: `node build/fetch-backup.js <file>` writes the newest dump to the
// file, or the one named by BACKUP_KEY. `node build/fetch-backup.js --list` lists them.
// See "Restoring a backup" in docs/deployment.md.
import { writeFileSync } from 'node:fs';
import { createBackups } from './lib/server/backup';
import { exitOnUncaughtError } from './lib/server/logging';
import { systemClock } from './lib/server/ports/clock';
import { createS3FileStore, s3SettingsFromEnvironment } from './lib/server/adapters/s3-file-store';

const target = process.argv[2];
if (!target) {
	console.error('Usage: node build/fetch-backup.js <file | --list>');
	process.exit(2);
}

const files = createS3FileStore(s3SettingsFromEnvironment());
exitOnUncaughtError();
const backups = createBackups({ files, clock: systemClock });
if (target === '--list') {
	for (const { key } of await backups.list()) console.log(key);
} else {
	const backup = await backups.open(process.env.BACKUP_KEY || undefined);
	if (backup) {
		writeFileSync(target, backup.bytes);
		console.log(`Restoring ${backup.key}`);
	} else {
		console.error('There is no such backup.');
		process.exitCode = 1;
	}
}
