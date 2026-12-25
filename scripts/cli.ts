// The `agentdock` command. In a copy of the source, `npm run setup` and `npm run access` come here too.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CONFIG_DIR, DATA_DIR, readConfig, WAYS } from '../server/config.ts';
import { Store } from '../server/db.ts';
import { onPath } from '../server/util.ts';
import { RELEASE, VERSION } from '../server/version.ts';
import { access } from './access.ts';
import { ask, fail } from './prompt.ts';
import { healthy, installed, installService, LIB, logs, removeService, SERVICE, state, systemctl } from './service.ts';
import { nextSteps, setup } from './setup.ts';

const HELP = `AgentDock ${VERSION}

  agentdock setup        choose a password and start AgentDock
  agentdock access       show or change the ways to connect
  agentdock status       is it running, and which agents it found
  agentdock logs         show the log (add -f to follow it)
  agentdock start | stop | restart
  agentdock update       install the newest release
  agentdock uninstall    remove AgentDock
  agentdock version`;
const yes = async (q: string) => /^y(es)?$/i.test(await ask(`${q} [y/N] `));
function working() { const s = new Store(); try { return s.chats().filter(c => c.status === 'running' || c.status === 'waiting').length; } finally { s.close(); } }
/** Restarting stops agents in the middle of their work. */
async function mayInterrupt(args: string[]) {
  const n = state() === 'active' ? working() : 0;
  if (n && !args.includes('--yes') && !(await yes(`${n} agent${n > 1 ? 's are' : ' is'} working and will be interrupted. Continue?`))) fail('Nothing was changed.');
}
const [name, ...args] = process.argv.slice(2);
const needsRelease = () => { if (!RELEASE) fail('This is a copy of the source. Update it with: git pull && npm install && npm run build'); };

switch (name) {
  case 'setup': await setup(); if (RELEASE) { await installService(); if (!(await healthy())) fail('It did not start. See: agentdock logs'); nextSteps(); } break;
  case 'access': await access(args); break;
  case 'install-service': case 'start': await installService(); console.log(`${SERVICE} is running.`); break;
  case 'restart': await mayInterrupt(args); await installService(); console.log('Restarted.'); break;
  case 'stop': await mayInterrupt(args); systemctl('stop', SERVICE); console.log('Stopped. It starts again at the next boot, or with: agentdock start'); break;
  case 'status': {
    const c = readConfig(); console.log(`AgentDock ${VERSION}: ${state() === 'active' ? 'running' : state()}`);
    for (const w of WAYS) if (c.access[w]) console.log(`  ${w}: ${c.access[w]!.url}`);
    for (const a of ['claude', 'codex', 'agy']) console.log(`  ${a}: ${onPath(a) ? 'found' : 'not installed'}`);
    break;
  }
  case 'logs': logs(args); break;
  case 'update': {
    needsRelease(); await mayInterrupt(args);
    process.exitCode = spawnSync('bash', [path.join(LIB, 'current/install.sh')], { stdio: 'inherit' }).status ?? 1; break;
  }
  case 'uninstall': {
    needsRelease();
    if (path.basename(LIB) !== 'agentdock' || !fs.existsSync(path.join(LIB, 'versions'))) fail(`Unexpected install folder: ${LIB}`);
    if (!(await yes('Remove AgentDock from this computer?'))) fail('Nothing was changed.');
    const all = await yes(`Also delete its settings, attached files, saved prompts and the folders of general chats?\nChats kept by the agents themselves are not touched.\n  ${CONFIG_DIR}\n  ${DATA_DIR}\n`);
    removeService();
    const link = path.join(os.homedir(), '.local/bin/agentdock');
    try { if (fs.readlinkSync(link).startsWith(LIB + path.sep)) fs.rmSync(link); } catch { /* not ours */ }
    fs.rmSync(LIB, { recursive: true, force: true });
    if (all) for (const d of [CONFIG_DIR, DATA_DIR]) fs.rmSync(d, { recursive: true, force: true });
    console.log(all ? 'Removed, with its data.' : `Removed. Your settings and data are still in ${CONFIG_DIR} and ${DATA_DIR}.`);
    break;
  }
  case 'version': case '--version': case '-v': console.log(VERSION); break;
  // Used by install.sh
  case 'ready': process.exitCode = readConfig().password && installed() ? 0 : 1; break;
  case 'health': process.exitCode = await healthy() ? 0 : 1; break;
  case undefined: case 'help': case '--help': case '-h': console.log(HELP); break;
  default: fail(`Unknown command: ${name}\n\n${HELP}`);
}
