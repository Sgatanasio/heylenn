// A restore never brings anything back (ADR-0009): a real dump, taken before a withdrawal and an
// account closure, is restored into a second database, and the replay erases both again.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createAcademicCatalogue } from '../contexts/academic-catalogue';
import { createDiscovery } from '../contexts/discovery';
import { createDocumentListing, createDocumentPublishing } from '../contexts/document-publishing';
import { createMembership, createPublicNames } from '../contexts/membership';
import { createDatabase, type Database } from '../db';
import { startTestDatabase, type TestDatabase } from '../testing/database';
import { FakeAlerts, FakeClock, FakeFileStore, FakeMail } from '../testing/fakes';
import { makePdf } from '../testing/pdfs';
import { createWorker } from '../worker';
import { replayErasures } from '.';

let database: TestDatabase;
let restored: Database | undefined;
beforeAll(async () => (database = await startTestDatabase()));
afterAll(async () => {
	await restored?.$disconnect();
	await database?.stop();
});

const clock = new FakeClock('2026-03-01T10:00:00Z');
const files = new FakeFileStore();
const mail = new FakeMail();

/** What the site is built on, over one of the two databases. */
function contextsOver(db: Database) {
	const catalogue = createAcademicCatalogue(db);
	const discovery = createDiscovery({
		db,
		catalogue,
		documents: createDocumentListing(db),
		members: createPublicNames(db)
	});
	return {
		catalogue,
		publishing: createDocumentPublishing({ db, files, clock, catalogue }),
		membership: createMembership({ db, mail, clock, files }),
		worker: createWorker({ db, files, mail, clock, alerts: new FakeAlerts() }),
		inDiscovery: async () =>
			new Map((await discovery.subject('gii-calculo'))?.documents.map((d) => [d.id, d.contributor]))
	};
}

/** Runs a command in the PostgreSQL container, as the CronJobs do in theirs. */
async function run(...command: string[]) {
	const { exitCode, output } = await database.container.exec(command);
	if (exitCode !== 0) throw new Error(output);
}

it('erases again what was withdrawn and closed after the backup, and Documents with no PDF', async () => {
	const before = contextsOver(database.db);
	const subject = { id: 'gii-calculo', code: '101400', name: 'Cálculo', yearOfStudy: 1 };
	const degree = { id: 'gii', code: '0611', name: 'Informática', subjects: [subject] };
	await before.catalogue.load(
		JSON.stringify({ universities: [{ id: 'uco', name: 'Córdoba', degrees: [degree] }] })
	);
	const openAccount = async (name: string) => {
		const email = `${name}@uco.es`;
		await before.membership.requestCode({ email, ip: '192.0.2.1' });
		const code = /\b(\d{6})\b/.exec(mail.sent.at(-1)!.text)![1];
		const signedIn = await before.membership.signIn({ email, code, publicName: name });
		if (!signedIn.ok) throw new Error(signedIn.reason);
		return (await before.membership.memberForSession(signedIn.session.token))!.id;
	};
	const publish = async (contributorId: string) => {
		const published = await before.publishing.publish({
			contributorId,
			sharingDeclared: true,
			pdf: await makePdf(),
			title: 'Apuntes',
			description: '',
			subjectId: subject.id,
			academicYear: 2025,
			documentType: 'notes'
		});
		if (!published.ok) throw new Error(published.reason);
		return published.documentId;
	};
	const stays = await openAccount('sigue');
	const leaves = await openAccount('cierra');
	const kept = await publish(stays);
	const withdrawn = await publish(stays);
	const withoutPdf = await publish(stays);
	const leftBehind = await publish(leaves);
	await before.worker.runPass();

	// Inside the container the tools connect through its local socket.
	const user = `--username=${database.container.getUsername()}`;
	const source = database.container.getDatabase();
	await run('pg_dump', user, '--format=custom', '--file=/tmp/database.dump', source);
	clock.advance(30 * 60_000);
	await before.publishing.withdraw({ documentId: withdrawn, contributorId: stays });
	await before.membership.closeAccount(leaves);
	await before.worker.runPass();
	await files.delete(`documents/${withoutPdf}.pdf`);

	await run('createdb', user, 'restored');
	await run('pg_restore', user, '--exit-on-error', '--dbname=restored', '/tmp/database.dump');
	const restoredUrl = new URL(database.url);
	restoredUrl.pathname = '/restored';
	const db = (restored = createDatabase(restoredUrl.href));
	const after = contextsOver(db);
	// The premise: the backup did bring them back.
	expect(await after.publishing.document(withdrawn)).toMatchObject({ state: 'published' });
	expect(await after.membership.accountExists(leaves)).toBe(true);
	expect((await after.inDiscovery()).get(leftBehind)).toBe('cierra');

	const sent = mail.sent.length;
	expect(await replayErasures({ db, files, clock, mail })).toEqual({
		withdrawn: 1,
		closed: 1,
		withoutPdf: 1
	});

	for (const id of [withdrawn, withoutPdf]) {
		expect(await after.publishing.document(id)).toMatchObject({ state: 'withdrawn' });
		expect(await after.publishing.openPdf(id)).toBeNull();
	}
	expect(await after.membership.accountExists(leaves)).toBe(false);
	expect(await after.publishing.document(leftBehind)).toMatchObject({
		state: 'published',
		contributorId: null
	});
	expect(await after.publishing.document(kept)).toMatchObject({
		state: 'published',
		contributorId: stays
	});
	// Discovery is right before the worker has run.
	expect(await after.inDiscovery()).toEqual(
		new Map([
			[kept, 'sigue'],
			[leftBehind, null]
		])
	);
	expect(mail.sent).toHaveLength(sent);
	expect(await replayErasures({ db, files, clock, mail })).toEqual({
		withdrawn: 0,
		closed: 0,
		withoutPdf: 0
	});
});

it('changes nothing when the bucket can not be read', async () => {
	files.failing = true;
	await expect(replayErasures({ db: database.db, files, clock, mail })).rejects.toThrow();
	files.failing = false;
});
