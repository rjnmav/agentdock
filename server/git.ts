// The Git panel: see, commit, push and undo changes in a chat's project.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { GitFile, GitStatus } from '../shared/protocol.ts';
import { UserError } from './chats.ts';
import { cleanEnv, clip } from './util.ts';

const MAX_FILES = 500;
function git(cwd: string, args: string[], o: { input?: string; ok?: number[]; timeout?: number } = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile('git', ['--no-optional-locks', '--literal-pathspecs', ...args],
      { cwd, env: { ...cleanEnv(), GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', LC_ALL: 'C.UTF-8' }, maxBuffer: 20_000_000, timeout: o.timeout ?? 20_000 }, (e: any, stdout, stderr) => {
        if (!e || (o.ok ?? []).includes(e.code)) return resolve(stdout);
        reject(new UserError(e.killed ? 'Git took too long and was stopped' : clip((stderr || stdout).trim() || 'Git failed', 1500), 409));
      });
    child.stdin!.on('error', () => {}); child.stdin!.end(o.input ?? '');
  });
}
const PATHS = ['--pathspec-from-file=-', '--pathspec-file-nul'];

async function root(cwd: string) {
  if (!fs.existsSync(cwd)) throw new UserError('This folder no longer exists', 404);
  return (await git(cwd, ['rev-parse', '--show-toplevel']).catch(() => '')).replace(/\n$/, '') || null;
}
export function parseStatus(out: string) {
  const parts = out.split('\0'), files: GitFile[] = [], head: Record<string, string> = {};
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i], f = p.split(' '), rest = (n: number) => f.slice(n).join(' ');
    if (p.startsWith('# ')) head[f[1]] = rest(2);
    else if (p.startsWith('? ')) { if (!p.endsWith('/')) files.push({ path: p.slice(2), state: 'untracked' }); } // a trailing slash is another repository
    else if (p.startsWith('u ')) files.push({ path: rest(10), state: 'conflict' });
    else if (p.startsWith('1 ')) files.push({ path: rest(8), state: f[1].includes('D') ? 'deleted' : f[1].includes('A') ? 'new' : 'changed' });
    else if (p.startsWith('2 ')) files.push({ path: rest(9), state: 'renamed', from: parts[++i] });
  }
  return { files, head };
}
async function read(cwd: string) {
  const top = await root(cwd);
  if (!top) return null;
  const { files, head } = parseStatus(await git(top, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']));
  return { top, files, head, commits: head['branch.oid'] !== '(initial)', branch: head['branch.head'] === '(detached)' ? null : head['branch.head'] };
}
async function open(cwd: string) { const r = await read(cwd); if (!r) throw new UserError('This folder is not in a Git repository', 409); return r; }
async function pushTarget(r: Awaited<ReturnType<typeof open>>) {
  if (!r.branch || !r.commits) return null;
  const upstream = r.head['branch.upstream'];
  if (upstream && r.head['branch.ab']) return { name: upstream, args: [] as string[], ahead: Number(r.head['branch.ab'].match(/\+(\d+)/)![1]), behind: Number(r.head['branch.ab'].match(/-(\d+)/)![1]) };
  const remotes = (await git(r.top, ['remote'])).split('\n').filter(Boolean), remote = remotes.includes('origin') ? 'origin' : remotes[0];
  if (!remote) return null;
  return { name: `${remote}/${r.branch}`, args: ['-u', remote, r.branch], ahead: Number(await git(r.top, ['rev-list', '--count', 'HEAD', '--not', `--remotes=${remote}`])), behind: 0 };
}

export async function gitStatus(cwd: string): Promise<GitStatus> {
  const r = await read(cwd);
  if (!r) return { repo: false };
  const t = await pushTarget(r);
  return { repo: true, root: r.top, branch: r.branch, commits: r.commits, files: r.files.slice(0, MAX_FILES), total: r.files.length, push: t && { to: t.name, ahead: t.ahead, behind: t.behind } };
}
/** Only paths Git itself reports as changed are accepted. */
function pick(files: GitFile[], paths: unknown) {
  if (!Array.isArray(paths) || !paths.length) throw new UserError('Choose at least one file');
  return paths.map(p => files.find(f => f.path === p) ?? (() => { throw new UserError('The list of changes is out of date. Refresh it and try again.', 409); })());
}
const names = (files: GitFile[]) => files.flatMap(f => f.from ? [f.from, f.path] : [f.path]).join('\0');

export async function gitDiff(cwd: string, file: string) {
  const r = await open(cwd), [f] = pick(r.files, [file]), full = path.join(r.top, f.path);
  const opts = ['--no-ext-diff', '--no-textconv', '--no-color'];
  let out: string;
  if (f.state === 'untracked') {
    if ((fs.lstatSync(full, { throwIfNoEntry: false })?.size ?? 0) > 1_000_000) return { path: f.path, patch: 'This new file is too large to show.' };
    out = await git(r.top, ['diff', ...opts, '--no-index', '--', '/dev/null', f.path], { ok: [1] });
  } else {
    const base = r.commits ? 'HEAD' : (await git(r.top, ['hash-object', '-t', 'tree', '--stdin'])).trim();
    out = await git(r.top, ['diff', ...opts, '-M', base, '--', ...(f.from ? [f.from] : []), f.path]);
  }
  const at = out.search(/^@@/m);
  return { path: f.path, patch: at >= 0 ? clip(out.slice(at).replace(/^\\ No newline at end of file\n?/gm, ''), 60_000) : /^Binary files/m.test(out) ? 'This is not a text file.' : 'No text changes.' };
}
export async function gitCommit(cwd: string, paths: unknown, message: string) {
  if (!message.trim()) throw new UserError('Write a commit message');
  const r = await open(cwd), files = pick(r.files, paths);
  if (files.some(f => f.state === 'conflict')) throw new UserError('Resolve the conflicts first', 409);
  const fresh = names(files.filter(f => f.state === 'untracked'));
  if (fresh) await git(r.top, ['add', ...PATHS], { input: fresh });
  // Only the chosen files go in; anything else that was staged stays staged.
  try { await git(r.top, ['commit', '--only', '-m', message.trim(), ...PATHS], { input: names(files), timeout: 120_000 }); }
  catch (e) { if (fresh) await git(r.top, r.commits ? ['reset', '-q', ...PATHS] : ['rm', '-q', '--cached', ...PATHS], { input: fresh }).catch(() => {}); throw e; }
}
export async function gitPush(cwd: string) {
  const t = await pushTarget(await open(cwd));
  if (!t) throw new UserError('There is nowhere to push to. Add a remote or switch to a branch first.', 409);
  await git(cwd, ['push', ...t.args], { timeout: 90_000 });
}
/** Undoing moves the changes into Git's stash, so nothing is lost. Returns an id for putting them back. */
export async function gitUndo(cwd: string, paths: unknown) {
  const r = await open(cwd), files = pick(r.files, paths);
  if (!r.commits) throw new UserError('Undo works after the first commit', 409);
  if (r.files.some(f => f.state === 'conflict')) throw new UserError('Resolve the conflicts first', 409);
  const last = () => git(r.top, ['rev-parse', '-q', '--verify', 'refs/stash'], { ok: [1] }), before = await last();
  await git(r.top, ['stash', 'push', '-q', '--include-untracked', '-m', `AgentDock undo: ${files.length === 1 ? files[0].path : `${files.length} files`}`, ...PATHS], { input: names(files) });
  const id = (await last()).trim();
  if (!id || id === before.trim()) throw new UserError('Git found nothing to undo', 409);
  return { id };
}
export async function gitRestore(cwd: string, id: string) {
  const { top } = await open(cwd), i = (await git(top, ['stash', 'list', '--format=%H'])).split('\n').indexOf(id);
  if (!id || i < 0) throw new UserError('Those changes are no longer in Git’s stash', 404);
  await git(top, ['stash', 'pop', '-q', `stash@{${i}}`]);
}
