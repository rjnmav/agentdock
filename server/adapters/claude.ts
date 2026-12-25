import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Answers, Item, Permission, ToolItem } from '../../shared/protocol.ts';
import { JsonProcess, clip, errorText, firstLine, onPath, makeDiff, withTimeout } from '../util.ts';
import { UPLOADS_DIR } from '../config.ts';
import type { Picture } from '../uploads.ts';
import type { Adapter, LiveSession, NativeSession, SessionOptions, Sink } from './types.ts';

const PROJECTS = path.join(os.homedir(), '.claude/projects');
const STREAM = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

const MODES = [
  { id: 'manual', label: 'Ask', description: 'Ask before edits and commands.' },
  { id: 'acceptEdits', label: 'Accept edits', description: 'Edits in the folder run without asking; other commands still ask.' },
  { id: 'plan', label: 'Plan', description: 'Read and plan only, then ask before starting.' },
  { id: 'auto', label: 'Auto', description: 'Claude decides which actions are safe to run without asking.' },
  { id: 'dontAsk', label: "Don't ask", description: 'Anything that would need approval is refused.' },
  { id: 'bypassPermissions', label: 'Skip all approvals', description: 'Runs everything without asking.', dangerous: true },
];

export function toolItem(id: string, name: string, input: any): ToolItem {
  const item: ToolItem = { id, kind: 'tool', title: name, status: 'running' };
  const file = input?.file_path ?? input?.notebook_path;
  if (name === 'Bash') { item.title = firstLine(input.command ?? 'Command'); item.detail = input.command; }
  else if (name === 'Write') { item.title = `Write ${file}`; item.diffs = [makeDiff(file, '', input.content ?? '')]; }
  else if (name === 'Edit') { item.title = `Edit ${file}`; item.diffs = [makeDiff(file, input.old_string ?? '', input.new_string ?? '')]; }
  else if (file) item.title = `${name} ${file}`;
  else if (name === 'ExitPlanMode') { item.title = 'Plan ready'; item.detail = input?.plan; }
  else {
    const hint = input?.description ?? input?.query ?? input?.url ?? input?.pattern ?? input?.skill;
    if (typeof hint === 'string') item.title = `${name}: ${firstLine(hint, 70)}`;
    if (input && Object.keys(input).length) item.detail = clip(JSON.stringify(input, null, 2), 4000);
  }
  return item;
}

const resultText = (c: any): string => typeof c === 'string' ? c
  : Array.isArray(c) ? c.map(b => b.type === 'text' ? b.text : `[${b.type}]`).join('\n') : '';

/** Turns Claude messages into items. Used for both live output and saved history. */
export class ClaudeReader {
  private tools = new Map<string, ToolItem>();
  private blocks = new Map<string, number>();
  private emit: (i: Item) => void;
  constructor(emit: (i: Item) => void) { this.emit = emit; }
  assistant(message: any) {
    for (const b of message.content ?? []) {
      const index = this.blocks.get(message.id) ?? 0;
      this.blocks.set(message.id, index + 1);
      const id = `${message.id}:${index}`;
      if (b.type === 'text' && b.text.trim()) this.emit({ id, kind: 'text', text: b.text });
      else if (b.type === 'thinking' && b.thinking?.trim()) this.emit({ id, kind: 'thinking', text: b.thinking });
      else if (b.type === 'tool_use' || b.type === 'server_tool_use') {
        const t = toolItem(b.id, b.name, b.input); this.tools.set(b.id, t); this.emit(t);
      }
    }
  }
  user(m: any, includePrompt: boolean) {
    const content = m.message?.content;
    if (Array.isArray(content)) for (const b of content) {
      if (b.type !== 'tool_result') continue;
      const t = this.tools.get(b.tool_use_id);
      if (!t) continue;
      const denied = b.is_error && JSON.stringify(m.tool_result_meta ?? m.toolDenialKind ?? '').includes('reject');
      const file = m.tool_use_result ?? m.toolUseResult;
      if (!b.is_error && file?.structuredPatch?.length && t.diffs) {
        t.diffs = [{ path: file.filePath, patch: file.structuredPatch.map((h: any) =>
          `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}`).join('\n') }];
      }
      Object.assign(t, { status: denied ? 'denied' : b.is_error ? 'failed' : 'done', output: clip(resultText(b.content), 8000) });
      this.emit({ ...t });
    }
    if (!includePrompt || m.isMeta || m.isCompactSummary) return;
    let text = typeof content === 'string' ? content : (content ?? []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
    text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
    if (text && !/^<(command-|local-command|bash-|task-notification)/.test(text)) this.emit({ id: m.uuid, kind: 'user', text });
  }
}

class ClaudeSession implements LiveSession {
  nativeId: string;
  private proc: JsonProcess;
  private reader: ClaudeReader;
  private pending = new Map<string, any>();
  private controls = new Map<string, { resolve(v: any): void; reject(e: Error): void }>();
  private streaming = '';
  private stopping = false;
  private closing = false;
  private mode: string;
  private sink: Sink;

