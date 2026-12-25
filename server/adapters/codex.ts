import type { Answers, Item, Permission, ToolItem } from '../../shared/protocol.ts';
import { Rpc, clip, errorText, firstLine, onPath } from '../util.ts';
import { VERSION } from '../version.ts';
import type { Picture } from '../uploads.ts';
import type { Adapter, LiveSession, SessionOptions, Sink } from './types.ts';

const MODES = [
  { id: 'ask', label: 'Ask', description: 'Ask before edits and commands. Known read-only commands may run without asking.' },
  { id: 'auto', label: 'Auto', description: 'Edits and commands inside the folder run in a sandbox; anything beyond it asks.' },
  { id: 'readonly', label: 'Read only', description: 'Can read and answer; asks before any change.' },
  { id: 'plan', label: 'Plan', description: 'Plan first, without making changes.' },
  { id: 'full', label: 'Skip all approvals', description: 'Runs everything, with no sandbox and no questions.', dangerous: true },
];
export function policy(mode: string) {
  const write = { type: 'workspaceWrite', writableRoots: [], networkAccess: false };
  switch (mode) {
    case 'auto': return { approvalPolicy: 'on-request', sandboxPolicy: write };
    case 'readonly': case 'plan': return { approvalPolicy: 'on-request', sandboxPolicy: { type: 'readOnly' } };
    case 'full': return { approvalPolicy: 'never', sandboxPolicy: { type: 'dangerFullAccess' } };
    default: return { approvalPolicy: 'untrusted', sandboxPolicy: write };
  }
}

const status = (s: string): ToolItem['status'] => s === 'inProgress' ? 'running' : s === 'completed' ? 'done' : s === 'declined' ? 'denied' : 'failed';
const addLines = (d: string, sign: string) => d.replace(/\n$/, '').split('\n').map(l => sign + l).join('\n');

export function codexItem(i: any): Item | null {
  switch (i.type) {
    case 'userMessage': return { id: i.id, kind: 'user', text: i.content.filter((c: any) => c.type !== 'localImage').map((c: any) => c.type === 'text' ? c.text : `[${c.type}]`).join('\n') };
    case 'agentMessage': case 'plan': return i.text ? { id: i.id, kind: 'text', text: i.text } : null;
    case 'reasoning': { const text = (i.summary ?? []).join('\n\n'); return text ? { id: i.id, kind: 'thinking', text } : null; }
    case 'commandExecution': {
      const command = i.commandActions?.length === 1 ? i.commandActions[0].command : i.command;
      return { id: i.id, kind: 'tool', title: firstLine(command), detail: command, output: clip(i.aggregatedOutput ?? '', 8000), status: status(i.status) };
    }
    case 'fileChange': return { id: i.id, kind: 'tool', title: i.changes.length === 1 ? `Edit ${i.changes[0].path}` : `Edit ${i.changes.length} files`, status: status(i.status),
      diffs: i.changes.map((c: any) => ({ path: c.path, patch: clip(c.kind.type === 'add' ? addLines(c.diff, '+') : c.kind.type === 'delete' ? addLines(c.diff, '-') : c.diff, 60_000) })) };
    case 'mcpToolCall': return { id: i.id, kind: 'tool', title: `${i.server}: ${i.tool}`, detail: clip(JSON.stringify(i.arguments, null, 2) ?? '', 4000), status: status(i.status), output: i.error?.message };
    case 'webSearch': return { id: i.id, kind: 'tool', title: `Web search: ${i.query ?? ''}`, status: 'done' };
    default: return null;
  }
}

/** One app-server serves every Codex chat. */
class Server {
  rpc: Rpc;
  ready: Promise<unknown>;
  sessions = new Map<string, CodexSession>();
  constructor() {
    this.rpc = new Rpc('codex', ['app-server'], undefined, false, {
      request: (id, method, params) => {
        const s = this.sessions.get(params?.threadId);
        if (s) s.request(id, method, params); else this.rpc.replyError(id, 'No client for this thread');
      },
      notify: (method, params) => this.sessions.get(params?.threadId ?? params?.thread?.id)?.notify(method, params),
      exit: reason => { if (server === this) server = null; for (const s of [...this.sessions.values()]) s.lost(reason); this.sessions.clear(); },
    });
    this.ready = this.rpc.call('initialize', { clientInfo: { name: 'agentdock', title: 'AgentDock', version: VERSION }, capabilities: { experimentalApi: true } })
      .then(() => this.rpc.notify('initialized', {}));
    this.ready.catch(() => {});
  }
}
let server: Server | null = null;
async function connect() { server ??= new Server(); const s = server; await s.ready; return s; }

