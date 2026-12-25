// Finds chats by what was said in them. The agents keep the chats; this holds a copy of the messages for searching.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { splitFiles, type Chat, type Item, type ProviderId, type SearchResult } from '../shared/protocol.ts';
import { DATA_DIR } from './config.ts';
import { errorText } from './util.ts';

const RETRY = 10 * 60_000, BUSY_EVERY = 60_000;
const ORDER: Record<ProviderId, number> = { claude: 0, codex: 0, agy: 1 }; // Antigravity takes seconds per chat

export class Search {
  private db: DatabaseSync;
  private todo: Chat[] = [];
  private working: Promise<void> | null = null;
  private tried = new Map<string, number>();
  private stopped = false;
  private list: () => Promise<{ chats: Chat[]; errors: Partial<Record<ProviderId, string>> }>;
  private history: (c: Chat) => Promise<Item[]>;
  constructor(list: Search['list'], history: Search['history'], file = path.join(DATA_DIR, 'search.db')) {
    this.list = list; this.history = history;
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') fs.chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS docs (chatId TEXT PRIMARY KEY, updatedAt INTEGER NOT NULL);
      CREATE VIRTUAL TABLE IF NOT EXISTS messages USING fts5(chatId UNINDEXED, itemId UNINDEXED, text, tokenize = 'unicode61 remove_diacritics 2');`);
  }
  /** Queues every chat that changed since it was last read. */
  async update() {
    const { chats, errors } = await this.list(), now = Date.now();
    const have = new Map(this.db.prepare('SELECT chatId, updatedAt FROM docs').all().map((r: any) => [r.chatId as string, r.updatedAt as number]));
    this.todo = chats.filter(c => {
      if (have.get(c.id) === c.updatedAt) return false;
      const busy = c.status === 'running' || c.status === 'waiting', tried = this.tried.get(c.id);
      return !tried || now - tried > (busy ? BUSY_EVERY : have.has(c.id) ? 0 : RETRY);
    }).sort((a, b) => ORDER[a.provider] - ORDER[b.provider] || b.updatedAt - a.updatedAt);
    const known = new Set(chats.map(c => c.id));
    for (const id of have.keys()) if (!known.has(id) && !errors[id.slice(0, id.indexOf(':')) as ProviderId]) this.drop(id);
    this.working ??= this.work().finally(() => { this.working = null; });
    return chats;
  }
  private drop(id: string) { this.db.prepare('DELETE FROM messages WHERE chatId=?').run(id); this.db.prepare('DELETE FROM docs WHERE chatId=?').run(id); }
  private async work() {
    for (let c; !this.stopped && (c = this.todo[0]); this.todo = this.todo.filter(x => x !== c)) {
      if (this.db.prepare('SELECT 1 FROM docs WHERE chatId=? AND updatedAt=?').get(c.id, c.updatedAt)) continue; // read while it was queued again
      this.tried.set(c.id, Date.now());
      let items: Item[];
      try { items = await this.history(c); } catch (e) { console.error(`Search could not read a chat: ${errorText(e)}`); continue; }
      if (this.stopped) return;
      const add = this.db.prepare('INSERT INTO messages (chatId,itemId,text) VALUES (?,?,?)');
      this.db.exec('BEGIN');
      try {
        this.drop(c.id);
        for (const i of items) if (i.kind === 'user' || i.kind === 'text') add.run(c.id, i.id, splitFiles(i.text).text);
        this.db.prepare('INSERT INTO docs VALUES (?,?)').run(c.id, c.updatedAt);
        this.db.exec('COMMIT');
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    }
  }
  async find(query: string): Promise<{ results: SearchResult[]; pending: number }> {
    const words = query.match(/[\p{L}\p{N}\p{M}_]+/gu);
    if (!words) return { results: [], pending: 0 };
    const chats = new Map((await this.update()).map(c => [c.id, c])), out = new Map<string, SearchResult>();
    const rows = this.db.prepare(`SELECT chatId, itemId, snippet(messages, 2, char(1), char(2), '…', 14) AS snippet FROM messages WHERE messages MATCH ? ORDER BY rank LIMIT 300`)
      .all(words.map(w => `"${w}"*`).join(' ')) as { chatId: string; itemId: string; snippet: string }[];
    for (const r of rows) { const chat = chats.get(r.chatId); if (chat && !out.has(r.chatId) && out.size < 30) out.set(r.chatId, { chat, itemId: r.itemId, snippet: r.snippet }); }
    return { results: [...out.values()], pending: this.todo.length };
  }
  /** For tests: waits until everything queued has been read. */
  idle() { return this.working ?? Promise.resolve(); }
  stop() { this.stopped = true; this.todo = []; this.db.close(); }
}
