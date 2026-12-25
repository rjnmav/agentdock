import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Config, Way } from './config.ts';
import type { Store } from './db.ts';
import { matchCode } from './totp.ts';

export const COOKIE = 'agentdock_session';
const DAY = 24 * 3600_000;
/** A way that faces the whole internet stays signed in for less time. */
const LIFETIME: Record<Way, number> = { tailscale: 30 * DAY, local: 30 * DAY, domain: 7 * DAY };
const WINDOW = 15 * 60_000, PER_VISITOR = 5, PER_WAY = 60;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
export function checkPassword(password: string, stored: { salt: string; hash: string }) {
  return crypto.timingSafeEqual(Buffer.from(hashPassword(password, stored.salt).hash, 'hex'), Buffer.from(stored.hash, 'hex'));
}

/**
 * On the Tailscale port, only the owner passes. `tailscale serve` removes any copy of this header
 * sent by a visitor and sets the real one. The other ports ignore the header.
 */
export function identityOk(req: IncomingMessage, way: Way, config: Config) {
  if (way !== 'tailscale') return !!config.access[way];
  const owner = config.access.tailscale?.user, user = req.headers['tailscale-user-login'];
  return !!owner && typeof user === 'string' && user.toLowerCase() === owner.toLowerCase();
}
/** Blocks DNS rebinding and requests made by other websites. */
export function originOk(req: IncomingMessage, way: Way, config: Config, requireOrigin: boolean) {
  const host = req.headers.host ?? '', url = config.access[way]?.url;
  if (!url) return false;
  if (host !== new URL(url).host && !(way === 'local' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host))) return false;
  const origin = req.headers.origin;
  if (!origin) return !requireOrigin;
  try { return new URL(origin).host === host; } catch { return false; }
}
/** The address our own proxy saw: it adds the last entry, and earlier ones can be made up. */
export function visitor(req: IncomingMessage) {
  return String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() || 'direct';
}

export class Auth {
  private failures: { way: Way; visitor: string; at: number }[] = [];
  private lastStep = 0;
  private store: Store;
  constructor(store: Store) { this.store = store; }
  private token(req: IncomingMessage) {
    return (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  }
  /** A login counts only on the way it was made, so an easier way cannot open a stricter one. */
  loggedIn(req: IncomingMessage, way: Way) { const t = this.token(req); return !!t && this.store.hasLogin(sha(t), way); }
  locked(way: Way, who: string) {
    this.failures = this.failures.filter(f => f.at > Date.now() - WINDOW);
    const here = this.failures.filter(f => f.way === way);
    return here.length >= PER_WAY || here.filter(f => f.visitor === who).length >= PER_VISITOR;
  }
  needsCode(way: Way) { return way === 'domain'; }
  /** Returns the Set-Cookie value, or null. It does not say which part was wrong. */
  login(way: Way, who: string, password: string, code: string, config: Config): string | null {
    const passwordOk = !!config.password && checkPassword(password, config.password);
    let codeOk = true;
    if (this.needsCode(way)) {
      const step = config.totp ? matchCode(config.totp, code) : null;
      codeOk = step !== null && step > this.lastStep; // each code works once
      if (passwordOk && codeOk) this.lastStep = step!;
    }
    if (!passwordOk || !codeOk) { this.failures.push({ way, visitor: who, at: Date.now() }); return null; }
    this.failures = this.failures.filter(f => f.way !== way || f.visitor !== who);
    const token = crypto.randomBytes(32).toString('base64url');
    this.store.addLogin(sha(token), way, Date.now() + LIFETIME[way]);
    const secure = config.access[way]!.url.startsWith('https:') ? '; Secure' : '';
    return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LIFETIME[way] / 1000}${secure}`;
  }
  logout(req: IncomingMessage) { const t = this.token(req); if (t) this.store.removeLogin(sha(t)); }
}
