import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Answers, Chat, ChatKind, ChatStatus, Item, Permission, ProviderId, ServerEvent } from '../shared/protocol.ts';
import { PROVIDER_NAMES, splitFiles, type Queued } from '../shared/protocol.ts';
import type { Adapter, LiveSession, NativeSession, Sink } from './adapters/types.ts';
import { GENERAL_DIR } from './config.ts';
import { chatId, type Store } from './db.ts';
import { pictures } from './uploads.ts';
import { errorText, firstLine } from './util.ts';

export type AlertKind = 'permission' | 'reminder' | 'finished' | 'failed';
interface Live { queue: Queued[]; /** When the present status began. */ since: number; chat: Chat; items: Map<string, Item>; permissions: Map<string, Permission>; session?: LiveSession; idle?: NodeJS.Timeout }
export class UserError extends Error { status: number; constructor(message: string, status = 400) { super(message); this.status = status; } }

const IDLE_CLOSE = 10 * 60_000;
const LIST_TTL = 5_000;
const MAX_QUEUE = 20;
const busy = (l: Live) => l.chat.status === 'running' || l.chat.status === 'waiting';

export class Chats {
  /** How many agents were working when the server last went down. */
  readonly interrupted: number;
  private down = false;
  private live = new Map<string, Live>();
  private lists = new Map<ProviderId, { at: number; sessions: NativeSession[]; error?: string; loading?: Promise<void> }>();
  private adapters: Record<ProviderId, Adapter>;
  private store: Store;
  private emit: (e: ServerEvent) => void;
  private alert: (kind: AlertKind, chat: Chat, permissionId?: string) => void;
  constructor(adapters: Record<ProviderId, Adapter>, store: Store, emit: (e: ServerEvent) => void, alert: (kind: AlertKind, chat: Chat, permissionId?: string) => void) {
    this.adapters = adapters; this.store = store; this.emit = emit; this.alert = alert;
    this.interrupted = store.markInterrupted();
  }

  // ---- listing
  private async refresh(p: ProviderId) {
    const entry = this.lists.get(p) ?? { at: 0, sessions: [] as NativeSession[] };
    this.lists.set(p, entry);
    if (this.adapters[p].installed?.() === false) { entry.sessions = []; entry.error = undefined; return entry; }
    if (Date.now() - entry.at < LIST_TTL) return entry;
    entry.loading ??= this.adapters[p].list().then(
      s => { entry.sessions = s; entry.error = undefined; }, e => { entry.error = errorText(e); },
    ).finally(() => { entry.at = Date.now(); entry.loading = undefined; });
    await entry.loading;
    return entry;
  }
  private fromNative(p: ProviderId, s: NativeSession): Chat {
    return { id: chatId(p, s.nativeId), provider: p, nativeId: s.nativeId, title: s.title, cwd: s.cwd, updatedAt: s.updatedAt, status: 'idle',
      kind: s.cwd.startsWith(GENERAL_DIR + path.sep) ? 'general' : 'project', mode: this.defaultMode(p), model: null, effort: null, ...(s.origin ? { origin: s.origin } : {}) };
  }
  private defaultMode(p: ProviderId) { return { claude: 'manual', codex: 'ask', agy: 'default' }[p]; }

  async list() {
    const ids = Object.keys(this.adapters) as ProviderId[];
    const entries = await Promise.all(ids.map(p => this.refresh(p)));
    const all = new Map<string, Chat>(), errors: Partial<Record<ProviderId, string>> = {};
    ids.forEach((p, i) => {
      if (entries[i].error) errors[p] = entries[i].error;
      for (const s of entries[i].sessions) { const c = this.fromNative(p, s); all.set(c.id, c); }
    });
    for (const c of this.store.chats()) {
      const native = all.get(c.id);
      all.set(c.id, native ? { ...c, title: native.title, updatedAt: Math.max(c.updatedAt, native.updatedAt), origin: native.origin } : c);
    }
    for (const l of this.live.values()) all.set(l.chat.id, { ...(all.get(l.chat.id) ?? l.chat), status: l.chat.status, mode: l.chat.mode, origin: l.chat.origin });
    return { chats: [...all.values()].sort((a, b) => b.updatedAt - a.updatedAt), errors };
  }

