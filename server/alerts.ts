import type { Chat } from '../shared/protocol.ts';
import type { AlertKind } from './chats.ts';

interface Client { visible: boolean; lastSeen: number }
/** A page that has been silent this long is treated as gone (phone locked, network lost). */
const SILENT = 25_000;
/** A page reload should not count as leaving. */
const GRACE = 5_000;
/** One reminder for a request that is still waiting. */
const REMIND = 30 * 60_000;

/** Decides whether an alert goes to Telegram: only while no page is visible on any device. */
export class Alerts {
  private clients = new Map<object, Client>();
  private lastSeen = 0;
  /** Requests already announced, with the time, and whether a reminder followed. */
  private sent = new Map<string, { at: number; reminded: boolean }>();
  private unseen: { kind: AlertKind; chat: Chat; at: number }[] = [];
  private timer: NodeJS.Timeout;
  private send: (kind: AlertKind, chat: Chat) => void;
  private waiting: () => { chat: Chat; permissionId: string }[];
  private now: () => number;
  private muted: () => boolean;
  private reminders: () => boolean;
  constructor(send: (kind: AlertKind, chat: Chat) => void, waiting: () => { chat: Chat; permissionId: string }[], now: () => number = Date.now, muted = () => false, reminders = () => true) {
    this.send = send; this.waiting = waiting; this.now = now; this.muted = muted; this.reminders = reminders;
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

  /** Nothing should be sent now: a page is on screen, one has only just closed, or alerts are muted. */
  quiet() { return this.anyVisible() || this.now() - this.lastSeen < GRACE || this.muted(); }

  raise(kind: AlertKind, chat: Chat, permissionId?: string) {
    if (this.muted()) return; // a request that is still waiting is announced by check() afterwards
    if (this.anyVisible()) { if (kind !== 'permission') this.unseen.push({ kind, chat, at: this.now() }); return; }
    if (permissionId) this.sent.set(permissionId, { at: this.now(), reminded: false });
    this.send(kind, chat);
  }
  check() {
    if (this.anyVisible()) { this.unseen = this.unseen.filter(u => this.now() - u.at < SILENT + 5_000); return; }
    if (this.now() - this.lastSeen < GRACE) return;
    if (this.muted()) { this.unseen = []; return; }
    // Raised while a page looked connected but had in fact stopped answering.
    for (const u of this.unseen.splice(0)) if (u.at > this.lastSeen) this.send(u.kind, u.chat);
    const waiting = this.waiting();
    for (const w of waiting) {
      const s = this.sent.get(w.permissionId);
      if (!s) { this.sent.set(w.permissionId, { at: this.now(), reminded: false }); this.send('permission', w.chat); }
      else if (!s.reminded && this.now() - s.at >= REMIND && this.reminders()) { s.reminded = true; this.send('reminder', w.chat); }
    }
    for (const id of this.sent.keys()) if (!waiting.some(w => w.permissionId === id)) this.sent.delete(id);
  }
  stop() { clearInterval(this.timer); }
}
