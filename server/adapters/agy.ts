import { execFile } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import { promisify } from 'node:util';
import type { Item, ToolItem } from '../../shared/protocol.ts';
import { Rpc, cleanEnv, clip, errorText, firstLine, onPath, makeDiff } from '../util.ts';
import { VERSION } from '../version.ts';
import { UPLOADS_DIR } from '../config.ts';
import type { Picture } from '../uploads.ts';
import { AppChats } from './agy-app.ts';
import type { Adapter, LiveSession, NativeSession, SessionOptions, Sink } from './types.ts';

const run = promisify(execFile);
const SKIP = 'skip-all';
const MODES = [
  { id: 'default', label: 'Ask', description: 'Ask before edits and commands. Files in temporary folders such as /tmp are not asked about.' },
  { id: 'accept-edits', label: 'Accept edits', description: 'Edits in the folder run without asking.' },
  { id: 'auto', label: 'Auto', description: 'Edits and safe commands run; asks before irreversible actions.' },
  { id: 'plan', label: 'Plan', description: 'Plan carefully before doing the task.' },
  { id: SKIP, label: 'Skip all approvals', description: 'Runs everything without asking.', dangerous: true },
];

/** Builds items from ACP updates: text arrives as unnumbered chunks, so consecutive ones are joined. */
export class AcpReader {
  private n = 0;
  private open: { kind: string; id: string } | null = null;
  private tools = new Map<string, ToolItem>();
  private prefix: string;
  private out: Pick<Sink, 'item' | 'delta'>;
  constructor(prefix: string, out: Pick<Sink, 'item' | 'delta'>) { this.prefix = prefix; this.out = out; }
  endText() { this.open = null; }
  tool(u: any): ToolItem {
    const old = this.tools.get(u.toolCallId);
    const t: ToolItem = old ?? { id: u.toolCallId, kind: 'tool', title: 'Tool', status: 'running' };
    const raw = u.rawInput ?? u.args;
    if (u.title) t.title = u.kind === 'edit' && u.locations?.[0]?.path ? `Edit ${u.locations[0].path}` : firstLine(u.title);
    if (raw?.CommandLine) t.detail = raw.CommandLine;
    else if (raw && !t.detail && u.kind !== 'edit') t.detail = clip(JSON.stringify(raw, null, 2), 4000);
    const diffs = (u.content ?? []).filter((c: any) => c.type === 'diff').map((c: any) => makeDiff(c.path, c.oldText ?? '', c.newText ?? ''));
    if (diffs.length) t.diffs = diffs;
    const text = (u.content ?? []).filter((c: any) => c.type === 'content').map((c: any) => c.content?.text ?? '').join('\n');
    const output = text || (typeof u.rawOutput === 'string' ? u.rawOutput : u.rawOutput && Object.keys(u.rawOutput).length ? JSON.stringify(u.rawOutput, null, 2) : '');
    if (output) t.output = clip(output, 8000);
    if (u.status) t.status = u.status === 'completed' ? 'done' : u.status === 'failed' ? (/user denied/i.test(output) ? 'denied' : 'failed') : 'running';
    this.tools.set(t.id, t);
    return { ...t };
  }
  update(u: any, history: boolean) {
    const kind = { agent_message_chunk: 'text', agent_thought_chunk: 'thinking', user_message_chunk: 'user' }[u.sessionUpdate as string] as 'text' | 'thinking' | 'user' | undefined;
    if (kind) {
      const text = u.content?.text; if (!text || (kind === 'user' && !history)) return;
      if (this.open?.kind !== kind) {
        this.open = { kind, id: `${this.prefix}${++this.n}` };
        if (kind === 'user') return this.out.item({ id: this.open.id, kind, text });
      }
      if (kind === 'user') return this.out.item({ id: `${this.prefix}${++this.n}`, kind, text });
      this.out.delta(this.open.id, kind, text);
    } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') { this.open = null; this.out.item(this.tool(u)); }
  }
}

const init = (rpc: Rpc) => rpc.call('initialize', { protocolVersion: 1, clientInfo: { name: 'agentdock', version: VERSION }, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });

