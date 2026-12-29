// The replay (ADR-0009): run after restoring the database from a backup and before the site opens,
// so a restore never brings anything back. It erases again everything in the erasure file, and
// withdraws every Document whose PDF is gone. Running it again changes nothing more.
import type { Database } from '../db';
import type { Clock } from '../ports/clock';
import type { FileStore } from '../ports/file-store';
import type { Mail } from '../ports/mail';
import { createAcademicCatalogue } from '../contexts/academic-catalogue';
import { createDiscovery } from '../contexts/discovery';
import {
	createContributorPass,
	createDocumentListing,
	createWithdrawalReplay
} from '../contexts/document-publishing';
import { createMembership, createOpenAccounts, createPublicNames } from '../contexts/membership';
import { createErasureFile } from '../erasure';

export interface ReplayDependencies {
	db: Database;
	files: FileStore;
	clock: Clock;
	mail: Mail;
}

export interface ReplayResult {
	/** Documents withdrawn again because the erasure file lists them. */
	withdrawn: number;
	/** Accounts closed again. */
	closed: number;
	/** Documents withdrawn because their PDF is missing. */
	withoutPdf: number;
}

export async function replayErasures(dependencies: ReplayDependencies): Promise<ReplayResult> {
	const { db } = dependencies;
	const withdrawals = createWithdrawalReplay(dependencies);
	const membership = createMembership(dependencies);
	const result: ReplayResult = { withdrawn: 0, closed: 0, withoutPdf: 0 };

	for (const { kind, id } of await createErasureFile(dependencies).entries()) {
		if (kind === 'document') {
			if (await withdrawals.withdrawAgain(id)) result.withdrawn += 1;
		} else if ((await membership.closeAccount(id)).ok) result.closed += 1;
	}
	result.withoutPdf = await withdrawals.withdrawWithoutPdf();

	// The backup's copy in Discovery, and its links from Documents to closed accounts, go now
	// and not on the worker's first pass, when the site may already be open.
	await createContributorPass({ db, accounts: createOpenAccounts(db) }).runPass();
	await createDiscovery({
		db,
		catalogue: createAcademicCatalogue(db),
		documents: createDocumentListing(db),
		members: createPublicNames(db)
	}).runPass();
	return result;
}
