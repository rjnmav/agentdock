import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = process.env.AGENTDOCK_CONFIG_DIR ?? path.join(os.homedir(), '.config/agentdock');
export const DATA_DIR = process.env.AGENTDOCK_DATA_DIR ?? path.join(os.homedir(), '.local/share/agentdock');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const GENERAL_DIR = path.join(DATA_DIR, 'general');

/**
 * The ways to reach the page. Each has its own port on 127.0.0.1, so its login rules follow from
 * which port a request arrived on, never from headers a visitor could fake.
 */
export type Way = 'tailscale' | 'domain' | 'local';
export const WAYS: Way[] = ['tailscale', 'domain', 'local'];
export const DEFAULT_PORTS: Record<Way, number> = { tailscale: 4180, domain: 4181, local: 4182 };
export interface Access {
  /** `tailscale serve` in front; only `user` is let in. */
  tailscale?: { port: number; url: string; user: string };
  /** Your own HTTPS address, through a reverse proxy or tunnel. Needs an authenticator code as well. */
  domain?: { port: number; url: string };
  /** This computer only, or an SSH tunnel to it. */
  local?: { port: number; url: string };
}
export interface Config {
  access: Access;
  /** Which way the links in Telegram alerts use. */
  alertLinks?: Way;
  password?: { salt: string; hash: string };
  /** Authenticator secret, in base32. */
  totp?: string;
  telegram: { token: string; chatId?: number; notify?: Partial<NotifySettings> };
}
/** Which extra Telegram messages to send. Permission, finished and failed alerts are always on. */
export interface NotifySettings { limits: boolean; reminders: boolean; computer: boolean; summary: boolean; summaryAt: string }
export const notifySettings = (c: Config): NotifySettings => ({ limits: true, reminders: true, computer: true, summary: true, summaryAt: '21:00', ...c.telegram.notify });

export function readConfig(): Config {
  let raw: any;
  try { raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); }
  catch (e: any) {
    if (e.code === 'ENOENT') return { access: {}, telegram: { token: '' } };
    throw new Error(`Cannot read ${CONFIG_FILE}: ${e.message}`);
  }
  const { port, publicUrl, allowedUser, ...rest } = raw;
  // Settings written by the first version, which knew only Tailscale.
  const access: Access = raw.access ?? (allowedUser && publicUrl ? { tailscale: { port: port ?? DEFAULT_PORTS.tailscale, url: publicUrl, user: allowedUser } } : {});
  return { ...rest, access, telegram: { token: '', ...raw.telegram } };
}

export function updateConfig(change: (c: Config) => void): Config {
  const c = readConfig();
  change(c);
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const tmp = `${CONFIG_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
  return c;
}

/** The address used in alerts: the chosen way, or the first one that is on. */
export function alertUrl(c: Config) {
  const way = c.alertLinks && c.access[c.alertLinks] ? c.alertLinks : WAYS.find(w => c.access[w]);
  return way ? c.access[way]!.url : '';
}