class AgySession implements LiveSession {
  nativeId = '';
  rpc: Rpc;
  private sink: Sink;
  private mode: string;
  private live = false;
  private closing = false;
  private turn = 0;
  private reader: AcpReader;
  private pending = new Map<string, { rpcId: number | string }>();
  constructor(o: SessionOptions, sink: Sink) {
    this.sink = sink; this.mode = o.mode;
    this.reader = new AcpReader(`live-${Date.now()}-`, sink);
    this.rpc = new Rpc('agy', ['acp', ...(o.mode === SKIP ? ['--dangerously-skip-permissions'] : [])], o.cwd, true, {
      request: (id, method, params) => this.request(id, method, params),
      notify: (method, params) => { if (this.live && method === 'session/update') this.reader.update(params.update, false); },
      exit: reason => sink.closed(this.closing ? undefined : reason),
    });
  }
  async start(o: SessionOptions) {
    await init(this.rpc);
    fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o700 });
    const common = { cwd: o.cwd, mcpServers: [], additionalDirectories: [UPLOADS_DIR] };
    if (o.nativeId) { await this.rpc.call('session/load', { sessionId: o.nativeId, ...common }); this.nativeId = o.nativeId; }
    else this.nativeId = (await this.rpc.call('session/new', common)).sessionId;
    if (o.model) await this.rpc.call('session/set_model', { sessionId: this.nativeId, modelId: o.model });
    if (o.mode !== SKIP) await this.rpc.call('session/set_mode', { sessionId: this.nativeId, modeId: o.mode });
    this.live = true;
  }
  async prompt(text: string, pictures: Picture[]) {
    const images = await Promise.all(pictures.map(async p => ({ type: 'image', mimeType: p.type, data: await fsp.readFile(p.path, 'base64') })));
    this.reader.endText();
    const turn = ++this.turn;
    this.rpc.call('session/prompt', { sessionId: this.nativeId, prompt: [{ type: 'text', text }, ...images] }, 0).then(
      r => { if (turn === this.turn) this.sink.turnDone({ ok: r.stopReason === 'end_turn', stopped: r.stopReason === 'cancelled', error: r.stopReason === 'end_turn' ? undefined : `Stopped: ${r.stopReason}` }); },
      e => { if (turn === this.turn && !this.rpc.proc.exited) this.sink.turnDone({ ok: false, error: errorText(e) }); });
  }
  private request(rpcId: number | string, method: string, p: any) {
    if (method !== 'session/request_permission') return this.rpc.replyError(rpcId, `Unsupported: ${method}`);
    const id = String(rpcId), t = this.reader.tool(p.toolCall);
    this.pending.set(id, { rpcId });
    this.sink.permission({ id, title: t.title, detail: t.detail, diffs: t.diffs,
      options: p.options.map((o: any) => ({ id: o.optionId, label: o.optionId === 'allow' ? 'Approve' : o.name, tone: o.kind.startsWith('allow') ? 'allow' : 'deny' })) });
  }
  answer(id: string, optionId: string) {
    const q = this.pending.get(id); if (!q) return;
    this.pending.delete(id);
    this.rpc.reply(q.rpcId, { outcome: { outcome: 'selected', optionId } });
  }
  interrupt() {
    for (const [id, q] of this.pending) { this.rpc.reply(q.rpcId, { outcome: { outcome: 'cancelled' } }); this.sink.permissionGone(id); }
    this.pending.clear();
    this.rpc.notify('session/cancel', { sessionId: this.nativeId });
  }
  async configure(c: Partial<SessionOptions>) {
    if (c.mode && c.mode !== this.mode) {
      if (c.mode === SKIP || this.mode === SKIP) return false;
      await this.rpc.call('session/set_mode', { sessionId: this.nativeId, modeId: c.mode }); this.mode = c.mode;
    }
    if (c.model) await this.rpc.call('session/set_model', { sessionId: this.nativeId, modelId: c.model });
    return c.model !== null;
  }
  close() { this.closing = true; this.rpc.proc.kill(); }
}

