import readline from 'node:readline';
import { Writable } from 'node:stream';

/** Asks in the terminal; hidden answers are not shown while typing. */
export function ask(question: string, hidden = false): Promise<string> {
  return new Promise(resolve => {
    process.stdout.write(question);
    const rl = readline.createInterface({ input: process.stdin, output: hidden ? new Writable({ write(_c, _e, cb) { cb(); } }) : process.stdout, terminal: hidden });
    rl.question('', a => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a.trim()); });
  });
}
export function fail(message: string): never { console.error(message); process.exit(1); }
