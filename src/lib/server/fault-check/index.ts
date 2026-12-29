// The fault check: tells the operator about an erasure that isn't finished within 24 hours
// (docs/context-map.md). It compares what is still held with what the owners hold now, as the
// re-read passes do (ADR-0008), and remembers in its own PostgreSQL schema, "fault_check", since
// when each erasure has been unfinished and whether the operator was told. That holds identities
// and times only (ADR-0006).
import type { Database } from '../db';
import type { Alerts } from '../ports/alerts';
import type { Clock } from '../ports/clock';
import type { Discovery } from '../contexts/discovery';
import type { DocumentListing } from '../contexts/document-publishing';
import type { PublicNames } from '../contexts/membership';

/** How long an erasure may take. */
export const ERASURE_DEADLINE_MS = 24 * 60 * 60_000;

export interface FaultCheckDependencies {
	db: Database;
	clock: Clock;
	alerts: Alerts;
	documents: Pick<DocumentListing, 'publishedDocuments' | 'withdrawnDocuments'>;
	members: PublicNames;
	discovery: Pick<Discovery, 'copiedDocuments'>;
}

interface Unfinished {
	/** A Withdrawn Document, or a closed account's Public Name on a Document. */
	kind: 'document' | 'public-name';
	/** The Document's identity. */
	id: string;
	since: Date;
}

export function createFaultCheck(dependencies: FaultCheckDependencies) {
	const { db, clock, alerts, documents, members, discovery } = dependencies;

	async function unfinishedErasures(now: Date): Promise<Unfinished[]> {
		const copied = await discovery.copiedDocuments();
		const withdrawn = await documents.withdrawnDocuments();
		const published = new Map((await documents.publishedDocuments()).map((d) => [d.id, d]));
		const names = await members.publicNamesOf(
			[...published.values()].flatMap((d) => (d.contributorId ? [d.contributorId] : []))
		);

		const inDiscovery = new Set(copied.map(({ id }) => id));
		const unfinished: Unfinished[] = withdrawn
			.filter(({ id, pdfStored }) => pdfStored || inDiscovery.has(id))
			.map(({ id, withdrawnAt }) => ({ kind: 'document', id, since: withdrawnAt }));
		for (const { id, contributor } of copied) {
			const document = published.get(id);
			if (contributor === null || !document) continue;
			// A Public Name never changes, so one that isn't the Contributor's now is that of a
			// closed account. Nothing records when it closed, so it counts from when it is noticed.
			const current = document.contributorId ? names.get(document.contributorId) : undefined;
			if (contributor !== current) unfinished.push({ kind: 'public-name', id, since: now });
		}
		return unfinished;
	}

	return {
		/**
		 * Raises one alert for the erasures that have become late since the last pass. An erasure is
		 * never reported twice; if the alert can't be sent, the pass fails and the next one retries.
		 */
		async runPass(): Promise<void> {
			const now = clock.now();
			const unfinished = await unfinishedErasures(now);
			const keyOf = ({ kind, id }: { kind: string; id: string }) => `${kind} ${id}`;
			const present = new Set(unfinished.map(keyOf));
			const finished = (await db.unfinishedErasure.findMany()).filter(
				(row) => !present.has(keyOf(row))
			);
			await db.unfinishedErasure.deleteMany({
				where: { OR: finished.map(({ kind, id }) => ({ kind, id })) }
			});
			await db.unfinishedErasure.createMany({ data: unfinished, skipDuplicates: true });

			await db.$transaction(
				async (tx) => {
					const { count } = await tx.unfinishedErasure.updateMany({
						where: {
							alertedAt: null,
							since: { lte: new Date(now.getTime() - ERASURE_DEADLINE_MS) }
						},
						data: { alertedAt: now }
					});
					// Inside the transaction, so an alert that fails isn't taken as sent.
					if (count > 0) await alerts.raise('late-erasure');
				},
				{ timeout: 30_000 }
			);
		}
	};
}
