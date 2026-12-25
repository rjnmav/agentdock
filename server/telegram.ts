import crypto from 'node:crypto';
import fs from 'node:fs';
import { PROVIDER_NAMES, type Chat, type ProviderId, type Usage } from '../shared/protocol.ts';
import type { AlertKind } from './chats.ts';
import { alertUrl, CONFIG_FILE, notifySettings, readConfig, updateConfig } from './config.ts';

/** Only the agent's name and what happened: details stay on the page. */
export function alertText(kind: AlertKind, chat: Pick<Chat, 'provider'>) {
  const name = PROVIDER_NAMES[chat.provider];
  return { permission: `${name} needs your permission`, reminder: `${name} is still waiting for your permission`, finished: `${name} finished`, failed: `${name} failed` }[kind];
}
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const bar = (pct: number) => { const n = pct <= 0 ? 0 : Math.max(1, Math.min(10, Math.round(pct / 10))); return '█'.repeat(n) + '░'.repeat(10 - n); };
export function resets(at: number, now: number) {
  const mins = Math.max(0, Math.round((at - now) / 60_000)), d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60;
  if (!mins) return 'resets now';
  const left = d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
  const time = new Date(at).toLocaleString('en-GB', { ...(mins >= 1440 || new Date(at).getDate() !== new Date(now).getDate() ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
  return `resets in ${left} (${time.replace(',', '')})`;
}
/** Telegram HTML: a coloured dot for the state, then one bar per limit. */
export function usageText(all: Usage[], now = Date.now()) {
  if (!all.length) return 'No agents are installed on this computer.';
  return '<b>Usage limits</b> (how much is used)\n\n' + all.map(u => {
    const top = Math.max(0, ...u.windows.map(w => w.usedPercent)), dot = !u.windows.length ? '⚪' : top >= 90 ? '🔴' : top >= 75 ? '🟡' : '🟢';
    const head = `${dot} <b>${PROVIDER_NAMES[u.provider]}</b>${u.plan ? ` · ${html(u.plan[0].toUpperCase() + u.plan.slice(1))}` : ''}`;
    if (!u.windows.length) return `${head}\nNot available: ${html(u.error ?? 'no data')}`;
    const width = Math.max(...u.windows.map(w => w.label.length));
    return head + u.windows.map(w => `\n<code>${html(w.label.padEnd(width))} ${bar(w.usedPercent)} ${String(Math.round(w.usedPercent)).padStart(3)}%</code>${w.resetsAt ? `\n<i>${resets(w.resetsAt, now)}</i>` : ''}`).join('');
  }).join('\n\n');
}

const span = (ms: number) => { const m = Math.floor(ms / 60_000); return m < 1 ? 'just now' : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${Math.floor(m / 1440)} d`; };
export const clock = (t: number, now = Date.now()) => new Date(t).toLocaleString('en-GB', { ...(new Date(t).toDateString() !== new Date(now).toDateString() ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' }).replace(',', '');
/** "30m", "2h" or "1d", up to a week. */
export function parseSpan(s: string) { const m = s.match(/^(\d{1,4})(m|h|d)$/i), ms = m ? Number(m[1]) * { m: 60_000, h: 3600_000, d: 86400_000 }[m[2].toLowerCase() as 'm' | 'h' | 'd'] : 0; return ms > 0 && ms <= 7 * 86400_000 ? ms : null; }

export interface Active { id: string; provider: ProviderId; waiting: boolean; since: number }
export interface TelegramDeps {
  usage(): Promise<Usage[]>; active(): Active[]; stop(id: string): Promise<void>;
  /** What finished today, one line per agent. */
  today(): string;
  mutedUntil(): number; mute(until: number): void;
}
const COMMANDS = [
  { command: 'status', description: 'What each agent is doing' },
  { command: 'usage', description: 'Usage limits for your agents' },
  { command: 'stop', description: 'Stop a running agent' },
  { command: 'mute', description: 'Pause alerts, for example /mute 2h' },
  { command: 'unmute', description: 'Turn alerts back on' },
];
const HELP = COMMANDS.map(c => `/${c.command} – ${c.description}`).join('\n');
const activeLine = (a: Active) => `${a.waiting ? '🟡' : '🔵'} ${PROVIDER_NAMES[a.provider]} ${a.waiting ? 'needs your permission' : 'is working'} (${span(Date.now() - a.since)})`;

export class Telegram {
  private token = '';
  private username = '';
  private error = '';
  private code: { value: string; expires: number } | null = null;
  private abort: AbortController | null = null;
  private deps: TelegramDeps;
  /** The numbers last shown by /stop, so that a number always means the agent it was shown for. */
  private choices: { ids: Active[]; until: number } = { ids: [], until: 0 };
  private api: string;
  constructor(deps: TelegramDeps, api = 'https://api.telegram.org') { this.deps = deps; this.api = api; }

  start() {
    this.reload();
    fs.watchFile(CONFIG_FILE, { interval: 3000 }, () => this.reload()).unref();
  }
  stop() { fs.unwatchFile(CONFIG_FILE); this.abort?.abort(); }
  private reload() {
    let token = '';
    try { token = readConfig().telegram.token.trim(); } catch (e) { console.error(String(e)); return; }
    if (token === this.token) return;
    this.token = token; this.username = ''; this.error = '';
    this.abort?.abort();
    if (token) { this.abort = new AbortController(); void this.poll(token, this.abort.signal); }
  }
  status() {
    const c = readConfig(), until = this.deps.mutedUntil();
    return { hasToken: !!this.token, username: this.username, linked: !!c.telegram.chatId, error: this.error, notify: notifySettings(c), mutedUntil: until > Date.now() ? until : null };
  }
  /** One-time link that ties the bot to the person who opens it. */
  pairingLink() {
    if (!this.username) return null;
    this.code = { value: crypto.randomBytes(16).toString('hex'), expires: Date.now() + 10 * 60_000 };
    return `https://t.me/${this.username}?start=${this.code.value}`;
  }
  private async call(token: string, method: string, body: object, signal?: AbortSignal): Promise<any> {
    const timeout = AbortSignal.timeout(method === 'getUpdates' ? 70_000 : 15_000);
    let r: any;
    try {
      const res = await fetch(`${this.api}/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      r = await res.json();
    } catch (e: any) { throw new Error(`Cannot reach Telegram (${e.cause?.code ?? e.name})`); } // never includes the URL, which holds the token
    if (!r.ok) throw Object.assign(new Error(`Telegram: ${r.description}`), { retry: r.parameters?.retry_after });
    return r.result;
  }
  private async poll(token: string, signal: AbortSignal) {
    let offset = 0;
    while (!signal.aborted) {
      try {
        if (!this.username) {
          this.username = (await this.call(token, 'getMe', {}, signal)).username;
          await this.call(token, 'setMyCommands', { commands: COMMANDS }, signal);
        }
        const updates = await this.call(token, 'getUpdates', { offset, timeout: 50, allowed_updates: ['message'] }, signal);
        this.error = '';
        for (const u of updates) { offset = u.update_id + 1; await this.message(token, u.message).catch(e => console.error(String(e))); }
      } catch (e: any) {
        if (signal.aborted) return;
        this.error = e.message; console.error(e.message);
        await new Promise(r => setTimeout(r, (e.retry ?? 10) * 1000));
      }
    }
  }
  private async message(token: string, m: any) {
    if (!m?.text || m.chat.type !== 'private') return;
    const [command, arg] = m.text.trim().split(/\s+/);
    const reply = (text: string, extra = {}) => this.call(token, 'sendMessage', { chat_id: m.chat.id, text, ...extra });
    if (command === '/start' && arg && this.code && this.code.expires > Date.now() && arg === this.code.value) {
      this.code = null;
      updateConfig(c => { c.telegram.chatId = m.chat.id; });
      await reply('Linked. You will get alerts here when no page is open.\n\n' + HELP);
      return;
    }
    if (m.chat.id !== readConfig().telegram.chatId) return; // strangers get no answer
    const name = command.replace(/@\w+$/, '').toLowerCase();
    if (name === '/usage') await reply(usageText(await this.deps.usage()), { parse_mode: 'HTML' });
    else if (name === '/status') await reply(this.statusText());
    else if (name === '/stop') await reply(await this.stopAgent(arg));
    else if (name === '/mute') await reply(this.mute(arg));
    else if (name === '/unmute') { this.deps.mute(0); await reply('Alerts are on.'); }
    else await reply(HELP);
  }
  private statusText() {
    const active = this.deps.active(), today = this.deps.today(), until = this.deps.mutedUntil();
    return (active.length ? active.map(activeLine).join('\n') : '⚪ No agent is working.') + (today ? `\n\nToday\n${today}` : '') + (until > Date.now() ? `\n\n🔕 Alerts are muted until ${clock(until)}.` : '');
  }
  private async stopAgent(arg?: string) {
    const active = this.deps.active();
    if (!active.length) return 'No agent is working.';
    let targets: Active[] | undefined;
    if (arg?.toLowerCase() === 'all') targets = active;
    else if (!arg && active.length === 1) targets = active;
    else if (arg && /^\d+$/.test(arg) && this.choices.until > Date.now()) { const a = this.choices.ids[Number(arg) - 1]; if (a) targets = active.filter(x => x.id === a.id); if (a && !targets!.length) return 'That agent is no longer working.'; }
    if (!targets) {
      this.choices = { ids: active, until: Date.now() + 5 * 60_000 };
      return `Which one?\n${active.map((a, i) => `${i + 1}. ${activeLine(a)}`).join('\n')}\n\nSend /stop 1, or /stop all.`;
    }
    await Promise.all(targets.map(t => this.deps.stop(t.id)));
    return `Stopping ${targets.map(t => PROVIDER_NAMES[t.provider]).join(', ')}.`;
  }
  private mute(arg?: string) {
    if (arg?.toLowerCase() === 'off') { this.deps.mute(0); return 'Alerts are on.'; }
    const ms = arg ? parseSpan(arg) : null;
    if (!ms) return 'Say for how long, for example /mute 30m, /mute 2h or /mute 1d (up to 7d). /unmute turns alerts back on.';
    const until = Date.now() + ms; this.deps.mute(until);
    return `🔕 Muted until ${clock(until)}. Requests still waiting then will be announced. /unmute turns alerts back on.`;
  }
  alert(kind: AlertKind, chat: Chat) { const url = alertUrl(readConfig()); return this.push(alertText(kind, chat) + (url ? `\n${url}/#/chat/${encodeURIComponent(chat.id)}` : '')); }
  /** Sends to the linked account; false if it could not be delivered. */
  async push(text: string): Promise<boolean> {
    const c = readConfig();
    if (!this.token || !c.telegram.chatId) return false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try { await this.call(this.token, 'sendMessage', { chat_id: c.telegram.chatId, text, link_preview_options: { is_disabled: true } }); return true; }
      catch (e: any) { console.error(`Alert not sent: ${e.message}`); await new Promise(r => setTimeout(r, (e.retry ?? 3 * 2 ** attempt) * 1000)); }
    }
    return false;
  }
}
