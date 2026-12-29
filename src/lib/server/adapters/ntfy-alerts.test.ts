// The ntfy adapter against a local stub of ntfy. The real service is never called.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { consoleAlerts } from '../ports/alerts';
import { alertsFromEnvironment } from './ntfy-alerts';

let server: Server | undefined;
afterEach(
	() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
);

async function stubNtfy(status: number) {
	const received: { method?: string; url?: string; authorization?: string; body: string }[] = [];
	server = createServer((request, response) => {
		let body = '';
		request.on('data', (chunk: Buffer) => (body += chunk.toString()));
		request.on('end', () => {
			const { method, url, headers } = request;
			received.push({ method, url, authorization: headers.authorization, body });
			response.writeHead(status).end();
		});
	});
	await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;
	return { received, url: `http://127.0.0.1:${port}/tema-secreto` };
}

it('pushes only the code to the topic the environment names', async () => {
	const { received, url } = await stubNtfy(200);

	await alertsFromEnvironment({ NTFY_URL: url, NTFY_TOKEN: 'tk_1' }).raise('late-erasure');
	await alertsFromEnvironment({ NTFY_URL: url }).raise('late-erasure');

	const push = { method: 'POST', url: '/tema-secreto', body: 'late-erasure' };
	expect(received).toEqual([
		{ ...push, authorization: 'Bearer tk_1' },
		{ ...push, authorization: undefined }
	]);
});

it('fails without quoting the topic when ntfy refuses or is down', async () => {
	const { url } = await stubNtfy(403);
	await expect(alertsFromEnvironment({ NTFY_URL: url }).raise('late-erasure')).rejects.toThrow(
		/^ntfy answered 403$/
	);
	await expect(
		alertsFromEnvironment({ NTFY_URL: 'http://127.0.0.1:1/tema-secreto' }).raise('late-erasure')
	).rejects.toThrow(/^ntfy could not be reached$/);
});

it('writes alerts to the log when no topic is set', () => {
	expect(alertsFromEnvironment({})).toBe(consoleAlerts);
});