  private async load(id: string): Promise<Live> {
    const have = this.live.get(id);
    if (have) return have;
    let chat = this.store.chat(id);
    if (!chat) {
      const p = id.slice(0, id.indexOf(':')) as ProviderId;
      if (!this.adapters[p]) throw new UserError('Unknown chat', 404);
      const s = (await this.refresh(p)).sessions.find(s => chatId(p, s.nativeId) === id);
      if (!s) throw new UserError('This chat was not found', 404);
      chat = this.fromNative(p, s);
    }
    const again = this.live.get(id); // another request may have loaded it meanwhile
    if (again) return again;
    const live: Live = { chat, items: new Map(), permissions: new Map(), queue: this.store.queue(id), since: Date.now() };
    this.live.set(id, live);
    return live;
  }

  async snapshot(id: string): Promise<Extract<ServerEvent, { type: 'snapshot' }>> {
    const l = await this.load(id);
    if (!l.session) l.chat.origin = this.adapters[l.chat.provider].origin?.(l.chat.nativeId);
    // With no open session, re-read the CLI's own history: it may have been continued in a terminal.
    if (!l.session && l.chat.status !== 'running') {
      const items = await this.adapters[l.chat.provider].history(l.chat.nativeId, l.chat.cwd);
      if (!l.session && (items.length || !l.items.size)) l.items = new Map(items.map(i => [i.id, i]));
    }
    return { type: 'snapshot', chat: { ...l.chat }, items: [...l.items.values()], permissions: [...l.permissions.values()], queue: [...l.queue] };
  }
  /** Messages only, for the search index; does not open the chat. */
  history(c: Chat): Promise<Item[]> {
    const l = this.live.get(c.id);
    if (l?.session && l.items.size) return Promise.resolve([...l.items.values()]); // never read a chat twice at once
    return this.adapters[c.provider].history(c.nativeId, c.cwd);
  }
  async folder(id: string) { const { chat } = await this.load(id); if (chat.kind === 'general') throw new UserError('A general chat has no project folder'); return chat.cwd; }

  // ---- state
  private update(l: Live, change: Partial<Chat>, touch = true) {
    if (change.status && change.status !== l.chat.status) l.since = Date.now();
    Object.assign(l.chat, change, touch ? { updatedAt: Date.now() } : {});
    this.store.save(l.chat);
    this.emit({ type: 'chat', chat: { ...l.chat } });
  }
  private put(l: Live, item: Item) { l.items.set(item.id, item); this.emit({ type: 'item', chatId: l.chat.id, item }); }
  private notice(l: Live, text: string) { this.put(l, { id: `notice-${crypto.randomUUID()}`, kind: 'notice', text }); }
  private armIdle(l: Live) {
    clearTimeout(l.idle);
    l.idle = setTimeout(() => { if (l.chat.status !== 'running' && l.chat.status !== 'waiting') this.closeSession(l); }, IDLE_CLOSE);
    l.idle.unref();
  }
  private closeSession(l: Live) { const s = l.session; l.session = undefined; clearTimeout(l.idle); s?.close(); }
  private queueChanged(l: Live) { this.emit({ type: 'queue', chatId: l.chat.id, queue: [...l.queue] }); }
  private takeQueued(l: Live, id?: number) {
    const i = id === undefined ? 0 : l.queue.findIndex(q => q.id === id), [q] = i < 0 ? [] : l.queue.splice(i, 1);
    if (q) { this.store.removeQueued(q.id); this.queueChanged(l); }
    return q;
  }
  /** Counts the result for the daily summary and raises an alert. */
  private ended(l: Live, kind: 'finished' | 'failed') { this.store.logEvent(l.chat.provider, kind); this.alert(kind, { ...l.chat }); }
  private dropPermissions(l: Live) { for (const id of l.permissions.keys()) this.emit({ type: 'permissionGone', chatId: l.chat.id, id }); l.permissions.clear(); }

