// Logging a failure without content. An error's message may quote row data (a title, an email
// address, a Prisma query's arguments, PostgreSQL's DETAIL), and the logs never hold any, so only
// the kind of error, its code and where it happened are written. Never pass an error to `console`
// anywhere on the server: use `logFailure`.

/** What can be said of an error, and of what caused it, without its message. */
export function describeFailure(error: unknown): string {
	const lines: string[] = [];
	let current = error;
	for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
		const code = codeOf(current);
		const kind = /^\w{1,80}$/.test(current.name) ? current.name : 'Error';
		lines.push(`${depth ? 'caused by ' : ''}${kind}${code ? ` ${code}` : ''}`, ...frames(current));
		current = current.cause;
	}
	return lines.length ? lines.join('\n') : 'not an Error';
}

/** Logs that `what`, a fixed text, failed. */
export function logFailure(what: string, error: unknown): void {
	console.error(`${what} failed: ${describeFailure(error)}`);
}

/**
 * Ends the process on an error nothing caught, as Node does, but without printing its message.
 * Call it once the settings are read: what is wrong with those should be printed.
 */
export function exitOnUncaughtError(): void {
	// Node hands unhandled rejections to this event too.
	process.on('uncaughtException', (error) => {
		logFailure('the process', error);
		process.exit(1);
	});
}

/** A code such as Prisma's P2002, PostgreSQL's 23505 or Node's ECONNREFUSED. */
function codeOf(error: Error): string | null {
	const code = (error as { code?: unknown }).code;
	return typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? code : null;
}

/**
 * The stack's lines. The stack starts with the message, which may have lines that look like the
 * stack's, so nothing is given unless the message can be cut off whole.
 */
function frames(error: Error): string[] {
	const { stack, message } = error;
	const start = stack?.indexOf(message) ?? -1;
	if (!stack || start === -1) return [];
	return stack
		.slice(start + message.length)
		.split('\n')
		.filter((line) => /^ {4}at .*:\d+:\d+\)?$/.test(line));
}