class CodexSession implements LiveSession {
  nativeId: string;
  private srv: Server;
  private o: SessionOptions;
  private sink: Sink;
  private fallbackModel: string;
  private turnId: string | null = null;
  private pending = new Map<string, { rpcId: number | string; method: string; params: any }>();
  private changes = new Map<string, Item>();
  constructor(srv: Server, nativeId: string, fallbackModel: string, o: SessionOptions, sink: Sink) {
    this.srv = srv; this.nativeId = nativeId; this.fallbackModel = fallbackModel; this.o = { ...o }; this.sink = sink;
    srv.sessions.set(nativeId, this);
  }
  async prompt(text: string, pictures: Picture[]) {
    const model = this.o.model ?? this.fallbackModel;
    const r = await this.srv.rpc.call('turn/start', {
      threadId: this.nativeId, input: [{ type: 'text', text, text_elements: [] }, ...pictures.map(p => ({ type: 'localImage', path: p.path }))], ...policy(this.o.mode), model, effort: this.o.effort,
      collaborationMode: { mode: this.o.mode === 'plan' ? 'plan' : 'default', settings: { model, reasoning_effort: this.o.effort, developer_instructions: null } },
    });
    this.turnId = r.turn?.id ?? this.turnId;
  }
  notify(method: string, p: any) {
    if (method === 'turn/started') { this.turnId = p.turn.id; this.sink.active(); }
    else if (method === 'item/started' || method === 'item/completed') {
      if (p.item.type === 'userMessage') return;
      const item = codexItem(p.item);
      if (item) { if (item.kind === 'tool') this.changes.set(item.id, item); this.sink.item(item); }
    } else if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') this.sink.delta(p.itemId, 'text', p.delta);
    else if (method === 'item/reasoning/summaryTextDelta') this.sink.delta(p.itemId, 'thinking', p.delta);
    else if (method === 'serverRequest/resolved') {
      const id = String(p.requestId); if (this.pending.delete(id)) this.sink.permissionGone(id);
    } else if (method === 'turn/completed') {
      this.turnId = null; this.changes.clear();
      this.sink.turnDone({ ok: p.turn.status === 'completed', stopped: p.turn.status === 'interrupted', error: p.turn.error?.message });
    }
  }
  request(rpcId: number | string, method: string, params: any) {
    const id = String(rpcId);
    const yesNo: Permission['options'] = [{ id: 'accept', label: 'Approve', tone: 'allow' }, { id: 'acceptForSession', label: 'Approve for this chat', tone: 'allow' }, { id: 'decline', label: 'Deny', tone: 'deny' }];
    let p: Permission;
    if (method === 'item/commandExecution/requestApproval') {
      const command = params.commandActions?.length === 1 ? params.commandActions[0].command : params.command ?? '';
      const host = params.networkApprovalContext?.host;
      p = { id, title: host ? `Connect to ${host}` : firstLine(command) || 'Run a command', detail: command, reason: params.reason ?? undefined, options: yesNo };
    } else if (method === 'item/fileChange/requestApproval') {
      const item = this.changes.get(params.itemId) as ToolItem | undefined;
      p = { id, title: item?.title ?? 'Edit files', diffs: item?.diffs, reason: params.reason ?? undefined, options: yesNo };
    } else if (method === 'item/permissions/requestApproval') {
      p = { id, title: 'Extra access', detail: JSON.stringify(params.permissions, null, 2), reason: params.reason ?? undefined, options: yesNo };
    } else if (method === 'item/tool/requestUserInput') {
      p = { id, title: 'Codex has a question', options: [{ id: 'accept', label: 'Send answer', tone: 'allow' }, { id: 'decline', label: 'Skip', tone: 'deny' }],
        questions: params.questions.map((q: any) => ({ id: q.id, header: q.header, question: q.question, options: q.options ?? [] })) };
    } else if (method === 'mcpServer/elicitation/request') {
      this.srv.rpc.reply(rpcId, { action: 'decline', content: null });
      this.sink.item({ id: `n${id}`, kind: 'notice', text: `A tool server (${params.serverName ?? 'MCP'}) asked for input this page cannot show, so it was declined.` });
      return;
    } else { this.srv.rpc.replyError(rpcId, `Unsupported: ${method}`); return; }
    this.pending.set(id, { rpcId, method, params });
    this.sink.permission(p);
  }
  answer(id: string, option: string, answers?: Answers) {
    const q = this.pending.get(id); if (!q) return;
    this.pending.delete(id);
    const yes = option !== 'decline';
    if (q.method === 'item/permissions/requestApproval') this.srv.rpc.reply(q.rpcId, { permissions: yes ? q.params.permissions : {}, scope: option === 'acceptForSession' ? 'session' : 'turn' });
    else if (q.method === 'item/tool/requestUserInput') this.srv.rpc.reply(q.rpcId, { answers: yes ? Object.fromEntries(Object.entries(answers ?? {}).map(([k, v]) => [k, { answers: v }])) : {} });
    else this.srv.rpc.reply(q.rpcId, { decision: option });
  }
  interrupt() {
    if (this.turnId) this.srv.rpc.call('turn/interrupt', { threadId: this.nativeId, turnId: this.turnId }).catch(e => console.error('Codex interrupt:', errorText(e)));
  }
  async configure(c: Partial<SessionOptions>) { Object.assign(this.o, c); return true; } // applies from the next prompt
  lost(reason: string) { this.sink.closed(reason); }
  close() {
    this.srv.sessions.delete(this.nativeId);
    this.srv.rpc.call('thread/unsubscribe', { threadId: this.nativeId }).catch(() => {});
    this.sink.closed();
  }
}

