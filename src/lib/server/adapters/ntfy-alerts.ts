// The alerts port over ntfy: a push notification on the operator's phone.
// https://docs.ntfy.sh/publish/
import type { Alerts } from '../ports/alerts';
import { consoleAlerts } from '../ports/alerts';

export interface NtfyOptions {
	/** The topic's address, for example `https://ntfy.sh/<topic>`. Whoever knows it can read it. */
	url: string;
	/** An access token, for a topic that needs one. */
	token?: string;
}

export function createNtfyAlerts({ url, token }: NtfyOptions): Alerts {
	return {
		/** Sends the code and nothing else. Errors never quote the topic's address. */
		async raise(code) {
			let response: Response;
			try {
				response = await fetch(url, {
					method: 'POST',
					headers: token ? { authorization: `Bearer ${token}` } : {},
					body: code,
					signal: AbortSignal.timeout(10_000)
				});
			} catch {
				throw new Error('ntfy could not be reached');
			}
			await response.body?.cancel();
			if (!response.ok) throw new Error(`ntfy answered ${response.status}`);
		}
	};
}

/** ntfy when NTFY_URL is set, with NTFY_TOKEN if the topic needs one; otherwise the log. */
export function alertsFromEnvironment(env: NodeJS.ProcessEnv = process.env): Alerts {
	const { NTFY_URL, NTFY_TOKEN } = env;
	return NTFY_URL ? createNtfyAlerts({ url: NTFY_URL, token: NTFY_TOKEN }) : consoleAlerts;
}
