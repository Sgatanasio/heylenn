// The fault check: every erasure is finished within 24 hours, or the operator is told once.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAcademicCatalogue } from '../contexts/academic-catalogue';
import { createDiscovery } from '../contexts/discovery';
import {
	createContributorPass,
	createDocumentListing,
	createDocumentPublishing
} from '../contexts/document-publishing';
import { createMembership, createOpenAccounts, createPublicNames } from '../contexts/membership';
import { startTestDatabase, type TestDatabase } from '../testing/database';
import { FakeAlerts, FakeClock, FakeFileStore, FakeMail } from '../testing/fakes';
import { makePdf } from '../testing/pdfs';
import { createWorker, FAILURE_REMINDER_MS } from '../worker';
import { createFaultCheck } from '.';

const HOUR = 60 * 60_000;

let database: TestDatabase;
beforeAll(async () => {
	database = await startTestDatabase();
	await createAcademicCatalogue(database.db).load(
		JSON.stringify({
			universities: [
				{
					id: 'uco',
					name: 'Universidad de Córdoba',
					degrees: [
						{
							id: 'gii',
							code: '0611',
							name: 'Grado en Ingeniería Informática',
							subjects: [{ id: 'gii-calculo', code: '101400', name: 'Cálculo', yearOfStudy: 1 }]
						}
					]
				}
			]
		})
	);
});
afterAll(async () => await database?.stop());

// The check looks at the whole collection, so each test starts without the others' Documents.
beforeEach(async () => {
	vi.spyOn(console, 'error').mockImplementation(() => undefined);
	await database.db.document.deleteMany();
	await database.db.discoveryDocument.deleteMany();
	await database.db.unfinishedErasure.deleteMany();
});

let days = 0;
/** A Published Document of an open account, already in Discovery. */
async function setUp() {
	days += 10;
	const { db } = database;
	const clock = new FakeClock(new Date(Date.UTC(2026, 2, 1) + days * 24 * HOUR));
	const files = new FakeFileStore();
	const mail = new FakeMail();
	const alerts = new FakeAlerts();
	const catalogue = createAcademicCatalogue(db);
	const documents = createDocumentListing(db);
	const members = createPublicNames(db);
	const membership = createMembership({ db, mail, clock, files });
	const publishing = createDocumentPublishing({ db, files, clock, catalogue });
	const discovery = createDiscovery({ db, catalogue, documents, members });
	const contributors = createContributorPass({ db, accounts: createOpenAccounts(db) });
	const faultCheck = createFaultCheck({ db, clock, alerts, documents, members, discovery });
	const newWorker = () => createWorker({ db, files, mail, clock, alerts });

	const email = `${randomUUID()}@uco.es`;
	await membership.requestCode({ email, ip: '192.0.2.1' });
	const code = /\b(\d{6})\b/.exec(mail.sent.at(-1)!.text)![1];
	const signedIn = await membership.signIn({ email, code, publicName: `Miembro ${days}` });
	if (!signedIn.ok) throw new Error(signedIn.reason);
	const contributorId = (await membership.memberForSession(signedIn.session.token))!.id;
	const publish = async () => {
		const published = await publishing.publish({
			contributorId,
			sharingDeclared: true,
			pdf: await makePdf(),
			title: 'Apuntes',
			description: '',
			subjectId: 'gii-calculo',
			academicYear: 2025,
			documentType: 'notes'
		});
		if (!published.ok) throw new Error(published.reason);
		return published.documentId;
	};
	const documentId = await publish();
	await discovery.runPass();
	return {
		alerts,
		clock,
		contributorId,
		contributors,
		discovery,
		documentId,
		faultCheck,
		files,
		membership,
		newWorker,
		publish,
		publishing
	};
}

describe('fault check', () => {
	it('reports a PDF still stored after 24 hours exactly once, even if the worker restarts', async () => {
		const { alerts, clock, contributorId, documentId, files, newWorker, publishing } =
			await setUp();
		const late = () => alerts.raised.filter((code) => code === 'late-erasure');
		files.failing = true;
		await publishing.withdraw({ documentId, contributorId });

		await newWorker().runPass();
		clock.advance(24 * HOUR - 1);
		await newWorker().runPass();
		expect(late()).toEqual([]);

		clock.advance(1);
		const worker = newWorker();
		await worker.runPass();
		clock.advance(60_000);
		await worker.runPass();
		await newWorker().runPass();
		expect(late()).toEqual(['late-erasure']);
	});

	it('reports a Withdrawn Document still in Discovery exactly once', async () => {
		const { alerts, clock, contributorId, documentId, faultCheck, publishing } = await setUp();
		await publishing.withdraw({ documentId, contributorId });

		await faultCheck.runPass();
		expect(alerts.raised).toEqual([]);
		clock.advance(24 * HOUR);
		await faultCheck.runPass();
		await faultCheck.runPass();

		expect(alerts.raised).toEqual(['late-erasure']);
	});

	it("reports a closed account's Public Name still in Discovery exactly once", async () => {
		const { alerts, clock, contributorId, contributors, faultCheck, membership } = await setUp();
		await membership.closeAccount(contributorId);

		await faultCheck.runPass();
		// Clearing the Contributor doesn't erase the name from Discovery's copy.
		await contributors.runPass();
		clock.advance(24 * HOUR - 1);
		await faultCheck.runPass();
		expect(alerts.raised).toEqual([]);
		clock.advance(1);
		await faultCheck.runPass();
		await faultCheck.runPass();

		expect(alerts.raised).toEqual(['late-erasure']);
	});

	it('says nothing about erasures that were finished, nor about Published Documents', async () => {
		const { alerts, clock, contributorId, discovery, documentId, faultCheck, publishing } =
			await setUp();
		await faultCheck.runPass();
		await publishing.withdraw({ documentId, contributorId });
		await faultCheck.runPass();
		await discovery.runPass();
		clock.advance(48 * HOUR);
		await faultCheck.runPass();

		expect(alerts.raised).toEqual([]);
		expect(await database.db.unfinishedErasure.count()).toBe(0);
	});

	it('tries again when the alert could not be sent', async () => {
		const { alerts, clock, contributorId, documentId, faultCheck, publishing } = await setUp();
		await publishing.withdraw({ documentId, contributorId });
		clock.advance(24 * HOUR);

		alerts.failing = true;
		await expect(faultCheck.runPass()).rejects.toThrow();
		alerts.failing = false;
		await faultCheck.runPass();

		expect(alerts.raised).toEqual(['late-erasure']);
	});
});

it('says that passes are failing once, again every six hours, and anew after a good pass', async () => {
	const { alerts, clock, contributorId, documentId, files, newWorker, publish, publishing } =
		await setUp();
	const worker = newWorker();
	files.failing = true;
	await publishing.withdraw({ documentId, contributorId });

	// ntfy being down neither ends the worker nor counts as having told the operator.
	alerts.failing = true;
	expect(await worker.runPass()).toEqual({ ok: false });
	alerts.failing = false;
	await worker.runPass();
	await worker.runPass();
	expect(alerts.raised).toHaveLength(1);
	clock.advance(FAILURE_REMINDER_MS);
	await worker.runPass();
	expect(alerts.raised).toHaveLength(2);

	files.failing = false;
	expect((await worker.runPass()).ok).toBe(true);
	const second = await publish();
	files.failing = true;
	await publishing.withdraw({ documentId: second, contributorId });
	await worker.runPass();
	expect(alerts.raised).toEqual(Array(3).fill('worker-pass-failed'));
});
