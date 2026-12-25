import crypto from 'node:crypto';
import fs from 'node:fs';
import { PROVIDER_NAMES, type Chat, type Usage } from '../shared/protocol.ts';
import type { AlertKind } from './chats.ts';
import { alertUrl, CONFIG_FILE, readConfig, updateConfig } from './config.ts';

/** Only the agent's name and what happened: details stay on the page. */
export function alertText(kind: AlertKind, chat: Pick<Chat, 'provider'>) {
  const name = PROVIDER_NAMES[chat.provider];
  return { permission: `${name} needs your permission`, finished: `${name} finished`, failed: `${name} failed` }[kind];
}
const html = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const bar = (pct: number) => { const n = pct <= 0 ? 0 : Math.max(1, Math.min(10, Math.round(pct / 10))); return '█'.repeat(n) + '░'.repeat(10 - n); };
function resets(at: number, now: number) {
  const mins = Math.max(0, Math.round((at - now) / 60_000)), d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60;
  if (!mins) return 'resets now';
  const left = d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
  const time = new Date(at).toLocaleString('en-GB', { ...(mins >= 1440 || new Date(at).getDate() !== new Date(now).getDate() ? { weekday: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
  return `resets in ${left} (${time.replace(',', '')})`;
}
/** Telegram HTML: a coloured dot for the state, then one bar per limit. */
export function usageText(all: Usage[], now = Date.now()) {
  return '<b>Usage limits</b> (how much is used)\n\n' + all.map(u => {
    const top = Math.max(0, ...u.windows.map(w => w.usedPercent)), dot = !u.windows.length ? '⚪' : top >= 90 ? '🔴' : top >= 75 ? '🟡' : '🟢';
    const head = `${dot} <b>${PROVIDER_NAMES[u.provider]}</b>${u.plan ? ` · ${html(u.plan[0].toUpperCase() + u.plan.slice(1))}` : ''}`;
    if (!u.windows.length) return `${head}\nNot available: ${html(u.error ?? 'no data')}`;
    const width = Math.max(...u.windows.map(w => w.label.length));
    return head + u.windows.map(w => `\n<code>${html(w.label.padEnd(width))} ${bar(w.usedPercent)} ${String(Math.round(w.usedPercent)).padStart(3)}%</code>${w.resetsAt ? `\n<i>${resets(w.resetsAt, now)}</i>` : ''}`).join('');
  }).join('\n\n');
}

export class Telegram {
  private token = '';
  private username = '';
  private error = '';
  private code: { value: string; expires: number } | null = null;
  private abort: AbortController | null = null;
  private usage: () => Promise<Usage[]>;
  private api: string;
  constructor(usage: () => Promise<Usage[]>, api = 'https://api.telegram.org') { this.usage = usage; this.api = api; }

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
    const linked = !!readConfig().telegram.chatId;
    return { hasToken: !!this.token, username: this.username, linked, error: this.error };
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
          await this.call(token, 'setMyCommands', { commands: [{ command: 'usage', description: 'Usage limits for all three agents' }] }, signal);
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
      await reply('Linked. You will get alerts here when no page is open. Send /usage to see your limits.');
      return;
    }
    if (m.chat.id !== readConfig().telegram.chatId) return; // strangers get no answer
    if (/^\/usage(@\w+)?$/.test(command)) await reply(usageText(await this.usage()), { parse_mode: 'HTML' });
    else await reply('Send /usage to see your limits.');
  }
  async alert(kind: AlertKind, chat: Chat) {
    const c = readConfig();
    if (!this.token || !c.telegram.chatId) return;
    const text = alertText(kind, chat) + (alertUrl(c) ? `\n${alertUrl(c)}/#/chat/${encodeURIComponent(chat.id)}` : '');
    for (let attempt = 0; attempt < 4; attempt++) {
      try { await this.call(this.token, 'sendMessage', { chat_id: c.telegram.chatId, text, link_preview_options: { is_disabled: true } }); return; }
      catch (e: any) { console.error(`Alert not sent: ${e.message}`); await new Promise(r => setTimeout(r, (e.retry ?? 3 * 2 ** attempt) * 1000)); }
    }
  }
}