  private sink(get: () => Live | undefined, session: () => LiveSession | undefined): Sink {
    const when = (f: (l: Live) => void) => { const l = get(); if (l) f(l); };
    return {
      item: item => when(l => this.put(l, item)),
      delta: (itemId, kind, text) => when(l => {
        const old = l.items.get(itemId);
        l.items.set(itemId, { id: itemId, kind, text: (old && 'text' in old ? old.text : '') + text });
        this.emit({ type: 'delta', chatId: l.chat.id, itemId, kind, text });
      }),
      permission: p => when(l => {
        l.permissions.set(p.id, p);
        this.update(l, { status: 'waiting' });
        this.emit({ type: 'permission', chatId: l.chat.id, permission: p });
        this.alert('permission', { ...l.chat }, p.id);
      }),
      permissionGone: id => when(l => {
        if (!l.permissions.delete(id)) return;
        this.emit({ type: 'permissionGone', chatId: l.chat.id, id });
        if (!l.permissions.size && l.chat.status === 'waiting') this.update(l, { status: 'running' });
      }),
      active: () => when(l => { if (l.chat.status !== 'running' && l.chat.status !== 'waiting') { clearTimeout(l.idle); this.update(l, { status: 'running' }); } }),
      turnDone: r => when(l => {
        this.dropPermissions(l);
        // The next queued message follows a success. After a stop or a failure the queue waits for the user.
        const next = r.ok && !r.stopped && l.session ? this.takeQueued(l) : undefined;
        if (next) { this.store.logEvent(l.chat.provider, 'finished'); this.send(l, next.text); return; }
        if (r.stopped) this.notice(l, 'You stopped this.');
        else if (!r.ok) this.notice(l, r.error ?? 'The agent stopped with an error.');
        this.update(l, { status: r.ok || r.stopped ? 'idle' : 'failed' });
        this.armIdle(l);
        if (!r.stopped) this.ended(l, r.ok ? 'finished' : 'failed');
      }),
      mode: mode => when(l => { if (mode !== l.chat.mode) this.update(l, { mode }, false); }),
      closed: reason => when(l => {
        if (this.down) return; // stays marked as running, so the next start reports it as interrupted
        if (l.session && l.session !== session()) return; // an older process going away
        l.session = undefined;
        if (!busy(l)) return;
        this.dropPermissions(l);
        this.notice(l, `${PROVIDER_NAMES[l.chat.provider]} stopped unexpectedly. Send a message to continue.${reason ? `\n${reason}` : ''}`);
        this.update(l, { status: 'interrupted' });
        this.ended(l, 'failed');
      }),
    };
  }

  private send(l: Live, text: string) {
    this.put(l, { id: `user-${crypto.randomUUID()}`, kind: 'user', text });
    this.update(l, { status: 'running' });
    clearTimeout(l.idle);
    const s = l.session!;
    Promise.resolve().then(() => s.prompt(text, pictures(splitFiles(text).files))).catch(e => {
      if (l.session !== s || l.chat.status !== 'running') return;
      this.notice(l, errorText(e)); this.update(l, { status: 'failed' }); this.ended(l, 'failed');
    });
  }

  // ---- actions
  async create(o: { provider: ProviderId; kind: ChatKind; cwd?: string; homeConfirmed?: boolean; model?: string | null; effort?: string | null; mode?: string; text: string }) {
    const adapter = this.adapters[o.provider];
    if (!adapter) throw new UserError('Unknown provider');
    if (adapter.installed?.() === false) throw new UserError(`${PROVIDER_NAMES[o.provider]} is not installed on this computer`);
    if (!o.text?.trim()) throw new UserError('Write a message first');
    let cwd: string;
    if (o.kind === 'general') {
      cwd = path.join(GENERAL_DIR, `${new Date().toISOString().slice(0, 10)}-${crypto.randomBytes(4).toString('hex')}`);
      fs.mkdirSync(cwd, { recursive: true, mode: 0o700 });
    } else {
      cwd = o.cwd ? path.resolve(o.cwd) : os.homedir();
      if (cwd === os.homedir() && !o.homeConfirmed) throw new UserError('Confirm that this should open in your home folder', 409);
      if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new UserError(`Not a folder: ${cwd}`);
    }
    const mode = o.mode ?? this.defaultMode(o.provider), model = o.model ?? null, effort = o.effort ?? null;
    let live: Live | undefined, session: LiveSession | undefined;
    session = await adapter.open({ cwd, mode, model, effort }, this.sink(() => live, () => session));
    live = { items: new Map(), permissions: new Map(), queue: [], since: Date.now(), session, chat: { id: chatId(o.provider, session.nativeId), provider: o.provider, nativeId: session.nativeId,
      title: firstLine(splitFiles(o.text).text), cwd, kind: o.kind, status: 'running', mode, model, effort, updatedAt: Date.now() } };
    this.live.set(live.chat.id, live);
    this.send(live, o.text);
    return { ...live.chat };
  }

