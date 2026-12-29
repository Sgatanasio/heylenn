// The worker's pass: what runs about every minute (ADR-0008): each context's re-read loop, pending
// messages, unfinished erasures and the fault check. Each step runs even when an earlier one fails.
import type { Database } from '../db';
import type { Alerts } from '../ports/alerts';
import type { Clock } from '../ports/clock';
import type { FileStore } from '../ports/file-store';
import type { Mail } from '../ports/mail';
import { createAcademicCatalogue } from '../contexts/academic-catalogue';
import { createDiscovery } from '../contexts/discovery';
import {
	createContributorPass,
	createDocumentListing,
	createDocumentPublishing,
	createNotifications
} from '../contexts/document-publishing';
import {
	createMemberDirectory,
	createMembership,
	createOpenAccounts,
	createPublicNames
} from '../contexts/membership';
import { createFaultCheck } from '../fault-check';
import { logFailure } from '../logging';

export interface WorkerDependencies {
	db: Database;
	files: FileStore;
	clock: Clock;
	alerts: Alerts;
	mail: Mail;
}

/** How often the operator is told again while passes keep failing. */
export const FAILURE_REMINDER_MS = 6 * 60 * 60_000;

export type PassResult = { ok: true; finishedAt: Date } | { ok: false };

export function createWorker({ db, files, clock, alerts, mail }: WorkerDependencies) {
	const catalogue = createAcademicCatalogue(db);
	const publishing = createDocumentPublishing({ db, files, clock, catalogue });
	const membership = createMembership({ db, mail, clock, files });
	const contributors = createContributorPass({ db, accounts: createOpenAccounts(db) });
	const documents = createDocumentListing(db);
	const publicNames = createPublicNames(db);
	const discovery = createDiscovery({ db, catalogue, documents, members: publicNames });
	const notifications = createNotifications({
		db,
		mail,
		clock,
		members: createMemberDirectory(db)
	});
	const faultCheck = createFaultCheck({
		db,
		clock,
		alerts,
		documents,
		members: publicNames,
		discovery
	});
	/** When the operator was last told that passes are failing, or `null` since the last good one. */
	let toldAt: Date | null = null;

	/** Tells the operator once when passes start failing, and again every few hours. */
	async function reportFailure() {
		const now = clock.now();
		if (toldAt && now.getTime() - toldAt.getTime() < FAILURE_REMINDER_MS) return;
		try {
			await alerts.raise('worker-pass-failed');
			toldAt = now;
		} catch (error) {
			logFailure('worker: sending an alert', error);
		}
	}

	return {
		/**
		 * Runs one pass. A failure is reported to the operator by a code, never by its details.
		 * Never throws.
		 */
		async runPass(): Promise<PassResult> {
			const steps: [name: string, run: () => Promise<void>][] = [
				// Before Discovery, so the same pass erases a closed account's link to its Documents.
				['closed Contributors', () => contributors.runPass()],
				['Discovery', () => discovery.runPass()],
				// Withdrawals whose PDF couldn't be erased at once, or not added to the erasure file.
				['unfinished erasures', () => publishing.finishErasures()],
				// Messages to Contributors about an Administrator's action.
				['pending messages', () => notifications.runPass()],
				// Closed accounts whose logs or erasure-file entry couldn't be done at once.
				['unfinished closures', () => membership.finishClosures()],
				// Last, so it reports only what the steps above couldn't erase.
				['fault check', () => faultCheck.runPass()]
			];
			let ok = true;
			for (const [name, run] of steps) {
				try {
					await run();
				} catch (error) {
					ok = false;
					logFailure(`worker: ${name}`, error);
				}
			}
			if (!ok) {
				await reportFailure();
				return { ok: false };
			}
			toldAt = null;
			return { ok: true, finishedAt: clock.now() };
		}
	};
}
