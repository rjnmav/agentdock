// First-time setup: the password, and a first way to connect.
import { hashPassword } from '../server/auth.ts';
import { CONFIG_FILE, DEFAULT_PORTS, readConfig, updateConfig, WAYS } from '../server/config.ts';
import { Store } from '../server/db.ts';
import { onPath } from '../server/util.ts';
import { command } from '../server/version.ts';
import { tailscaleSelf } from './access.ts';
import { ask, fail } from './prompt.ts';

export async function setup() {
  const before = readConfig(), first = !WAYS.some(w => before.access[w]);
  const a = await ask(before.password ? 'New password (at least 12 characters): ' : 'Choose a password (at least 12 characters): ', true);
  if (a.length < 12) fail(`Too short. Nothing was changed. Try again with: ${command('setup')}`);
  if (a !== await ask('Type it again: ', true)) fail(`They do not match. Nothing was changed. Try again with: ${command('setup')}`);
  const self = first ? tailscaleSelf() : null;
  updateConfig(c => {
    c.password = hashPassword(a);
    if (self) c.access.tailscale = { port: DEFAULT_PORTS.tailscale, ...self };
    else if (first) c.access.local = { port: DEFAULT_PORTS.local, url: `http://localhost:${DEFAULT_PORTS.local}` };
  });
  const s = new Store(); s.removeAllLogins(); s.close(); // a new password signs out every device
  console.log(`Saved in ${CONFIG_FILE}`);
  if (self) console.log(`Tailscale is on: only ${self.user} will be let in, at ${self.url}`);
  else if (first) console.log('Tailscale was not found, so AgentDock can be opened on this computer only for now.');
}
export function nextSteps() {
  const { access } = readConfig(), agents = ['claude', 'codex', 'agy'].filter(onPath);
  console.log('\nAgentDock is running.\n');
  if (access.tailscale) console.log(`  Run this once, so your other devices can reach it:\n    tailscale serve --bg ${access.tailscale.port}\n  Then open ${access.tailscale.url}\n`);
  if (access.local) console.log(`  Open ${access.local.url}\n`);
  if (!access.tailscale) console.log(`  To open it from your phone, see: ${command('access')}\n`);
  console.log(agents.length ? `  Agents found: ${agents.join(', ')}. Sign in to each one once in a terminal, if you have not yet.` : '  No agents found yet. Install and sign in to claude, codex or agy, then run: agentdock restart');
}