  async prompt(id: string, text: string) {
    if (!text?.trim()) throw new UserError('Write a message first');
    const l = await this.load(id);
    const before: ChatStatus = l.chat.status;
    if (busy(l)) {
      if (l.queue.length >= MAX_QUEUE) throw new UserError(`Up to ${MAX_QUEUE} messages can wait`, 409);
      l.queue.push(this.store.addQueued(id, text)); this.queueChanged(l);
      return;
    }
    if (!l.session) {
      l.chat.status = 'running'; // claims the chat while the session opens
      try {
        if (!l.items.size) l.items = new Map((await this.adapters[l.chat.provider].history(l.chat.nativeId, l.chat.cwd)).map(i => [i.id, i]));
        let session: LiveSession | undefined;
        session = await this.adapters[l.chat.provider].open({ nativeId: l.chat.nativeId, cwd: l.chat.cwd, mode: l.chat.mode, model: l.chat.model, effort: l.chat.effort }, this.sink(() => l, () => session));
        l.session = session;
        l.chat.origin = undefined; // an app chat has now been cloned
      } catch (e) { l.chat.status = before; throw e; }
    }
    this.send(l, text);
  }

  async unqueue(id: string, queued: number) { if (!this.takeQueued(await this.load(id), queued)) throw new UserError('That message has already been sent or removed', 409); }
  /** Carries on with a queue that was held after a stop, a failure or a restart. */
  async resumeQueue(id: string) {
    const l = await this.load(id), q = l.queue[0];
    if (!q || busy(l)) return;
    await this.prompt(id, q.text);
    this.takeQueued(l, q.id);
  }

  async answer(id: string, permissionId: string, optionId: string, answers?: Answers) {
    const l = await this.load(id), p = l.permissions.get(permissionId), option = p?.options.find(o => o.id === optionId);
    if (!p || !l.session) throw new UserError('This request is no longer waiting', 409);
    if (!option) throw new UserError('Unknown answer');
    l.permissions.delete(permissionId);
    this.store.logApproval(id, p.title, optionId);
    l.session.answer(permissionId, optionId, answers);
    this.emit({ type: 'permissionGone', chatId: id, id: permissionId });
    if (!l.permissions.size) this.update(l, { status: 'running' });
  }

  async stop(id: string) { const l = await this.load(id); if (l.session && (l.chat.status === 'running' || l.chat.status === 'waiting')) l.session.interrupt(); }

  async configure(id: string, change: Partial<Pick<Chat, 'mode' | 'model' | 'effort'>>) {
    const l = await this.load(id);
    if (l.session && !(await l.session.configure(change))) {
      if (l.chat.status === 'running' || l.chat.status === 'waiting') throw new UserError('Wait for the agent to finish, or stop it, before changing this', 409);
      this.closeSession(l); // the next message reopens it with the new setting
    }
    this.update(l, change, false);
  }

  /** Other agents already working in this folder, so the page can warn about clashing edits. */
  sharing(cwd: string, except?: string) {
    return [...this.live.values()].filter(l => l.chat.id !== except && l.chat.cwd === cwd && (l.chat.status === 'running' || l.chat.status === 'waiting')).map(l => ({ id: l.chat.id, provider: l.chat.provider, title: l.chat.title }));
  }
  /** Agents at work now, for Telegram's /status and /stop. */
  active() { return [...this.live.values()].filter(busy).map(l => ({ id: l.chat.id, provider: l.chat.provider, waiting: l.chat.status === 'waiting', since: l.since })).sort((a, b) => a.since - b.since); }
  waiting() { return [...this.live.values()].flatMap(l => [...l.permissions.keys()].map(permissionId => ({ chat: { ...l.chat }, permissionId }))); }
  shutdown() { this.down = true; for (const l of this.live.values()) l.session?.close(); for (const a of Object.values(this.adapters)) a.shutdown(); }
}
