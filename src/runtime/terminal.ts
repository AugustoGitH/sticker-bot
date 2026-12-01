/**
 * All terminal output goes through this module. Import it first in entry points.
 *
 * Baileys depends on libsignal, which can print sessions and private keys outside its logger.
 * Silence console methods and write application output through printLine.
 */
for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir'] as const) console[method] = () => {};

export function printLine(text: string): void { process.stdout.write(`${text}\n`); }

/** Timestamp a log line for the long-running bot. */
export function log(text: string): void { printLine(`${new Date().toLocaleTimeString('en-GB')}  ${text}`); }

export function clearScreen(): void { if (process.stdout.isTTY) process.stdout.write('\x1b[2J\x1b[3J\x1b[H'); }

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 300);
