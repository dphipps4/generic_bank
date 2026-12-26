import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIP } from 'node:net';

// A web access log in nginx's "combined" format, which is what intrusion detectors read for web
// servers. Off unless BANK_ACCESS_LOG names a file. Nothing here changes an answer the bank gives.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

/** `26/Dec/2026:12:00:00 +0000`, the way nginx writes $time_local (always UTC here). */
export function logTime(d: Date): string {
  return `${two(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())} +0000`;
}

/** A value inside quotes: no quote, backslash or control character can break out of its field. */
const quoted = (v: string): string =>
  v
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/["\\]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

export interface AccessEntry {
  ip: string;
  at: Date;
  method: string;
  url: string;
  status: number;
  bytes: number;
  referer?: string;
  agent?: string;
}

/** One line, as nginx's combined format writes it. */
export function accessLine(e: AccessEntry): string {
  return `${e.ip} - - [${logTime(e.at)}] "${quoted(e.method)} ${quoted(e.url)} HTTP/1.1" ${e.status} ${e.bytes} "${quoted(e.referer || '-')}" "${quoted(e.agent || '-')}"`;
}

/**
 * The address a request came from. With `forwarded` (BANK_ACCESS_LOG_FORWARDED=1, for a simulator
 * reached through Docker's network address translation, where every client looks like the gateway)
 * the first X-Forwarded-For address that is an address is used; anything else falls back to the
 * socket's. Only the log is affected.
 */
export function clientAddress(
  socketIp: string,
  forwardedFor: string | string[] | undefined,
  forwarded: boolean,
): string {
  if (forwarded) {
    const first = String(Array.isArray(forwardedFor) ? forwardedFor[0] : (forwardedFor ?? ''))
      .split(',')[0]
      ?.trim();
    if (first && isIP(first)) return first;
  }
  return socketIp.replace(/^::ffff:/, '');
}

/** A writer for one log file, from the environment; undefined when no file is named. */
export function accessLogFromEnv(
  env: Record<string, string | undefined>,
): ((line: string) => void) | undefined {
  const file = env.BANK_ACCESS_LOG;
  if (!file) return undefined;
  mkdirSync(dirname(file), { recursive: true });
  // The file exists from the first moment, so a reader that looks for it once finds it.
  appendFileSync(file, '');
  return (line) => {
    try {
      appendFileSync(file, `${line}\n`);
    } catch {
      // A full or missing disk must never stop the bank answering.
    }
  };
}
