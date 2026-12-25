// Chats started in the Antigravity desktop app. Its files are only ever opened read-only, because the app may be running.
// Like the CLI's own "Import this conversation?", continuing one here works on a clone.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from '../config.ts';
import { firstLine } from '../util.ts';
import type { NativeSession } from './types.ts';

const isId = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);

export class AppChats {
  private gemini: string;
  private temp: string;
  constructor(gemini = path.join(os.homedir(), '.gemini'), temp = path.join(DATA_DIR, 'tmp')) { this.gemini = gemini; this.temp = temp; }
  private appFile(id: string) { return path.join(this.gemini, 'antigravity/conversations', `${id}.db`); }
  private cliFile(id: string, root = this.gemini) { return path.join(root, 'antigravity-cli/conversations', `${id}.db`); }

  /** True while the chat exists only in the app, so nothing has been cloned yet. */
  onlyInApp(id: string) { return isId(id) && !fs.existsSync(this.cliFile(id)) && fs.existsSync(this.appFile(id)); }

  list(): NativeSession[] {
    const file = path.join(this.gemini, 'antigravity/conversation_summaries.db');
    if (!fs.existsSync(file)) return [];
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 2000');
      const rows = db.prepare(`SELECT conversation_id id, title, preview, last_modified_time at, workspace_uris uris FROM conversation_summaries WHERE nesting_depth = 0 AND killed = 0`).all() as Record<string, string>[];
      return rows.filter(r => this.onlyInApp(r.id)).map(r => {
        let cwd = os.homedir();
        try { cwd = fileURLToPath(JSON.parse(r.uris)[0]); } catch { /* no folder: the app's own default project */ }
        return { nativeId: r.id, title: firstLine(r.title || r.preview || 'Untitled'), cwd, updatedAt: Date.parse(r.at.replace(' ', 'T').replace(/(\.\d{3})\d*/, '$1')) || 0, origin: 'app' as const };
      });
    } finally { db.close(); }
  }

  /** Clones one chat; an existing clone is never overwritten. Returns whether a new one was made. */
  private async clone(id: string, dest: string) {
    await fsp.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
    const part = `${dest}.${process.pid}.part`;
    const db = new DatabaseSync(this.appFile(id), { readOnly: true });
    try { await backup(db, part); } finally { db.close(); }
    try { await fsp.chmod(part, 0o600); await fsp.link(part, dest); return true; }
    catch (e: any) { if (e.code === 'EEXIST') return false; throw e; }
    finally { await fsp.rm(part, { force: true }); }
  }
  /** Clone into the CLI's history so it can be continued. The returned function undoes it. */
  async import(id: string) {
    const made = await this.clone(id, this.cliFile(id));
    return async () => { if (made) for (const x of ['', '-wal', '-shm']) await fsp.rm(this.cliFile(id) + x, { force: true }); };
  }
  /** Lets `use` read a throwaway clone, so that only looking at a chat imports nothing. */
  async preview<T>(id: string, use: (geminiDir: string) => Promise<T>): Promise<T> {
    await fsp.mkdir(this.temp, { recursive: true, mode: 0o700 });
    const dir = await fsp.mkdtemp(path.join(this.temp, 'view-'));
    try { await this.clone(id, this.cliFile(id, dir)); return await use(dir); }
    finally { await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); }
  }
}
