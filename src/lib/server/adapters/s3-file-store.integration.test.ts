// The S3 file store against a MinIO container standing in for the Scaleway bucket.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startTestBucket, type TestBucket } from '../testing/minio';
import { createS3FileStore } from './s3-file-store';

let bucket: TestBucket;
beforeAll(async () => (bucket = await startTestBucket()), 120_000);
afterAll(async () => await bucket?.stop());

it('stores a PDF unchanged, streams it back, and erases it for good', async () => {
	const files = createS3FileStore(bucket);
	const pdf = new TextEncoder().encode('%PDF-1.7 the same bytes back');

	await files.put('documents/a.pdf', pdf);
	const stream = await files.stream('documents/a.pdf');
	expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(pdf);

	await files.delete('documents/a.pdf');
	expect(await files.stream('documents/a.pdf')).toBeNull();
	await files.delete('documents/a.pdf');
});

it('lists every file under a prefix, past the 1000 that one page holds', async () => {
	const files = createS3FileStore(bucket);
	const keys = Array.from({ length: 1001 }, (_, i) => `many/${String(i).padStart(4, '0')}.pdf`);
	await files.put('other/a.pdf', new Uint8Array([1]));
	for (let i = 0; i < keys.length; i += 50)
		await Promise.all(keys.slice(i, i + 50).map((key) => files.put(key, new Uint8Array([1]))));

	expect((await files.list('many/')).sort()).toEqual(keys);
	expect(await files.list('none/')).toEqual([]);
});