  constructor(o: SessionOptions, sink: Sink) {
    this.sink = sink; this.mode = o.mode;
    this.nativeId = o.nativeId ?? crypto.randomUUID();
    this.reader = new ClaudeReader(i => sink.item(i));
    const args = [...STREAM, '--include-partial-messages', '--permission-prompt-tool', 'stdio', '--permission-mode', o.mode, '--add-dir', UPLOADS_DIR,
      ...(o.nativeId ? ['--resume', o.nativeId] : ['--session-id', this.nativeId]),
      ...(o.model ? ['--model', o.model] : []), ...(o.effort ? ['--effort', o.effort] : [])];
    this.proc = new JsonProcess('claude', args, o.cwd, m => this.message(m), reason => {
      for (const c of this.controls.values()) c.reject(new Error(reason));
      sink.closed(this.closing ? undefined : reason);
    });
  }
  ready() { return this.control({ subtype: 'initialize' }); }
  private control(request: object): Promise<any> {
    const request_id = crypto.randomUUID();
    const p = new Promise((resolve, reject) => this.controls.set(request_id, { resolve, reject }));
    this.proc.send({ type: 'control_request', request_id, request });
    return withTimeout(p, 45_000, 'Claude');
  }
  private message(m: any) {
    if (m.type === 'control_response') {
      const r = m.response, c = this.controls.get(r.request_id); this.controls.delete(r.request_id);
      if (r.subtype === 'error') c?.reject(new Error(r.error)); else c?.resolve(r.response);
    } else if (m.type === 'control_request') this.request(m.request_id, m.request);
    else if (m.type === 'control_cancel_request') { this.pending.delete(m.request_id); this.sink.permissionGone(m.request_id); }
    else if (m.parent_tool_use_id) return; // subagent chatter; its result shows on the parent tool
    else if (m.type === 'stream_event') {
      const e = m.event;
      if (e.type === 'message_start') { this.streaming = e.message.id; this.sink.active(); }
      else if (e.type === 'content_block_delta') {
        const id = `${this.streaming}:${e.index}`;
        if (e.delta.type === 'text_delta') this.sink.delta(id, 'text', e.delta.text);
        else if (e.delta.type === 'thinking_delta' && e.delta.thinking) this.sink.delta(id, 'thinking', e.delta.thinking);
      }
    } else if (m.type === 'assistant') this.reader.assistant(m.message);
    else if (m.type === 'user') this.reader.user(m, false);
    else if (m.type === 'system' && m.permissionMode && m.subtype === 'status') {
      this.mode = m.permissionMode === 'default' ? 'manual' : m.permissionMode; this.sink.mode(this.mode);
    } else if (m.type === 'result') {
      const stopped = this.stopping; this.stopping = false;
      const ok = !m.is_error && m.subtype === 'success';
      this.sink.turnDone({ ok, stopped, error: ok || stopped ? undefined : (m.errors?.join('\n') || m.result || m.subtype) });
    }
  }
  private request(id: string, r: any) {
    if (r.subtype !== 'can_use_tool') {
      this.proc.send({ type: 'control_response', response: { subtype: 'error', request_id: id, error: 'Not supported' } });
      return;
    }
    this.pending.set(id, r);
    const t = toolItem(id, r.tool_name, r.input);
    const p: Permission = {
      id, title: t.title, detail: t.detail, diffs: t.diffs, reason: r.decision_reason,
      options: [{ id: 'allow', label: 'Approve', tone: 'allow' }, { id: 'deny', label: 'Deny', tone: 'deny' }],
    };
    if (r.tool_name === 'AskUserQuestion') {
      p.title = 'Claude has a question'; p.detail = undefined;
      p.questions = r.input.questions.map((q: any) => ({ id: q.question, header: q.header, question: q.question, multi: q.multiSelect, options: q.options }));
      p.options = [{ id: 'allow', label: 'Send answer', tone: 'allow' }, { id: 'deny', label: 'Skip', tone: 'deny' }];
    }
    this.sink.permission(p);
  }
  async prompt(text: string, pictures: Picture[]) {
    this.stopping = false;
    const images = await Promise.all(pictures.map(async p => ({ type: 'image', source: { type: 'base64', media_type: p.type, data: await fsp.readFile(p.path, 'base64') } })));
    this.proc.send({ type: 'user', message: { role: 'user', content: images.length ? [{ type: 'text', text }, ...images] : text } });
  }
  answer(id: string, option: string, answers?: Answers) {
    const r = this.pending.get(id); if (!r) return;
    this.pending.delete(id);
    const updatedInput = answers ? { ...r.input, answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, v.join(', ')])) } : r.input;
    const response = option === 'allow' ? { behavior: 'allow', updatedInput } : { behavior: 'deny', message: 'The user denied this.' };
    this.proc.send({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
  }
  interrupt() {
    this.stopping = true;
    for (const id of [...this.pending.keys()]) { this.answer(id, 'deny'); this.sink.permissionGone(id); }
    this.control({ subtype: 'interrupt' }).catch(e => console.error('Claude interrupt:', errorText(e)));
  }
  async configure(c: { mode?: string; model?: string | null; effort?: string | null }) {
    if ('model' in c || 'effort' in c) return false;
    if (c.mode && c.mode !== this.mode) {
      if (c.mode === 'bypassPermissions' || this.mode === 'bypassPermissions') return false;
      await this.control({ subtype: 'set_permission_mode', mode: c.mode });
      this.mode = c.mode;
    }
    return true;
  }
  close() { this.closing = true; this.proc.kill(); }
}

