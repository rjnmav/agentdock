import type { Chat } from '../shared/protocol.ts';
import type { AlertKind } from './chats.ts';

interface Client { visible: boolean; lastSeen: number }
/** A page that has been silent this long is treated as gone (phone locked, network lost). */
const SILENT = 25_000;
/** A page reload should not count as leaving. */
const GRACE = 5_000;

/** Decides whether an alert goes to Telegram: only while no page is visible on any device. */
export class Alerts {
  private clients = new Map<object, Client>();
  private lastSeen = 0;
  private sent = new Set<string>();
  private unseen: { kind: AlertKind; chat: Chat; at: number }[] = [];
  private timer: NodeJS.Timeout;
  private send: (kind: AlertKind, chat: Chat) => void;
  private waiting: () => { chat: Chat; permissionId: string }[];
  private now: () => number;
  constructor(send: (kind: AlertKind, chat: Chat) => void, waiting: () => { chat: Chat; permissionId: string }[], now: () => number = Date.now) {
    this.send = send; this.waiting = waiting; this.now = now;
    this.timer = setInterval(() => this.check(), 2_000); this.timer.unref();
  }
  seen(client: object, visible: boolean) {
    const was = this.clients.get(client);
    this.clients.set(client, { visible, lastSeen: this.now() });
    if (visible || was?.visible) this.lastSeen = this.now();
    if (visible) this.sent.clear();
  }
  gone(client: object) { this.clients.delete(client); }
  anyVisible() { return [...this.clients.values()].some(c => c.visible && this.now() - c.lastSeen < SILENT); }

  raise(kind: AlertKind, chat: Chat, permissionId?: string) {
    if (this.anyVisible()) { if (kind !== 'permission') this.unseen.push({ kind, chat, at: this.now() }); return; }
    if (permissionId) this.sent.add(permissionId);
    this.send(kind, chat);
  }
  check() {
    if (this.anyVisible()) { this.unseen = this.unseen.filter(u => this.now() - u.at < SILENT + 5_000); return; }
    if (this.now() - this.lastSeen < GRACE) return;
    // Raised while a page looked connected but had in fact stopped answering.
    for (const u of this.unseen.splice(0)) if (u.at > this.lastSeen) this.send(u.kind, u.chat);
    for (const w of this.waiting()) if (!this.sent.has(w.permissionId)) { this.sent.add(w.permissionId); this.send('permission', w.chat); }
  }
  stop() { clearInterval(this.timer); }
}
