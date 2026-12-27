import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { accessLine, accessLogFromEnv, clientAddress, logTime } from '../src/accesslog.js';
import { fieldName } from '../src/markup/dialect.js';
import { type TestBank, testBank } from './harness.js';

// The web access log: nginx's combined format, which a detector's nginx parser reads, and which
// never changes an answer.

// What CrowdSec's nginx parser expects of a line (its grok, written as a regular expression).
const NGINX =
  /^(\S+) - (\S+) \[(\d\d\/[A-Z][a-z]{2}\/\d{4}:\d\d:\d\d:\d\d [+-]\d{4})\] "([^"]*)" (\d{3}) (\d+) "([^"]*)" "([^"]*)"$/;

describe('the line', () => {
  it('is nginx combined, with nginx time', () => {
    expect(logTime(new Date('2026-06-15T15:04:05Z'))).toBe('15/Jun/2026:15:04:05 +0000');
    const line = accessLine({
      ip: '203.0.113.7',
      at: new Date('2026-06-15T15:04:05Z'),
      method: 'POST',
      url: '/corelink/signin',
      status: 200,
      bytes: 1234,
      agent: 'curl/8',
    });
    expect(line).toBe(
      '203.0.113.7 - - [15/Jun/2026:15:04:05 +0000] "POST /corelink/signin HTTP/1.1" 200 1234 "-" "curl/8"',
    );
    expect(NGINX.test(line)).toBe(true);
  });

  it('cannot be broken out of by a quote, a backslash or a line break in what a client sends', () => {
    const line = accessLine({
      ip: '203.0.113.7',
      at: new Date(0),
      method: 'GET',
      url: '/a"b\\c\r\nHTTP/1.1" 200 0 "-" "x',
      status: 404,
      bytes: 0,
      agent: 'ua"\n',
    });
    expect(line.includes('\n') || line.includes('\r')).toBe(false);
    expect(NGINX.test(line)).toBe(true);
    expect(NGINX.exec(line)![5]).toBe('404');
  });
});

describe('the address', () => {
  it('is the socket address, without the IPv4-in-IPv6 prefix', () => {
    expect(clientAddress('::ffff:172.18.0.1', undefined, false)).toBe('172.18.0.1');
  });
  it('ignores X-Forwarded-For unless asked to use it', () => {
    expect(clientAddress('172.18.0.1', '203.0.113.9', false)).toBe('172.18.0.1');
  });
  it('uses its first address when asked, and the socket when that is not an address', () => {
    expect(clientAddress('172.18.0.1', '203.0.113.9, 10.0.0.1', true)).toBe('203.0.113.9');
    expect(clientAddress('172.18.0.1', 'not-an-address', true)).toBe('172.18.0.1');
    expect(clientAddress('172.18.0.1', undefined, true)).toBe('172.18.0.1');
  });
});

describe('the file', () => {
  it('is not written unless BANK_ACCESS_LOG names one, and then appends a line each time', () => {
    expect(accessLogFromEnv({})).toBeUndefined();
    const file = join(mkdtempSync(join(tmpdir(), 'gb-log-')), 'nested', 'generic.log');
    const write = accessLogFromEnv({ BANK_ACCESS_LOG: file })!;
    expect(readFileSync(file, 'utf8')).toBe('');
    write('one');
    write('two');
    expect(readFileSync(file, 'utf8')).toBe('one\ntwo\n');
  });
});

describe('a bank that writes it', () => {
  const lines: string[] = [];
  let b: TestBank;
  beforeAll(async () => {
    b = await testBank('generic', undefined, { accessLog: (l) => lines.push(l), forwarded: true });
  }, 120_000);
  afterAll(async () => b.close());

  it('logs each wrong password as a POST with the answer it got, from the forwarded address, and not the health check', async () => {
    const c = b.client();
    await c.get('signin');
    const nonce = c.cookies.get('CLFORM')!;
    const body = new URLSearchParams({
      [fieldName(nonce, 'operator')]: 'teller0412',
      [fieldName(nonce, 'password')]: 'not-the-password',
    }).toString();
    const before = lines.length;
    const r = await b.app.inject({
      method: 'POST',
      url: `${b.base}signin`,
      payload: body,
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `CLFORM=${nonce}`,
        'x-forwarded-for': '203.0.113.7',
      },
    });
    await b.app.inject({ method: 'GET', url: '/healthz' });
    const written = lines.slice(before);
    expect(written).toHaveLength(1);
    expect(NGINX.test(written[0]!)).toBe(true);
    expect(written[0]).toMatch(
      /^203\.0\.113\.7 - - \[.*\] "POST \/corelink\/signin HTTP\/1\.1" 200 /,
    );
    expect(r.statusCode).toBe(200);
  });
});
