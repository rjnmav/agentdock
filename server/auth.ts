import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Config } from './config.ts';
import type { Store } from './db.ts';

export const COOKIE = 'agentdock_session';
const LIFETIME = 30 * 24 * 3600_000;
const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

export function hashPassword(password: string, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}
export function checkPassword(password: string, stored: { salt: string; hash: string }) {
  return crypto.timingSafeEqual(Buffer.from(hashPassword(password, stored.salt).hash, 'hex'), Buffer.from(stored.hash, 'hex'));
}

const isLocalHost = (h: string) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h);

/** `tailscale serve` strips any client-sent copy of this header and sets the real one. The server itself listens on loopback only. */
export function identityOk(req: IncomingMessage, config: Config) {
  const user = req.headers['tailscale-user-login'];
  return !!config.allowedUser && typeof user === 'string' && user.toLowerCase() === config.allowedUser.toLowerCase();
}
/** Blocks DNS rebinding and cross-site requests. */
export function originOk(req: IncomingMessage, config: Config, requireOrigin: boolean) {
  const host = req.headers.host ?? '';
  const publicHost = config.publicUrl ? new URL(config.publicUrl).host : '';
  if (!isLocalHost(host) && host !== publicHost) return false;
  const origin = req.headers.origin;
  if (!origin) return !requireOrigin;
  try { return new URL(origin).host === host; } catch { return false; }
}

export class Auth {
  private failures: number[] = [];
  private store: Store;
  constructor(store: Store) { this.store = store; }
  private token(req: IncomingMessage) {
    return (req.headers.cookie ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  }
  loggedIn(req: IncomingMessage) { const t = this.token(req); return !!t && this.store.hasLogin(sha(t)); }
  locked() {
    this.failures = this.failures.filter(t => t > Date.now() - 15 * 60_000);
    return this.failures.length >= 5;
  }
  /** Returns the Set-Cookie value, or null if the password is wrong. */
  login(password: string, config: Config): string | null {
    if (!config.password || !checkPassword(password, config.password)) { this.failures.push(Date.now()); return null; }
    this.failures = [];
    const token = crypto.randomBytes(32).toString('base64url');
    this.store.addLogin(sha(token), Date.now() + LIFETIME);
    const secure = config.publicUrl.startsWith('https:') ? '; Secure' : '';
    return `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${LIFETIME / 1000}${secure}`;
  }
  logout(req: IncomingMessage) { const t = this.token(req); if (t) this.store.removeLogin(sha(t)); }
}
