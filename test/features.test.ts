import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
const tmp = (p: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
process.env.AGENTDOCK_CONFIG_DIR = tmp('adock-c-'); process.env.AGENTDOCK_DATA_DIR = tmp('adock-d-');
Object.assign(process.env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x' });
const { splitFiles, withFiles } = await import('../shared/protocol.ts');
const { Alerts } = await import('../server/alerts.ts');
const { Chats } = await import('../server/chats.ts');
const { Store } = await import('../server/db.ts');
const git = await import('../server/git.ts');
const { Search } = await import('../server/search.ts');
const { parseSpan } = await import('../server/telegram.ts');
const uploads = await import('../server/uploads.ts');
const { Watch } = await import('../server/watch.ts');

test('attached files survive in the message text, and look-alikes are left alone', () => {
  const files = ['/home/me/data/uploads/0123456789abcdef/my photo.png', '/home/me/data/uploads/0123456789abcdef/a.pdf'];
  assert.deepEqual(splitFiles(withFiles('look\n\nhere', files)), { text: 'look\n\nhere', files });
  for (const t of ['plain', 'x\n\nAttached files:\n- /etc/passwd', 'x\n\nAttached files:\nnothing']) assert.deepEqual(splitFiles(t), { text: t, files: [] });
});
test('uploads: safe names, only real uploads, size limit', async () => {
  assert.equal(uploads.safeName('../../etc/pass\nwd'), 'passwd'); assert.equal(uploads.safeName('..'), 'file'); assert.equal(uploads.safeName('.env'), 'env'); assert.ok(uploads.safeName('x'.repeat(300) + '.png').endsWith('.png'));
  const req = (b: Buffer, headers = {}) => Object.assign(Readable.from([b]), { headers }) as any;
  const u = await uploads.saveUpload(req(Buffer.from('hi')), 'my photo.png'), file = uploads.uploadPath(u.id);
  assert.equal(fs.readFileSync(file, 'utf8'), 'hi'); assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(uploads.pictures([file, '/etc/hosts.png', path.dirname(file) + '/../../index.db']), [{ path: file, type: 'image/png' }]);
  for (const id of ['../../etc/passwd', '0123456789abcdef/../x', '0123456789abcdef/none.png', '']) assert.throws(() => uploads.uploadPath(id), /not found/);
  const count = () => fs.readdirSync(path.join(process.env.AGENTDOCK_DATA_DIR!, 'uploads')).length, before = count();
  await assert.rejects(uploads.saveUpload(req(Buffer.alloc(25_000_001)), 'big'), /25 MB/); assert.equal(count(), before);
});

function repo() {
  const dir = tmp('adock-g-'), sh = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' }), put = (f: string, t: string) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), t); };
  sh('init', '-q', '-b', 'main');
  return { dir, sh, put, read: (f: string) => fs.readFileSync(path.join(dir, f), 'utf8'), status: async () => { const s = await git.gitStatus(dir); assert.ok(s.repo); return s; } };
}
test('git: first commit, chosen files only, diffs and odd names', async () => {
  const r = repo(); assert.deepEqual(await git.gitStatus(tmp('adock-n-')), { repo: false });
  r.put('a.txt', 'one\n'); r.put('odd name é\t*.txt', 'x\n'); let s = await r.status(); assert.equal(s.commits, false); assert.equal(s.total, 2); assert.equal(s.push, null);
  assert.match((await git.gitDiff(r.dir, 'odd name é\t*.txt')).patch, /\+x/);
  await assert.rejects(git.gitUndo(r.dir, ['a.txt']), /first commit/);
  await git.gitCommit(r.dir, ['a.txt'], '-first'); assert.equal(r.sh('log', '--format=%s').trim(), '-first'); assert.equal((await r.status()).total, 1);
  await git.gitCommit(r.dir, ['odd name é\t*.txt'], 'two'); assert.equal((await r.status()).total, 0);
  // renamed, deleted, staged-but-not-chosen
  r.put('keep.txt', 'staged\n'); r.sh('add', 'keep.txt'); r.put('sub/b.txt', 'b\n'.repeat(20)); await git.gitCommit(r.dir, ['sub/b.txt'], 'b'); r.sh('mv', 'sub/b.txt', 'sub/c.txt'); fs.rmSync(path.join(r.dir, 'a.txt'));
  s = await r.status(); assert.deepEqual(Object.fromEntries(s.files.map(f => [f.path, f.state])), { 'keep.txt': 'new', 'sub/c.txt': 'renamed', 'a.txt': 'deleted' });
  assert.match((await git.gitDiff(r.dir, 'a.txt')).patch, /-one/);
  await git.gitCommit(path.join(r.dir, 'sub'), ['sub/c.txt', 'a.txt'], 'move'); s = await r.status(); assert.deepEqual(s.files.map(f => f.path), ['keep.txt']); assert.equal(r.sh('diff', '--cached', '--name-only').trim(), 'keep.txt');
  for (const p of [['../x'], ['nope.txt'], [], 'keep.txt']) await assert.rejects(git.gitCommit(r.dir, p, 'm')); await assert.rejects(git.gitDiff(r.dir, '/etc/passwd'), /out of date/);
});
test('git: a commit refused by a hook leaves new files as they were', async () => {
  const r = repo(); r.put('a', '1'); await git.gitCommit(r.dir, ['a'], 'a'); r.put('.git/hooks/pre-commit', '#!/bin/sh\necho no way >&2; exit 1\n'); fs.chmodSync(path.join(r.dir, '.git/hooks/pre-commit'), 0o755);
  r.put('b', '2'); await assert.rejects(git.gitCommit(r.dir, ['b'], 'b'), /no way/); assert.deepEqual((await r.status()).files, [{ path: 'b', state: 'untracked' }]);
});
test('git: undo touches only the chosen files and can be put back', async () => {
  const r = repo(); r.put('a', '1\n'); r.put('b', '1\n'); await git.gitCommit(r.dir, ['a', 'b'], 'init');
  r.put('a', 'changed\n'); r.put('b', 'other\n'); r.put('new', 'n\n'); r.put('new2', 'n\n');
  const u = await git.gitUndo(r.dir, ['a', 'new']); assert.equal(r.read('a'), '1\n'); assert.ok(!fs.existsSync(path.join(r.dir, 'new'))); assert.equal(r.read('b'), 'other\n'); assert.equal(r.read('new2'), 'n\n');
  await git.gitUndo(r.dir, ['new2']); // a later undo moves the first one down the stash
  await git.gitRestore(r.dir, u.id); assert.equal(r.read('a'), 'changed\n'); assert.equal(r.read('new'), 'n\n'); await assert.rejects(git.gitRestore(r.dir, u.id), /no longer/);
});
test('git: push, with and without an upstream', async () => {
  const r = repo(), bare = tmp('adock-b-'); execFileSync('git', ['init', '-q', '--bare', bare]);
  r.put('a', '1'); await git.gitCommit(r.dir, ['a'], 'a'); await assert.rejects(git.gitPush(r.dir), /nowhere/); r.sh('remote', 'add', 'origin', bare);
  assert.deepEqual((await r.status()).push, { to: 'origin/main', ahead: 1, behind: 0 }); await git.gitPush(r.dir); assert.equal((await r.status()).push!.ahead, 0);
  r.put('a', '2'); await git.gitCommit(r.dir, ['a'], 'b'); assert.equal((await r.status()).push!.ahead, 1); await git.gitPush(r.dir); assert.equal(execFileSync('git', ['log', '--format=%s', 'main'], { cwd: bare, encoding: 'utf8' }), 'b\na\n');
});

function rig(store = new Store(':memory:')) {
  const events: any[] = [], alerts: string[] = [], prompts: string[] = []; let sink: any;
  const adapter: any = { id: 'claude', list: async () => [], history: async () => [], shutdown() {}, open: async (_: any, s: any) => { sink = s; return { nativeId: 'n', prompt(t: string) { prompts.push(t); }, interrupt() { s.turnDone({ ok: false, stopped: true }); }, configure: async () => true, close() { s.closed(); } }; } };
  const chats = new Chats({ claude: adapter } as any, store, e => events.push(e), k => alerts.push(k));
  return { store, chats, events, alerts, prompts, done: async (r: object) => { sink.turnDone(r); await new Promise(r => setImmediate(r)); } };
}
test('queue: sent in order after success, held after stop, failure and restart', async () => {
  const r = rig(), c = await r.chats.create({ provider: 'claude', kind: 'general', text: 'one' }), q = async () => (await r.chats.snapshot(c.id)).queue.map(x => x.text);
  for (const t of ['two', 'three', 'four', 'five']) await r.chats.prompt(c.id, t);
  assert.deepEqual(r.prompts, ['one']); assert.equal(r.events.at(-1).type, 'queue');
  await r.done({ ok: true }); assert.deepEqual(r.prompts, ['one', 'two']); assert.deepEqual(r.alerts, []); // not finished yet
  await r.chats.stop(c.id); assert.deepEqual(await q(), ['three', 'four', 'five']); assert.equal(r.prompts.length, 2);
  await r.chats.resumeQueue(c.id); await new Promise(r => setImmediate(r)); assert.equal(r.prompts.at(-1), 'three');
  await r.done({ ok: false, error: 'x' }); assert.deepEqual(await q(), ['four', 'five']); assert.deepEqual(r.alerts, ['failed']);
  await r.chats.prompt(c.id, 'fix'); const id = (await r.chats.snapshot(c.id)).queue[0].id; await r.chats.unqueue(c.id, id); await assert.rejects(r.chats.unqueue(c.id, id), /already/);
  r.chats.shutdown(); assert.equal(r.alerts.length, 1); // stopping the server is not a failure
  const again = rig(r.store); assert.equal(again.chats.interrupted, 1); assert.deepEqual((await again.chats.snapshot(c.id)).queue.map(x => x.text), ['five']); assert.deepEqual(again.prompts, []);
  assert.deepEqual(r.store.counts(0), [{ provider: 'claude', kind: 'failed', n: 1 }, { provider: 'claude', kind: 'finished', n: 1 }].map(x => Object.assign(Object.create(null), x)));
});
test('mute holds requests and drops the rest; one reminder after 30 minutes', () => {
  let now = 1e6, muted = true, remind = true; const sent: string[] = [], waiting: any[] = [], chat: any = { id: 'x' }, a = new Alerts(k => sent.push(k), () => waiting, () => now, () => muted, () => remind); a.stop();
  waiting.push({ chat, permissionId: 'p' }); a.raise('permission', chat, 'p'); a.raise('finished', chat); a.check(); assert.deepEqual(sent, []);
  muted = false; a.check(); assert.deepEqual(sent, ['permission']); now += 29 * 60_000; a.check(); assert.equal(sent.length, 1);
  now += 2 * 60_000; a.check(); now += 90 * 60_000; a.check(); assert.deepEqual(sent, ['permission', 'reminder']);
  waiting[0] = { chat, permissionId: 'q' }; a.check(); waiting.length = 0; now += 60 * 60_000; a.check(); assert.deepEqual(sent, ['permission', 'reminder', 'permission']);
  assert.deepEqual(['30m', '2h', '1D', '7d', '8d', '0m', 'x', '2'].map(parseSpan), [1800e3, 7200e3, 86400e3, 604800e3, null, null, null, null]);
});
test('watch: limit warning once, reset, disk, restart and daily summary, never while a page is open', async () => {
  let now = new Date(2026, 0, 5, 12).getTime(), quiet = false, pct = 70, resetsAt = now + 3600_000, disk = 50; const sent: string[] = [], kv = new Map<string, string>([['restartNotice', '1']]);
  const w = new Watch({ usage: async () => [{ provider: 'claude', windows: [{ label: '5 hours', usedPercent: pct, resetsAt }] }], diskUsed: async () => disk, quiet: () => quiet, send: async t => { sent.push(t); return true; }, get: k => kv.get(k), set: (k, v) => { kv.set(k, v); }, now: () => now,
    settings: () => ({ limits: true, reminders: true, computer: true, summary: true, summaryAt: '21:00' }), counts: () => [{ provider: 'claude', kind: 'finished', n: 3 }] });
  const go = async (mins: number) => { now += mins * 60_000; sent.length = 0; await w.tick(); return [...sent]; };
  w.start(2); w.stop(); assert.match((await go(0)).join(), /restarted\. 2 agents were interrupted/); assert.deepEqual(await go(11), []);
  pct = 83; quiet = true; assert.deepEqual(await go(11), []); quiet = false; assert.match((await go(1)).join(), /🟡 Claude \(5 hours\): 83% used, resets in/); pct = 95; assert.deepEqual(await go(11), []);
  now = resetsAt + 1000; pct = 1; resetsAt = now + 5 * 3600_000; assert.match((await go(0)).join(), /the limit has reset/); assert.deepEqual(await go(11), []);
  disk = 93; assert.match((await go(11)).join(), /disk is 93% full/); assert.deepEqual(await go(11), []);
  now = new Date(2026, 0, 5, 21, 1).getTime(); const s = (await go(0)).join(); assert.match(s, /Claude: 3 finished/); assert.match(s, /99% \(5 hours\)/); assert.ok(!(await go(5)).join().includes('Today'));
});
test('search: finds words inside messages, follows changes and forgets missing chats', async () => {
  let chats: any[] = [{ id: 'claude:1', provider: 'claude', updatedAt: 1, status: 'idle' }, { id: 'agy:2', provider: 'agy', updatedAt: 1, status: 'idle' }], text = 'Fix the lighthouse bug'; let reads = 0;
  const s = new Search(async () => ({ chats, errors: {} }), async c => { reads++; if (c.id === 'agy:2') throw new Error('expected in this test'); return [{ id: 'i1', kind: 'user', text }, { id: 'i2', kind: 'notice', text: 'hidden words' }]; }, ':memory:');
  assert.ok((await s.find('light')).pending >= 1); await s.idle();
  const f = await s.find('LIGHTh bug'); assert.equal(f.results[0].itemId, 'i1'); assert.match(f.results[0].snippet, /\u0001lighthouse\u0002/); assert.equal(f.pending, 0); assert.equal(reads, 2); // the failed one is not retried at once
  for (const q of ['hidden', '"', 'a" OR "b', '*', 'NEAR(', 'lighthouse zebra']) assert.deepEqual((await s.find(q)).results, []);
  text = 'zebra'; chats = [{ ...chats[0], updatedAt: 2 }]; await s.find('zebra'); await s.idle(); assert.equal((await s.find('zebra')).results.length, 1); assert.equal((await s.find('lighthouse')).results.length, 0);
  chats = []; assert.equal((await s.find('zebra')).results.length, 0); s.stop();
});
