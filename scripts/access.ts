// Turns the ways to reach the page on and off. Run `npm run access` to see them.
import { execFileSync } from 'node:child_process';
import QRCode from 'qrcode';
import { alertUrl, DEFAULT_PORTS, readConfig, updateConfig, WAYS, type Way } from '../server/config.ts';
import { Store } from '../server/db.ts';
import { matchCode, newSecret, otpUri } from '../server/totp.ts';
import { command, RELEASE } from '../server/version.ts';
import { ask, fail } from './prompt.ts';

export function tailscaleSelf() {
  let ts: any;
  try { ts = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })); } catch { return null; }
  const user = ts.User?.[ts.Self?.UserID]?.LoginName, name = ts.Self?.DNSName?.replace(/\.$/, '');
  return user && name ? { user, url: `https://${name}` } : null;
}
export function domainUrl(input: string) {
  let u: URL;
  try { u = new URL(input.includes('://') ? input : `https://${input}`); } catch { return null; }
  return u.protocol === 'https:' && u.pathname === '/' && !u.search && !u.hash && !u.username ? u.origin : null;
}

const row = (args: string, what: string) => `  ${command('access', args).padEnd(52)} ${what}`;
const HELP = [
  row('', 'show the ways to connect'),
  row('tailscale on | off', 'your own Tailscale devices'),
  row('domain agents.example.com | off', 'your own domain, through a proxy or tunnel'),
  row('domain new-code', 'replace the authenticator code'),
  row('local on | off', 'this computer, or an SSH tunnel to it'),
  row('alerts tailscale | domain | local', 'which address Telegram links open'),
  '\nGuide: https://github.com/rjnmav/agentdock/blob/main/docs/access.md',
].join('\n');

async function authenticator() {
  const secret = newSecret();
  console.log('\nScan this with an authenticator app (Google Authenticator, Aegis, 1Password and so on):\n');
  console.log(await QRCode.toString(otpUri(secret, 'owner'), { type: 'terminal', small: true }));
  console.log(`Or type this key: ${secret.match(/.{1,4}/g)!.join(' ')}\n`);
  for (let i = 0; i < 3; i++) if (matchCode(secret, await ask('Code shown in the app: ')) !== null) return secret;
  fail('That code does not match. Check the clock on both devices. Nothing was changed.');
}
function signOut() { const s = new Store(); s.removeAllLogins(); s.close(); }

export async function access([way, value]: string[]) {
  const before = readConfig();
  if (!way) {
    for (const w of WAYS) { const a = before.access[w]; console.log(`${w.padEnd(10)} ${a ? `on   ${a.url}  (port ${a.port} on this computer)` : 'off'}`); }
    console.log(`\nTelegram links open: ${alertUrl(before) || 'nothing yet'}\n\n${HELP}`);
    return;
  }
  if (way === 'alerts') {
    if (!WAYS.includes(value as Way) || !before.access[value as Way]) fail(`Choose one that is on: ${WAYS.filter(w => before.access[w]).join(', ') || 'none yet'}`);
    updateConfig(c => { c.alertLinks = value as Way; }); console.log(`Telegram links now open ${before.access[value as Way]!.url}`);
    return;
  }
  if (!WAYS.includes(way as Way) || !value) fail(HELP);
  const w = way as Way, port = before.access[w]?.port ?? DEFAULT_PORTS[w];
  if (value === 'off') updateConfig(c => { delete c.access[w]; });
  else if (w === 'tailscale' && value === 'on') {
    const self = tailscaleSelf() ?? fail('Tailscale is not running here, or you are not signed in to it.');
    updateConfig(c => { c.access.tailscale = { port, ...self }; });
    console.log(`On at ${self.url}\nIf you have not done it yet, run: tailscale serve --bg ${port}`);
  } else if (w === 'local' && value === 'on') {
    updateConfig(c => { c.access.local = { port, url: `http://localhost:${port}` }; });
    console.log(`On at http://localhost:${port}`);
  } else if (w === 'domain' && value !== 'on') {
    if (!before.password) fail(`Set a password first: ${command('setup')}`);
    const renew = value === 'new-code', url = renew ? before.access.domain?.url : domainUrl(value);
    if (!url) fail(renew ? 'Turn the domain on first.' : 'Give an address such as agents.example.com. It must use HTTPS and have no path.');
    const totp = renew || !before.totp ? await authenticator() : before.totp;
    updateConfig(c => { c.access.domain = { port, url }; c.totp = totp; });
    if (renew) signOut();
    console.log(`\nOn at ${url}\nPoint your proxy or tunnel at http://127.0.0.1:${port} (see docs/access.md).`);
  } else fail(HELP);
  console.log(`To apply it: ${RELEASE ? 'agentdock restart' : 'systemctl --user restart agentdock'} (this interrupts agents that are working)`);
}
