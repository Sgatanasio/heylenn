import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import { dev } from '$app/env';
import { exitOnUncaughtError, logFailure } from '#lib/server/logging.ts';
import { membership } from '#lib/server/web.ts';
import { clearSessionCookie, SESSION_COOKIE } from '#lib/server/session-cookie.ts';

export const init: ServerInit = () => {
	if (!dev) exitOnUncaughtError();
};

/** Replaces SvelteKit's own logging, which writes an error's message and so could quote row data. */
export const handleError: HandleServerError = ({ kind, error, event }) => {
	// The others are refusals such as a 404, not faults.
	if (kind !== 'unknown') return;
	if (dev) console.error(error);
	// The route and not the address, which may hold what someone searched for.
	else logFailure(`${event.request.method} ${event.route.id ?? 'unknown route'}`, error);
};

/** Resolves the session cookie to the signed-in Member, in `event.locals.member`. */
export const handle: Handle = async ({ event, resolve }) => {
	const token = event.cookies.get(SESSION_COOKIE);
	event.locals.member = token ? await membership().memberForSession(token) : null;
	if (token && !event.locals.member) clearSessionCookie(event.cookies);
	return resolve(event);
};