async function readHistory(sessionId: string, cwd: string, args: string[] = []) {
  const items = new Map<string, Item>();
  const reader = new AcpReader('h', {
    item: i => { items.set(i.id, i); },
    delta: (id, kind, text) => { const o = items.get(id); items.set(id, { id, kind, text: (o && 'text' in o ? o.text : '') + text }); },
  });
  const rpc: Rpc = new Rpc('agy', ['acp', ...args], cwd, true, {
    request: (id, m) => rpc.replyError(id, m), exit() {},
    notify: (m, p) => { if (m === 'session/update') reader.update(p.update, true); },
  });
  try { await init(rpc); await rpc.call('session/load', { sessionId, cwd, mcpServers: [] }); } finally { rpc.proc.kill(); await rpc.closed; }
  return [...items.values()];
}

const appChats = new AppChats();
let lister: { rpc: Rpc; ready: Promise<unknown> } | null = null;
function listing() {
  if (!lister) {
    const rpc: Rpc = new Rpc('agy', ['acp'], os.homedir(), true, { request: (id, m) => rpc.replyError(id, m), notify() {}, exit() { lister = null; } });
    lister = { rpc, ready: init(rpc) }; lister.ready.catch(() => {});
  }
  return lister;
}

export const agy: Adapter = {
  id: 'agy',
  installed: () => onPath('agy'),
  async info() {
    const { stdout } = await run('agy', ['models'], { env: cleanEnv(), timeout: 30_000 });
    const models = stdout.split('\n').map(l => l.split('\t')).filter(p => p.length === 2).map(([id, label], i) => ({ id, label, efforts: [], isDefault: i === 0 }));
    return { id: 'agy', name: 'Antigravity', modes: MODES, defaultMode: 'default', models };
  },
  async usage() {
    const { stdout } = await run('agy', ['usage'], { env: cleanEnv(), timeout: 30_000 });
    return { provider: 'agy', ...parseUsage(stdout) };
  },
  async list() {
    const l = listing(); await l.ready;
    const out: NativeSession[] = []; let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const r = await l.rpc.call('session/list', cursor ? { cursor } : {});
      out.push(...r.sessions.map((s: any) => ({ nativeId: s.sessionId, title: firstLine(s.title || 'Untitled'), cwd: s.cwd, updatedAt: Date.parse(s.updatedAt) || 0 })));
      cursor = r.nextCursor; if (!cursor) break;
    }
    const have = new Set(out.map(s => s.nativeId));
    try { out.push(...appChats.list().filter(s => !have.has(s.nativeId))); } catch (e) { console.error('Antigravity app chats:', errorText(e)); }
    return out;
  },
  origin(id) { return appChats.onlyInApp(id) ? 'app' : undefined; },
  async history(sessionId, cwd) {
    if (appChats.onlyInApp(sessionId)) return appChats.preview(sessionId, dir => readHistory(sessionId, cwd, ['--gemini-dir', dir]));
    return readHistory(sessionId, cwd);
  },
  async open(o, sink) {
    const undo = o.nativeId && appChats.onlyInApp(o.nativeId) ? await appChats.import(o.nativeId) : null;
    const s = new AgySession(o, sink);
    try { await s.start(o); } catch (e) { s.close(); await undo?.(); throw e; }
    return s;
  },
  shutdown() { lister?.rpc.proc.kill(); },
};

/** `agy usage` prints what is left; the page shows what is used, like the other two. */
export function parseUsage(stdout: string) {
  const rows = stdout.split('\n').map(l => l.split('\t')).filter(r => r.length >= 3 && /%$/.test(r[2]));
  const windows = rows.map(([group, label, left, reset]) => ({
    label: (/five hour/i.test(label) ? '5 hours' : /weekly/i.test(label) ? 'Week' : label) + (new Set(rows.map(r => r[0])).size > 1 ? ` (${group})` : ''),
    usedPercent: 100 - parseFloat(left), resetsAt: reset ? Date.parse(reset) || null : null }));
  windows.sort((a, b) => Number(b.label.startsWith('5')) - Number(a.label.startsWith('5')));
  return { windows, error: windows.length ? undefined : 'Antigravity reported no limits' };
}
