import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_DIR = process.env.AGENTDOCK_CONFIG_DIR ?? path.join(os.homedir(), '.config/agentdock');
export const DATA_DIR = process.env.AGENTDOCK_DATA_DIR ?? path.join(os.homedir(), '.local/share/agentdock');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
export const GENERAL_DIR = path.join(DATA_DIR, 'general');

export interface Config {
  port: number;
  /** Address you open in the browser, e.g. https://machine.tailnet.ts.net */
  publicUrl: string;
  /** The only Tailscale login allowed in. */
  allowedUser: string;
  password?: { salt: string; hash: string };
  telegram: { token: string; chatId?: number };
}
const DEFAULTS: Config = { port: 4180, publicUrl: '', allowedUser: '', telegram: { token: '' } };

export function readConfig(): Config {
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    return { ...DEFAULTS, ...raw, telegram: { ...DEFAULTS.telegram, ...raw.telegram } };
  } catch (e: any) {
    if (e.code === 'ENOENT') return structuredClone(DEFAULTS);
    throw new Error(`Cannot read ${CONFIG_FILE}: ${e.message}`);
  }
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
