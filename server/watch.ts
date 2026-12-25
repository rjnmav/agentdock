// Messages that no single chat causes: usage limits, the computer, restarts and the daily summary.
import type { ProviderId, Usage } from '../shared/protocol.ts';
import { PROVIDER_NAMES, PROVIDERS } from '../shared/protocol.ts';
import type { NotifySettings } from './config.ts';
import { resets } from './telegram.ts';

const LIMIT = 80, EVERY = 10 * 60_000, LATE = 30 * 60_000, DISK_FULL = 90, DISK_OK = 85;
interface Warned { resetsAt: number | null }
export interface WatchDeps {
  usage(): Promise<Usage[]>;
  diskUsed(): Promise<number>;
  /** True while a page is on screen or alerts are muted: nothing is sent, and what still matters is sent later. */
  quiet(): boolean;
  send(text: string): Promise<boolean>;
  settings(): NotifySettings;
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  counts(since: number): { provider: ProviderId; kind: string; n: number }[];
  now?(): number;
}
const day = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
export const midnight = (t: number) => new Date(t).setHours(0, 0, 0, 0);

/** "3 finished, 1 failed" for each agent that did something. */
export function countText(rows: { provider: ProviderId; kind: string; n: number }[]) {
  return PROVIDERS.flatMap(p => {
    const mine = rows.filter(r => r.provider === p);
    return mine.length ? [`${PROVIDER_NAMES[p]}: ${['finished', 'failed'].flatMap(k => { const r = mine.find(r => r.kind === k); return r ? [`${r.n} ${k}`] : []; }).join(', ')}`] : [];
  }).join('\n');
}

export class Watch {
  private d: WatchDeps;
  private timer?: NodeJS.Timeout;
  private checked = 0;
  private busy = false;
  private interrupted: number | null = null;
  constructor(d: WatchDeps) { this.d = d; }
  private now() { return this.d.now?.() ?? Date.now(); }
  start(interrupted: number) {
    const last = Number(this.d.get('restartNotice') ?? 0);
    if (last && this.now() - last > EVERY) this.interrupted = interrupted; // first ever start and crash loops stay quiet
    if (!last) this.d.set('restartNotice', String(this.now()));
    if (this.d.get('summary') === undefined && this.pastSummary()) this.d.set('summary', day(this.now()));
    // The first check waits, so that open pages can reconnect and count as visible.
    this.timer = setInterval(() => void this.tick().catch(e => console.error('Watch:', e)), 60_000); this.timer.unref();
  }
  stop() { clearInterval(this.timer); }
  private pastSummary() { const [h, m] = this.d.settings().summaryAt.split(':').map(Number), d = new Date(this.now()); return d.getHours() * 60 + d.getMinutes() >= h * 60 + m; }

  async tick() {
    if (this.busy || this.d.quiet()) return;
    this.busy = true;
    try {
      const s = this.d.settings();
      if (this.interrupted !== null) {
        const n = this.interrupted;
        if (!s.computer || await this.d.send(`🔄 AgentDock restarted${n ? `. ${n} agent${n > 1 ? 's were' : ' was'} interrupted and can be continued.` : ''}`)) { this.interrupted = null; this.d.set('restartNotice', String(this.now())); }
      }
      if (s.summary && this.pastSummary() && this.d.get('summary') !== day(this.now())) await this.summary();
      const warned = this.warned(), justReset = Object.values(warned).some(w => w.resetsAt && w.resetsAt < this.now() && w.resetsAt > this.checked);
      if (this.now() - this.checked < EVERY && !justReset) return;
      this.checked = this.now();
      if (s.computer) await this.disk();
      if (s.limits) await this.limits();
    } finally { this.busy = false; }
  }
  private warned(): Record<string, Warned> { return JSON.parse(this.d.get('limits') ?? '{}'); }

  private async limits() {
    const warned = this.warned(), lines: string[] = [], now = this.now();
    for (const u of await this.d.usage()) for (const w of u.windows) {
      const key = `${u.provider}|${w.label}`, old = warned[key], high = w.usedPercent >= LIMIT, name = `${PROVIDER_NAMES[u.provider]} (${w.label})`;
      if (old && old.resetsAt && now < old.resetsAt) continue;
      if (high && (!old || old.resetsAt)) { warned[key] = { resetsAt: w.resetsAt }; lines.push(`${w.usedPercent >= 90 ? '🔴' : '🟡'} ${name}: ${Math.round(w.usedPercent)}% used${w.resetsAt ? `, ${resets(w.resetsAt, now)}` : ''}`); }
      else if (old && !high) { delete warned[key]; if (old.resetsAt && now - old.resetsAt < LATE) lines.push(`🟢 ${name}: the limit has reset`); }
    }
    if (!lines.length || await this.d.send(lines.join('\n'))) this.d.set('limits', JSON.stringify(warned));
  }
  private async disk() {
    const used = await this.d.diskUsed(), told = this.d.get('disk') === '1';
    if (used >= DISK_FULL && !told) { if (await this.d.send(`💽 Your computer's disk is ${Math.round(used)}% full`)) this.d.set('disk', '1'); }
    else if (used < DISK_OK && told) this.d.set('disk', '');
  }
  private async summary() {
    const now = this.now(), done = countText(this.d.counts(midnight(now)));
    const left = (await this.d.usage()).filter(u => u.windows.length).map(u => `${PROVIDER_NAMES[u.provider]}: ${u.windows.map(w => `${Math.max(0, 100 - Math.round(w.usedPercent))}% (${w.label})`).join(', ')}`).join('\n');
    if (await this.d.send(`📋 Today\n${done || 'No agent finished anything.'}${left ? `\n\nLimits left\n${left}` : ''}`)) this.d.set('summary', day(now));
  }
}
