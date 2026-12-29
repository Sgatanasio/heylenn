import { expect, it } from 'vitest';
import { FakeClock, FakeFileStore } from '../testing/fakes';
import { createBackups } from '.';

const HOUR = 60 * 60_000;
const text = (value: string) => new TextEncoder().encode(value);

it('never keeps a dump for more than 23 hours, however late each hourly run starts', async () => {
	const clock = new FakeClock('2026-03-01T10:00:00Z');
	const files = new FakeFileStore();
	const backups = createBackups({ files, clock });
	await files.put('documents/a.pdf', text('a PDF'));
	await files.put('erasures.json', text('{}'));

	const start = clock.now().getTime();
	for (let run = 0; run < 60; run += 1) {
		// Up to nine minutes late, by a different amount each time.
		clock.advance(start + run * HOUR + ((run * 7) % 10) * 60_000 - clock.now().getTime());
		// Until this run deletes it, the oldest dump is still there.
		const oldest = (await backups.list())[0];
		if (oldest)
			expect(clock.now().getTime() - oldest.takenAt.getTime()).toBeLessThanOrEqual(23 * HOUR);
		await backups.deleteOld();
		await backups.store(text(`dump ${run}`));
	}

	expect((await backups.list()).length).toBeGreaterThanOrEqual(22);
	expect(files.files.has('documents/a.pdf')).toBe(true);
	expect(files.files.has('erasures.json')).toBe(true);
});

it('opens the newest dump, or the one asked for', async () => {
	const clock = new FakeClock('2026-03-01T10:00:00Z');
	const backups = createBackups({ files: new FakeFileStore(), clock });
	expect(await backups.open()).toBeNull();
	const first = await backups.store(text('first'));
	clock.advance(HOUR);
	const second = await backups.store(text('second'));

	expect(await backups.open()).toEqual({ key: second, bytes: text('second') });
	expect(await backups.open(first)).toEqual({ key: first, bytes: text('first') });
	expect(await backups.open('backups/none.dump')).toBeNull();
});