export const codex: Adapter = {
  id: 'codex',
  installed: () => onPath('codex'),
  async info() {
    const { data } = await (await connect()).rpc.call('model/list', {});
    return { id: 'codex', name: 'Codex', modes: MODES, defaultMode: 'ask', models: data.filter((m: any) => !m.hidden).map((m: any) => ({
      id: m.id, label: m.displayName ?? m.id, description: m.description, efforts: m.supportedReasoningEfforts.map((e: any) => e.reasoningEffort), isDefault: m.isDefault })) };
  },
  async usage() {
    const r = await (await connect()).rpc.call('account/rateLimits/read', {});
    const label = (mins: number) => mins === 300 ? '5 hours' : mins === 10080 ? 'Week' : mins >= 1440 ? `${Math.round(mins / 1440)} days` : `${Math.round(mins / 60)} hours`;
    const all = Object.values(r.rateLimitsByLimitId ?? { main: r.rateLimits }) as any[];
    const windows = all.flatMap(l => [l.primary, l.secondary].filter(Boolean).map((w: any) => ({
      label: label(w.windowDurationMins ?? 0) + (l.limitName ? ` (${l.limitName})` : ''), usedPercent: w.usedPercent, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null })));
    return { provider: 'codex', plan: r.rateLimits.planType, windows };
  },
  async list() {
    const { rpc } = await connect(); const out = []; let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r: any = await rpc.call('thread/list', { limit: 100, cursor, sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] });
      out.push(...r.data.map((t: any) => ({ nativeId: t.id, title: firstLine(t.name || t.preview || 'Untitled'), cwd: t.cwd, updatedAt: (t.recencyAt ?? t.updatedAt) * 1000 })));
      cursor = r.nextCursor; if (!cursor) break;
    }
    return out;
  },
  async history(threadId) {
    const r = await (await connect()).rpc.call('thread/read', { threadId, includeTurns: true });
    return r.thread.turns.flatMap((t: any) => t.items.map(codexItem)).filter((i: Item | null) => i !== null);
  },
  async open(o, sink) {
    const srv = await connect(); const { approvalPolicy } = policy(o.mode);
    const common = { cwd: o.cwd, model: o.model, approvalPolicy };
    const r = o.nativeId ? await srv.rpc.call('thread/resume', { threadId: o.nativeId, excludeTurns: true, ...common }) : await srv.rpc.call('thread/start', common);
    return new CodexSession(srv, r.thread.id, r.model, o, sink);
  },
  shutdown() { server?.rpc.proc.kill(); },
};
