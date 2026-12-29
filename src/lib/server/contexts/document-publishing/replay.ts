// Withdrawing again after a restore (ADR-0009): a backup may hold Documents as they were before
// they were withdrawn. Nobody is told, and an Administrator's reason isn't recovered.
import { isDocumentId } from './details';
import { PDF_PREFIX } from './pdf';
import { withdrawDocument, type WithdrawalDependencies } from './withdrawal';

export function createWithdrawalReplay(dependencies: WithdrawalDependencies) {
	const { db, files } = dependencies;

	/** Withdraws a Document, if it is Published. Gives whether it was. */
	async function withdrawAgain(documentId: string): Promise<boolean> {
		if (!isDocumentId(documentId)) return false;
		return (await withdrawDocument(dependencies, documentId, { replay: true })).ok;
	}

	return {
		withdrawAgain,

		/** Withdraws every Published Document whose PDF is not in the bucket, and gives how many. */
		async withdrawWithoutPdf(): Promise<number> {
			const stored = new Set(await files.list(PDF_PREFIX));
			const published = await db.document.findMany({
				where: { state: 'published' },
				select: { id: true, fileKey: true }
			});
			let withdrawn = 0;
			for (const { id, fileKey } of published)
				if (!stored.has(fileKey!) && (await withdrawAgain(id))) withdrawn += 1;
			return withdrawn;
		}
	};
}

export type WithdrawalReplay = ReturnType<typeof createWithdrawalReplay>;
