// Asks for the password without showing it, and records your Tailscale name and address.
import { execFileSync } from 'node:child_process';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { hashPassword } from '../server/auth.ts';
import { CONFIG_FILE, updateConfig } from '../server/config.ts';
import { Store } from '../server/db.ts';

const ts = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8' }));
const allowedUser = ts.User[ts.Self.UserID].LoginName, publicUrl = `https://${ts.Self.DNSName.replace(/\.$/, '')}`;
const pre = updateConfig(c => { c.allowedUser = allowedUser; c.publicUrl = publicUrl; });
console.log(`Only ${allowedUser} will be allowed in, at ${publicUrl}`);
if (process.argv.includes('--no-password')) process.exit(0);
const rl = readline.createInterface({ input: process.stdin, output: new Writable({ write(_c, _e, cb) { cb(); } }), terminal: true });
const ask = (q: string) => new Promise<string>(r => { process.stdout.write(q); rl.question('', a => { process.stdout.write('\n'); r(a); }); });
const a = await ask(pre.password ? 'New password (at least 10 characters): ' : 'Choose a password (at least 10 characters): ');
if (a.length < 10) { console.error('Too short. Nothing was changed.'); process.exit(1); }
if (a !== await ask('Type it again: ')) { console.error('They do not match. Nothing was changed.'); process.exit(1); }
rl.close();
updateConfig(c => { c.password = hashPassword(a); });
const s = new Store(); s.removeAllLogins(); s.close(); // a new password signs out every device
console.log(`Saved in ${CONFIG_FILE}`);