/** Short-lived process used only to ask about models or limits; it leaves no session behind. */
async function ask(request: object) {
  let done!: (v: any) => void, fail!: (e: Error) => void;
  const p = new Promise<any>((a, b) => { done = a; fail = b; });
  const proc = new JsonProcess('claude', [...STREAM, '--no-session-persistence'], os.homedir(), m => {
    if (m.type !== 'control_response') return;
    if (m.response.subtype === 'error') return fail(new Error(m.response.error));
    if (m.response.request_id === 'init' && (request as any).subtype !== 'initialize') proc.send({ type: 'control_request', request_id: 'ask', request });
    else done(m.response.response);
  }, r => fail(new Error(r)));
  proc.send({ type: 'control_request', request_id: 'init', request: { subtype: 'initialize' } });
  try { return await withTimeout(p, 30_000, 'Claude'); } finally { proc.kill(); }
}

const cache = new Map<string, { mtime: number; size: number; session: NativeSession | null }>();
async function summarize(file: string): Promise<NativeSession | null> {
  const st = await fsp.stat(file);
  const hit = cache.get(file);
  if (hit && hit.mtime === st.mtimeMs && hit.size === st.size) return hit.session;
  const fh = await fsp.open(file);
  const read = async (pos: number, len: number) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.toString('utf8', 0, bytesRead); };
  let head: string, tail: string;
  try { head = await read(0, Math.min(st.size, 262_144)); tail = await read(Math.max(0, st.size - 65_536), Math.min(st.size, 65_536)); } finally { await fh.close(); }
  let cwd = '', prompt = '', title = '';
  const scan = (text: string, end: boolean) => {
    for (const line of text.split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.type === 'custom-title' || m.type === 'ai-title') title = m.customTitle ?? m.aiTitle ?? title;
      if (end) continue;
      if (!cwd && m.cwd) cwd = m.cwd;
      if (!prompt && m.type === 'user' && !m.isSidechain) new ClaudeReader(i => { if (i.kind === 'user') prompt ||= i.text; }).user(m, true);
    }
  };
  scan(head, false); scan(tail, true);
  const session = cwd && (prompt || title) ? { nativeId: path.basename(file, '.jsonl'), title: firstLine(title || prompt), cwd, updatedAt: st.mtimeMs } : null;
  cache.set(file, { mtime: st.mtimeMs, size: st.size, session });
  return session;
}
async function sessionFiles() {
  const dirs = await fsp.readdir(PROJECTS).catch(() => [] as string[]);
  const lists = await Promise.all(dirs.map(async d => (await fsp.readdir(path.join(PROJECTS, d)).catch(() => [] as string[]))
    .filter(f => /^[0-9a-f-]{36}\.jsonl$/.test(f)).map(f => path.join(PROJECTS, d, f))));
  return lists.flat();
}

