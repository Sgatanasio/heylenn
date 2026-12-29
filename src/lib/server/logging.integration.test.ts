// Logs never hold row data. Real errors from PostgreSQL and Prisma, which quote it.
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { logFailure } from './logging';
import { startTestDatabase, type TestDatabase } from './testing/database';

let database: TestDatabase;
beforeAll(async () => (database = await startTestDatabase()));
afterAll(async () => await database?.stop());
afterEach(() => vi.restoreAllMocks());

const EMAIL = 'ana.secreta@uco.es';
const NAME = 'Ana Secreta';

async function errorOf(action: () => Promise<unknown>): Promise<Error> {
	try {
		await action();
	} catch (error) {
		return error as Error;
	}
	throw new Error('nothing failed');
}

function logged(error: unknown): string {
	const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	log.mockClear();
	logFailure('the test', error);
	return log.mock.calls.flat().join('\n');
}

it('logs an error from the database by its code, without the row it quotes', async () => {
	const member = () => ({
		id: randomUUID(),
		email: EMAIL,
		publicName: NAME,
		publicNameKey: NAME.toLowerCase(),
		createdAt: new Date()
	});
	await database.db.member.create({ data: member() });

	const duplicate = await errorOf(() => database.db.member.create({ data: member() }));
	const raw = await errorOf(() => database.db.$queryRaw`SELECT ${EMAIL}::text::uuid`);
	const invalid = await errorOf(() =>
		database.db.member.create({ data: { ...member(), createdAt: NAME } })
	);
	// The premise: without care, these would be logged with row data.
	expect(raw.message).toContain(EMAIL);
	expect(invalid.message).toContain(EMAIL);

	const text = [duplicate, raw, invalid].map(logged).join('\n');

	expect(text).toContain('PrismaClientKnownRequestError P2002');
	expect(text).toMatch(/^ {4}at /m);
	expect(text).not.toMatch(/secreta/i);
});

it('keeps out a message that imitates a stack, and whatever caused the error', () => {
	const cause = new Error(`Key (email)=(${EMAIL}) already exists`);
	const error = new Error(`first\n    at ${NAME} (file:///x.js:1:1)`, { cause });

	const text = logged(error);

	expect(text).toContain('caused by Error');
	expect(text).not.toMatch(/secreta/i);
	expect(logged(NAME)).toBe('the test failed: not an Error');
});
