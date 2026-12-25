import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Chat, ProviderId, Queued, SavedPrompt } from '../shared/protocol.ts';
import { DATA_DIR, type Way } from './config.ts';

/** Chats themselves stay in each CLI's own history. Messages copied for searching are in search.ts. */
export class Store {
  private db: DatabaseSync;
  constructor(file = path.join(DATA_DIR, 'index.db')) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') fs.chmodSync(file, 0o600);
    this.db.exec(`
      PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS chats (
        id TEXT PRIMARY KEY, provider TEXT NOT NULL, nativeId TEXT NOT NULL, title TEXT NOT NULL, cwd TEXT NOT NULL,
        kind TEXT NOT NULL, status TEXT NOT NULL, mode TEXT NOT NULL, model TEXT, effort TEXT, updatedAt INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS approvals (
        id INTEGER PRIMARY KEY, chatId TEXT NOT NULL, title TEXT NOT NULL, decision TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS queue (id INTEGER PRIMARY KEY AUTOINCREMENT, chatId TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prompts (id INTEGER PRIMARY KEY, title TEXT NOT NULL, text TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (at INTEGER NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS logins (tokenHash TEXT PRIMARY KEY, expiresAt INTEGER NOT NULL, way TEXT NOT NULL DEFAULT 'tailscale');`);
    // Databases from the first version have no `way`; every login then came through Tailscale.
    if (!this.db.prepare(`SELECT 1 FROM pragma_table_info('logins') WHERE name='way'`).get()) this.db.exec(`ALTER TABLE logins ADD COLUMN way TEXT NOT NULL DEFAULT 'tailscale'`);
  }
  /** Anything that was mid-turn when the server died can no longer be running. */
  markInterrupted() { return Number(this.db.prepare(`UPDATE chats SET status='interrupted' WHERE status IN ('running','waiting')`).run().changes); }
  save(c: Chat) {
    this.db.prepare(`INSERT INTO chats (id,provider,nativeId,title,cwd,kind,status,mode,model,effort,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,cwd=excluded.cwd,kind=excluded.kind,status=excluded.status,mode=excluded.mode,
      model=excluded.model,effort=excluded.effort,updatedAt=excluded.updatedAt`)
      .run(c.id, c.provider, c.nativeId, c.title, c.cwd, c.kind, c.status, c.mode, c.model, c.effort, c.updatedAt);
  }
  chats(): Chat[] { return this.db.prepare('SELECT * FROM chats').all().map(r => ({ ...r })) as unknown as Chat[]; }
  chat(id: string): Chat | undefined {
    const r = this.db.prepare('SELECT * FROM chats WHERE id=?').get(id);
    return r ? ({ ...r } as unknown as Chat) : undefined;
  }
  logApproval(chatId: string, title: string, decision: string) {
    this.db.prepare('INSERT INTO approvals (chatId,title,decision,at) VALUES (?,?,?,?)').run(chatId, title, decision, Date.now());
  }
  queue(chatId: string) { return this.db.prepare('SELECT id, text FROM queue WHERE chatId=? ORDER BY id').all(chatId).map(r => ({ ...r })) as unknown as Queued[]; }
  addQueued(chatId: string, text: string): Queued { return { id: Number(this.db.prepare('INSERT INTO queue (chatId,text) VALUES (?,?)').run(chatId, text).lastInsertRowid), text }; }
  removeQueued(id: number) { this.db.prepare('DELETE FROM queue WHERE id=?').run(id); }
  prompts() { return this.db.prepare('SELECT * FROM prompts ORDER BY title COLLATE NOCASE').all().map(r => ({ ...r })) as unknown as SavedPrompt[]; }
  savePrompt(p: { id?: number; title: string; text: string }) {
    if (p.id) this.db.prepare('UPDATE prompts SET title=?, text=? WHERE id=?').run(p.title, p.text, p.id);
    else this.db.prepare('INSERT INTO prompts (title,text) VALUES (?,?)').run(p.title, p.text);
  }
  removePrompt(id: number) { this.db.prepare('DELETE FROM prompts WHERE id=?').run(id); }
  logEvent(provider: ProviderId, kind: 'finished' | 'failed') { this.db.prepare('INSERT INTO events VALUES (?,?,?)').run(Date.now(), provider, kind); }
  counts(since: number) { return this.db.prepare('SELECT provider, kind, COUNT(*) AS n FROM events WHERE at>=? GROUP BY provider, kind').all(since) as unknown as { provider: ProviderId; kind: string; n: number }[]; }
  get(key: string) { return this.db.prepare('SELECT value FROM kv WHERE key=?').get(key)?.value as string | undefined; }
  set(key: string, value: string) { this.db.prepare('INSERT INTO kv VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, value); }
  addLogin(tokenHash: string, way: Way, expiresAt: number) {
    this.db.prepare('DELETE FROM logins WHERE expiresAt < ?').run(Date.now());
    this.db.prepare('INSERT INTO logins (tokenHash,way,expiresAt) VALUES (?,?,?)').run(tokenHash, way, expiresAt);
  }
  hasLogin(tokenHash: string, way: Way) { return !!this.db.prepare('SELECT 1 FROM logins WHERE tokenHash=? AND way=? AND expiresAt>?').get(tokenHash, way, Date.now()); }
  removeLogin(tokenHash: string) { this.db.prepare('DELETE FROM logins WHERE tokenHash=?').run(tokenHash); }
  removeAllLogins() { this.db.exec('DELETE FROM logins'); }
  close() { this.db.close(); }
}
export const chatId = (p: ProviderId, nativeId: string) => `${p}:${nativeId}`;