export const claude: Adapter = {
  id: 'claude',
  installed: () => onPath('claude'),
  async info() {
    const { models } = await ask({ subtype: 'initialize' });
    return { id: 'claude', name: 'Claude', modes: MODES, defaultMode: 'manual', models: models.map((m: any) => ({
      id: m.value, label: m.displayName, description: m.description, efforts: m.supportedEffortLevels ?? [], isDefault: m.value === 'default' })) };
  },
  async usage() {
    const u = await ask({ subtype: 'get_usage' });
    const names: Record<string, string> = { session: '5 hours', weekly_all: 'Week' };
    const windows = (u.rate_limits?.limits ?? []).map((l: any) => ({
      label: names[l.kind] ?? (l.scope?.model?.display_name ? `Week (${l.scope.model.display_name})` : l.kind.replaceAll('_', ' ')),
      usedPercent: l.percent, resetsAt: l.resets_at ? Date.parse(l.resets_at) : null }));
    return { provider: 'claude', plan: u.subscription_type, windows, error: windows.length ? undefined : 'Claude reported no limits' };
  },
  async list() {
    const all = await Promise.all((await sessionFiles()).map(f => summarize(f).catch(() => null)));
    return all.filter(s => s !== null);
  },
  async history(nativeId) {
    const file = (await sessionFiles()).find(f => path.basename(f) === `${nativeId}.jsonl`);
    if (!file) return [];
    const items = new Map<string, Item>();
    const reader = new ClaudeReader(i => items.set(i.id, i));
    for (const line of (await fsp.readFile(file, 'utf8')).split('\n')) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.isSidechain) continue;
      if (m.type === 'assistant') reader.assistant(m.message); else if (m.type === 'user') reader.user(m, true);
    }
    return [...items.values()];
  },
  async open(o, sink) {
    if (!fs.existsSync(o.cwd)) throw new Error(`The folder no longer exists: ${o.cwd}`);
    fs.mkdirSync(UPLOADS_DIR, { recursive: true, mode: 0o700 });
    const s = new ClaudeSession(o, sink);
    try { await s.ready(); } catch (e) { s.close(); throw e; }
    return s;
  },
  shutdown() {},
};
