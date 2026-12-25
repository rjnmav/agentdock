// Authenticator codes (RFC 6238: SHA-1, 6 digits, 30 seconds), as every authenticator app supports.
import crypto from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newSecret() { return Array.from(crypto.randomBytes(32), b => ALPHABET[b % 32]).join(''); }
function decode(secret: string) {
  let bits = 0, value = 0; const out: number[] = [];
  for (const ch of secret) {
    value = ((value << 5) | ALPHABET.indexOf(ch)) & 0xffff; bits += 5;
    if (bits >= 8) { bits -= 8; out.push((value >> bits) & 255); }
  }
  return Buffer.from(out);
}
export function codeAt(secret: string, step: number) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', decode(secret)).update(msg).digest(), at = h[19] & 15;
  return String((h.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the time step the code belongs to, allowing one step of clock drift, or null. */
export function matchCode(secret: string, code: string, now = Date.now()): number | null {
  const step = Math.floor(now / 30_000), given = Buffer.from(code.replace(/\s/g, ''));
  let found: number | null = null;
  for (const s of [step - 1, step, step + 1]) {
    const want = Buffer.from(codeAt(secret, s));
    if (given.length === want.length && crypto.timingSafeEqual(given, want)) found = s;
  }
  return found;
}
export const otpUri = (secret: string, account: string) => `otpauth://totp/${encodeURIComponent(`AgentDock:${account}`)}?secret=${secret}&issuer=AgentDock`;
