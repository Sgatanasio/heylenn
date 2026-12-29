// Erases again what a restored backup brought back (ADR-0009): `node build/replay-erasures.js`.
// Run it after a restore and before the site opens; if it fails, don't open the site.
// See "Restoring a backup" in docs/deployment.md.
import { createDatabase } from './lib/server/db';
import { exitOnUncaughtError, logFailure } from './lib/server/logging';
import { systemClock } from './lib/server/ports/clock';
import { replayErasures } from './lib/server/restore';
import { mailFromEnvironment } from './lib/server/adapters/mail-from-environment';
import { createS3FileStore, s3SettingsFromEnvironment } from './lib/server/adapters/s3-file-store';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const files = createS3FileStore(s3SettingsFromEnvironment());
const mail = mailFromEnvironment(systemClock);
exitOnUncaughtError();

const db = createDatabase(url);
try {
	const { withdrawn, closed, withoutPdf } = await replayErasures({
		db,
		files,
		clock: systemClock,
		mail
	});
	console.log(
		`Erased again: ${withdrawn} Documents withdrawn, ${closed} accounts closed. ` +
			`Withdrawn because their PDF is missing: ${withoutPdf}.`
	);
} catch (error) {
	logFailure('replay', error);
	process.exitCode = 1;
} finally {
	await db.$disconnect();
}
