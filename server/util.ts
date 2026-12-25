import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createPatch } from 'diff';
import type { Diff } from '../shared/protocol.ts';

/** Subscriptions only: no API keys, and no variables from a Claude session that may have started us. */
export function cleanEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^(CLAUDE|ANTHROPIC_)/.test(k) || ['OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'].includes(k)) delete env[k];
  }
  return env;
}

/** Is this program installed where the server can start it? */
export const onPath = (cmd: string) => (process.env.PATH ?? '').split(':').some(d => { try { fs.accessSync(path.join(d, cmd), fs.constants.X_OK); return true; } catch { return false; } });

export const clip = (s: string, n = 20_000) => (s.length > n ? s.slice(0, n) + `\n… ${s.length - n} more characters` : s);
export const firstLine = (s: string, n = 90) => { const l = s.trim().split('\n')[0] ?? ''; return l.length > n ? l.slice(0, n - 1) + '…' : l; };
export const errorText = (e: unknown) => (e instanceof Error ? e.message : typeof e === 'string' ? e : JSON.stringify(e));

export function makeDiff(file: string, before: string, after: string): Diff {
  const patch = createPatch(file, before, after, '', '', { context: 3 });
  return { path: file, patch: clip(patch.slice(patch.indexOf('@@')).replace(/\\ No newline at end of file\n?/g, ''), 60_000) };
}

export function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let t: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not answer in ${ms / 1000}s`)), ms); })]).finally(() => clearTimeout(t));
}

/** Child process that speaks one JSON object per line. */
export class JsonProcess {
  readonly child: ChildProcessWithoutNullStreams;
  exited = false;
  private errTail = '';
  constructor(cmd: string, args: string[], cwd: string | undefined, onMessage: (m: any) => void, onExit: (reason: string) => void) {
    this.child = spawn(cmd, args, { cwd, env: cleanEnv() });
    this.child.stderr.on('data', d => { this.errTail = (this.errTail + d).slice(-2000); });
    this.child.stdin.on('error', () => {});
    createInterface({ input: this.child.stdout }).on('line', line => {
      let m; try { m = JSON.parse(line); } catch { return; }
      try { onMessage(m); } catch (e) { console.error(`[${cmd}] could not handle a message:`, e); }
    });
    const finish = (reason: string) => { if (!this.exited) { this.exited = true; onExit(reason); } };
    this.child.on('error', e => finish(`${cmd} could not start: ${e.message}`));
    this.child.on('close', code => finish(`${cmd} stopped (code ${code})${this.errTail ? ': ' + this.errTail.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-400) : ''}`));
  }
  send(o: unknown) { if (!this.exited) this.child.stdin.write(JSON.stringify(o) + '\n'); }
  kill() {
    if (this.exited) return;
    this.child.stdin.end();
    this.child.kill('SIGTERM');
    setTimeout(() => { if (!this.exited) this.child.kill('SIGKILL'); }, 4000).unref();
  }
}

/** JSON-RPC in both directions, as used by Codex app-server and ACP. */
export class Rpc {
  readonly proc: JsonProcess;
  readonly closed: Promise<void>;
  private nextId = 0;
  private waiting = new Map<number, { resolve(v: any): void; reject(e: Error): void }>();
  private versioned: boolean;
  constructor(cmd: string, args: string[], cwd: string | undefined, versioned: boolean, on: {
    request(id: number | string, method: string, params: any): void; notify(method: string, params: any): void; exit(reason: string): void;
  }) {
    this.versioned = versioned;
    let gone!: () => void; this.closed = new Promise(r => { gone = r; });
    this.proc = new JsonProcess(cmd, args, cwd, m => {
      if (m.method && m.id !== undefined) on.request(m.id, m.method, m.params);
      else if (m.method) on.notify(m.method, m.params);
      else {
        const w = this.waiting.get(m.id); this.waiting.delete(m.id);
        if (m.error) w?.reject(new Error(m.error.data?.message ?? m.error.message ?? 'Unknown error')); else w?.resolve(m.result);
      }
    }, reason => {
      for (const w of this.waiting.values()) w.reject(new Error(reason));
      this.waiting.clear(); gone(); on.exit(reason);
    });
  }
  private send(o: object) { this.proc.send(this.versioned ? { jsonrpc: '2.0', ...o } : o); }
  call<T = any>(method: string, params: unknown, timeout = 45_000): Promise<T> {
    if (this.proc.exited) return Promise.reject(new Error('The agent process is not running'));
    const id = ++this.nextId;
    const p = new Promise<T>((resolve, reject) => this.waiting.set(id, { resolve, reject }));
    this.send({ id, method, params });
    return timeout ? withTimeout(p, timeout, method) : p;
  }
  notify(method: string, params: unknown) { this.send({ method, params }); }
  reply(id: number | string, result: unknown) { this.send({ id, result }); }
  replyError(id: number | string, message: string) { this.send({ id, error: { code: -32601, message } }); }
}
