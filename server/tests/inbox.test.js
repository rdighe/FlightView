// Inbox sender checks: a forwarded email only counts as coming from an address its domain's SPF, DKIM or DMARC vouches
// for, in the receiving server's own Authentication-Results header. Run with `node --test` in server/.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./json-hooks.mjs', import.meta.url);
const { senderAddresses, authResults, receiveEmail } = await import('../inbox.js');
const { parseMime } = await import('../mime.js');

const raw = readFileSync(new URL('./fixtures/forwarded-united.eml', import.meta.url));
const AR = 'mx.cloudflare.net;\n\tdkim=pass header.d=example.com;\n\tspf=pass smtp.mailfrom=maya@example.com;\n\tdmarc=pass header.from=example.com';

test('the fixture: Cloudflare vouches for example.com, so the From address and envelope count', () => {
  const mail = parseMime(raw);
  assert.deepEqual(authResults(mail.headers), { spf: ['example.com'], dkim: ['example.com'], dmarc: ['example.com'] });
  assert.deepEqual(senderAddresses('maya@example.com', mail.headers), ['maya@example.com']);
});

test('Gmail automatic forwarding: the +caf_ envelope sender maps to the account address', () => {
  const headers = { 'authentication-results': 'mx.cloudflare.net; spf=pass smtp.mailfrom=gmail.com; dkim=pass header.d=gmail.com', from: 'United <receipts@united.com>' };
  assert.deepEqual(senderAddresses('maya+caf_=flights=foodscape.blog@gmail.com', headers), ['maya+caf_=flights=foodscape.blog@gmail.com', 'maya@gmail.com']);
});

test('X-Forwarded-For is never believed', () => {
  const headers = { 'authentication-results': 'mx.cloudflare.net; spf=pass smtp.mailfrom=attacker.test; dmarc=pass header.from=attacker.test',
    from: 'Eve <eve@attacker.test>', 'x-forwarded-for': 'victim@gmail.com' };
  assert.deepEqual(senderAddresses('eve@attacker.test', headers), ['eve@attacker.test']);
});

test('a From address its domain does not vouch for is ignored', () => {
  const headers = { 'authentication-results': 'mx.cloudflare.net; spf=pass smtp.mailfrom=attacker.test; dkim=pass header.d=attacker.test; dmarc=none', from: 'victim@gmail.com' };
  assert.deepEqual(senderAddresses('eve@attacker.test', headers), ['eve@attacker.test']);
});

test("results added further down by the sender, or by another server, don't count", () => {
  const forged = { 'authentication-results': `mx.cloudflare.net; spf=fail smtp.mailfrom=gmail.com\nmx.cloudflare.net; dmarc=pass header.from=gmail.com`, from: 'victim@gmail.com' };
  assert.deepEqual(senderAddresses('victim@gmail.com', forged), []);
  const other = { 'authentication-results': 'evil.example; dmarc=pass header.from=gmail.com; spf=pass smtp.mailfrom=gmail.com', from: 'victim@gmail.com' };
  assert.deepEqual(senderAddresses('victim@gmail.com', other), []);
  assert.deepEqual(senderAddresses('victim@gmail.com', {}), []);
});

test("a spoofed forward is only ever matched to the sender's own authenticated address", async () => {
  const spoof = Buffer.from(String(raw).replace(/\r\n/g, "\n").replace(AR, 'mx.cloudflare.net; spf=pass smtp.mailfrom=attacker.test; dmarc=pass header.from=attacker.test')
    .replace('From: Maya Chen <Maya@Example.com>', 'From: Maya Chen <Maya@Example.com>\nX-Forwarded-For: maya@example.com'));
  const looked = [];
  const env = { DB: { prepare: () => ({ bind: (...a) => { looked.push(...a); return { first: async () => null }; } }) } };
  assert.deepEqual(await receiveEmail(env, { from: 'eve@attacker.test', raw: new Uint8Array(spoof) }), { ignored: 'unknown sender' });
  assert.deepEqual(looked, ['eve@attacker.test']);
});
