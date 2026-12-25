// First-time setup: the password, and Tailscale if it is available and nothing else is on yet.
import { hashPassword } from '../server/auth.ts';
import { CONFIG_FILE, DEFAULT_PORTS, readConfig, updateConfig, WAYS } from '../server/config.ts';
import { Store } from '../server/db.ts';
import { tailscaleSelf } from './access.ts';
import { ask, fail } from './prompt.ts';

const before = readConfig();
const a = await ask(before.password ? 'New password (at least 12 characters): ' : 'Choose a password (at least 12 characters): ', true);
if (a.length < 12) fail('Too short. Nothing was changed.');
if (a !== await ask('Type it again: ', true)) fail('They do not match. Nothing was changed.');
const self = WAYS.some(w => before.access[w]) ? null : tailscaleSelf();
updateConfig(c => {
  c.password = hashPassword(a);
  if (self) c.access.tailscale = { port: DEFAULT_PORTS.tailscale, ...self };
});
const s = new Store(); s.removeAllLogins(); s.close(); // a new password signs out every device
console.log(`Saved in ${CONFIG_FILE}`);
if (self) console.log(`Tailscale is on: only ${self.user} will be let in, at ${self.url}`);
else if (!WAYS.some(w => before.access[w])) console.log('Next, choose how to connect: npm run access');
