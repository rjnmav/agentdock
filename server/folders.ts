import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UserError } from './chats.ts';

/** Folder picker: browses the home folder and below. */
export async function browse(dir?: string) {
  const home = os.homedir();
  const full = await fs.realpath(path.resolve(dir || home)).catch(() => { throw new UserError('That folder does not exist', 404); });
  if (full !== home && !full.startsWith(home + path.sep)) throw new UserError('Only folders inside your home folder can be picked', 403);
  const entries = await fs.readdir(full, { withFileTypes: true }).catch(() => { throw new UserError('That folder cannot be opened', 403); });
  const folders = entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name).sort((a, b) => a.localeCompare(b));
  return { path: full, home, parent: full === home ? null : path.dirname(full), folders };
}

/** Is one of the three CLIs running in this folder outside this server (for example in a terminal)? */
export async function terminalAgents(cwd: string): Promise<string[]> {
  const found = new Set<string>();
  const pids = (await fs.readdir('/proc').catch(() => [] as string[])).filter(p => /^\d+$/.test(p));
  const parent = new Map<string, string>(), here: { pid: string; name: string }[] = [];
  await Promise.all(pids.map(async pid => {
    try {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
      const name = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'));
      parent.set(pid, stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]);
      if (['claude', 'codex', 'agy'].includes(name) && await fs.readlink(`/proc/${pid}/cwd`) === cwd) here.push({ pid, name });
    } catch { /* gone, or not ours */ }
  }));
  for (const { pid, name } of here) {
    let p: string | undefined = pid;
    while (p && p !== '0' && p !== String(process.pid)) p = parent.get(p);
    if (p !== String(process.pid)) found.add(name);
  }
  return [...found];
}
