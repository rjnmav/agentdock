// The systemd user service that keeps AgentDock running.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readConfig, WAYS } from '../server/config.ts';
import { RELEASE } from '../server/version.ts';
import { ask, fail } from './prompt.ts';

/** Another name lets a second copy run beside the first, as the installer's own test does. */
export const SERVICE = process.env.AGENTDOCK_SERVICE ?? 'agentdock';
const UNIT = path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'systemd/user', `${SERVICE}.service`);
/** Installed: <lib>/versions/<version>/app. The service uses <lib>/current, so an update only moves that link. */
export const LIB = path.join(import.meta.dirname, '../../..');
const ROOT = RELEASE ? path.join(LIB, 'current') : path.join(import.meta.dirname, '..');

export const systemctl = (...a: string[]) => spawnSync('systemctl', ['--user', ...a], { encoding: 'utf8' });
const show = (p: string) => systemctl('show', SERVICE, '-p', p, '--value').stdout.trim();
const old = () => { try { return fs.readFileSync(UNIT, 'utf8'); } catch { return ''; } };
const has = (dir: string, file: string) => { try { fs.accessSync(path.join(dir, file), fs.constants.X_OK); return true; } catch { return false; } };

/** Folders where the agents were found, now or when the service was last written. */
function servicePath() {
  const here = (process.env.PATH ?? '').split(':'), before = old().match(/^Environment="?PATH=([^"\n]*)/m)?.[1].split(':') ?? [];
  const agents = [...here, ...before].filter(d => path.isAbsolute(d) && ['claude', 'codex', 'agy'].some(c => has(d, c)));
  return [...new Set([...agents, path.join(os.homedir(), '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'])].join(':');
}
const quote = (s: string) => `"${s.replace(/%/g, '%%').replace(/["\\]/g, '\\$&')}"`;
export function unitText() {
  const keep = ['AGENTDOCK_CONFIG_DIR', 'AGENTDOCK_DATA_DIR'].filter(k => process.env[k]).map(k => `Environment=${quote(`${k}=${process.env[k]}`)}\n`).join('');
  const start = RELEASE ? [path.join(ROOT, 'node'), '--disable-warning=ExperimentalWarning', path.join(ROOT, 'app/server.mjs')] : [process.execPath, '--disable-warning=ExperimentalWarning', '--import', 'tsx', 'server/index.ts'];
  return `[Unit]
Description=AgentDock
After=network-online.target
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${ROOT.replace(/%/g, '%%')}
ExecStart=${start.map(quote).join(' ')}
Environment=${quote(`PATH=${servicePath()}`)}
${keep}Restart=always
RestartSec=3
UMask=0022

[Install]
WantedBy=default.target
`;
}
/** Writes the service and (re)starts it. Also picks up agents installed since last time. */
export async function installService() {
  const dir = old().match(/^WorkingDirectory=(.*)$/m)?.[1];
  if (dir && dir !== ROOT.replace(/%/g, '%%')) {
    console.log(`AgentDock already runs from ${dir}.`);
    if (!process.stdin.isTTY || !/^y(es)?$/i.test(await ask(`Run it from ${ROOT} instead? Your chats and settings stay. [y/N] `))) fail('Left as it was.');
  }
  fs.mkdirSync(path.dirname(UNIT), { recursive: true });
  fs.writeFileSync(UNIT, unitText());
  for (const a of [['daemon-reload'], ['enable', SERVICE], ['restart', SERVICE]]) { const r = systemctl(...a); if (r.status) fail(`systemctl --user ${a.join(' ')} failed: ${r.stderr.trim()}`); }
  if (spawnSync('loginctl', ['enable-linger'], { stdio: 'ignore' }).status) console.log('To start it before you log in after a reboot, run: sudo loginctl enable-linger $USER');
}
export function removeService() { systemctl('disable', '--now', SERVICE); fs.rmSync(UNIT, { force: true }); systemctl('daemon-reload'); }
export const installed = () => !!old();

/** True once the service has stayed up and answers on every way that is on. */
export async function healthy(seconds = 25) {
  const ports = WAYS.flatMap(w => readConfig().access[w]?.port ?? []), end = Date.now() + seconds * 1000; let pid = '', since = 0;
  while (Date.now() < end) {
    const now = show('ActiveState') === 'active' ? show('MainPID') : '';
    if (now !== pid) { pid = now; since = Date.now(); }
    const answers = await Promise.all(ports.map(p => fetch(`http://127.0.0.1:${p}/`, { signal: AbortSignal.timeout(2000), redirect: 'manual' }).then(() => true, () => false)));
    if (pid && Date.now() - since > 4000 && answers.every(Boolean)) return true; // longer than the restart delay
    await new Promise(r => setTimeout(r, 500));
  }
  return false;
}
export const state = () => (installed() ? show('ActiveState') : 'not installed');
export const logs = (args: string[]) => { try { execFileSync('journalctl', ['--user', '-u', SERVICE, '-n', '50', ...args], { stdio: 'inherit' }); } catch { /* Ctrl-C */ } };
