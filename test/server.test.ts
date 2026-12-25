import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { ServerEvent } from '../shared/protocol.ts';
process.env.AGENTDOCK_CONFIG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aih-c-')); process.env.AGENTDOCK_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'aih-d-'));
const { Alerts } = await import('../server/alerts.ts');
const { Auth, hashPassword, identityOk, originOk, visitor } = await import('../server/auth.ts');
const { Chats } = await import('../server/chats.ts');
const { Store } = await import('../server/db.ts');
const { Telegram, alertText, usageText } = await import('../server/telegram.ts');
const { alertUrl, readConfig, updateConfig } = await import('../server/config.ts');
const { codeAt, matchCode, newSecret } = await import('../server/totp.ts');
const { domainUrl } = await import('../scripts/access.ts');
const { parseUsage } = await import('../server/adapters/agy.ts');
const { policy } = await import('../server/adapters/codex.ts');
const { ClaudeReader } = await import('../server/adapters/claude.ts');
const { cleanEnv } = await import('../server/util.ts');

const chat = { id: 'claude:1', provider: 'claude' } as any;
function alertRig() {
  let now = 1_000_000; const sent: string[] = [], waiting: any[] = [];
  const a = new Alerts(k => sent.push(k), () => waiting, () => now); a.stop();
  return { a, sent, waiting, tick: (ms: number) => { now += ms; a.check(); } };
}
test('alerts are sent only when no page is visible', () => {
  const r = alertRig(), page = {};
  r.a.raise('finished', chat); assert.deepEqual(r.sent, ['finished']);
  r.a.seen(page, true); r.a.raise('finished', chat); assert.equal(r.sent.length, 1);
  r.a.seen(page, false); r.a.raise('failed', chat); assert.deepEqual(r.sent, ['finished', 'failed']); // hidden tab does not count
});
test('leaving with a request waiting sends it once, and a reload does not', () => {
  const r = alertRig(), page = {}, again = {};
  r.a.seen(page, true); r.waiting.push({ chat, permissionId: 'p1' }); r.a.raise('permission', chat, 'p1');
  r.a.gone(page); r.tick(2000); r.a.seen(again, true); r.tick(2000); assert.deepEqual(r.sent, []);
  r.a.gone(again); r.tick(6000); r.tick(6000); assert.deepEqual(r.sent, ['permission']);
});
test('a finish during a silent connection is still reported', () => {
  const r = alertRig(), page = {};
  r.a.seen(page, true); r.tick(10_000); r.a.raise('finished', chat); assert.equal(r.sent.length, 0);
  r.tick(16_000); assert.deepEqual(r.sent, ['finished']);
});
test('a finish the user saw is not reported later', () => {
  const r = alertRig(), page = {};
  r.a.seen(page, true); r.tick(1000); r.a.raise('finished', chat); r.tick(5000); r.a.seen(page, true); r.a.seen(page, false); r.tick(60_000);
  assert.deepEqual(r.sent, []);
});
test('telegram alerts name only the agent and event', () => {
  assert.equal(alertText('permission', { provider: 'codex' }), 'Codex needs your permission');
});

const secret = newSecret();
const config: any = { access: { tailscale: { port: 1, url: 'https://pc.tail.ts.net', user: 'me@x.com' }, domain: { port: 2, url: 'https://a.example.com' }, local: { port: 3, url: 'http://localhost:3' } }, password: hashPassword('correct horse'), totp: secret, telegram: { token: '' } };
const req = (h: object) => ({ headers: h }) as any;
test('each way checks its own identity, address and origin', () => {
  const owner = { 'tailscale-user-login': 'Me@x.com' };
  assert.ok(identityOk(req(owner), 'tailscale', config));
  for (const h of [{}, { 'tailscale-user-login': 'other@x.com' }]) assert.ok(!identityOk(req(h), 'tailscale', config));
  assert.ok(!identityOk(req({ 'tailscale-user-login': '' }), 'tailscale', { ...config, access: {} }));
  for (const w of ['domain', 'local'] as const) assert.ok(!identityOk(req(owner), w, { ...config, access: {} })); // turned off
  const ok = (h: object, w: any, need = false) => originOk(req(h), w, config, need);
  assert.ok(ok({ host: 'pc.tail.ts.net', origin: 'https://pc.tail.ts.net' }, 'tailscale', true)); assert.ok(ok({ host: 'a.example.com' }, 'domain')); assert.ok(ok({ host: '127.0.0.1:9' }, 'local'));
  assert.ok(!ok({ host: 'pc.tail.ts.net' }, 'domain')); assert.ok(!ok({ host: 'localhost' }, 'domain')); assert.ok(!ok({ host: 'a.example.com' }, 'tailscale')); assert.ok(!ok({ host: 'evil.com' }, 'local'));
  assert.ok(!ok({ host: 'a.example.com', origin: 'https://evil.com' }, 'domain')); assert.ok(!ok({ host: 'a.example.com' }, 'domain', true));
});
test('authenticator codes match the published test values', () => {
  const rfc = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // RFC 6238, SHA-1
  assert.equal(codeAt(rfc, 1), '287082'); assert.equal(codeAt(rfc, Math.floor(1111111109 / 30)), '081804'); assert.equal(codeAt(rfc, Math.floor(20000000000 / 30)), '353130');
  assert.equal(matchCode(rfc, '287 082', 59_000), 1); assert.equal(matchCode(rfc, '287082', 200_000), null); assert.equal(matchCode(rfc, '', 59_000), null);
});
test('login: the domain needs an unused code, and a login stays on its own way', () => {
  const auth = new Auth(new Store(':memory:')), as = (c: string) => req({ cookie: c.split(';')[0] }), code = () => codeAt(secret, Math.floor(Date.now() / 30_000));
  const ts = auth.login('tailscale', 'direct', 'correct horse', '', config)!; assert.match(ts, /HttpOnly; SameSite=Strict.*Secure/);
  assert.ok(auth.loggedIn(as(ts), 'tailscale')); assert.ok(!auth.loggedIn(as(ts), 'domain'));
  assert.equal(auth.login('domain', '1.1.1.1', 'correct horse', '', config), null); assert.equal(auth.login('domain', '1.1.1.1', 'wrong', code(), config), null);
  assert.equal(auth.login('domain', '1.1.1.1', 'correct horse', code(), { ...config, totp: undefined }), null);
  const c = code(), d = auth.login('domain', '1.1.1.1', 'correct horse', c, config)!; assert.ok(auth.loggedIn(as(d), 'domain'));
  assert.equal(auth.login('domain', '1.1.1.1', 'correct horse', c, config), null); // used
  auth.logout(as(d)); assert.ok(!auth.loggedIn(as(d), 'domain'));
});
test('lockout: one visitor cannot lock out others, and made-up addresses do not help', () => {
  const auth = new Auth(new Store(':memory:')), bad = (w: any, v: string) => auth.login(w, v, 'nope', '', config);
  for (let i = 0; i < 5; i++) bad('domain', '6.6.6.6');
  assert.ok(auth.locked('domain', '6.6.6.6')); assert.ok(!auth.locked('domain', '1.1.1.1')); assert.ok(!auth.locked('tailscale', 'direct'));
  assert.equal(visitor(req({ 'x-forwarded-for': '9.9.9.9, 6.6.6.6' })), '6.6.6.6');
  const many = new Auth(new Store(':memory:')); (many as any).failures = Array.from({ length: 60 }, (_, i) => ({ way: 'domain', visitor: `v${i}`, at: Date.now() }));
  assert.ok(many.locked('domain', 'new')); assert.ok(!many.locked('tailscale', 'direct'));
});
test('settings: the first version is still read, and alert links follow the choice', () => {
  const file = path.join(process.env.AGENTDOCK_CONFIG_DIR!, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ port: 4180, publicUrl: 'https://pc', allowedUser: 'me', password: { salt: 's', hash: 'h' }, telegram: { token: '', chatId: 3 } }));
  const c = readConfig(); assert.deepEqual(c.access, { tailscale: { port: 4180, url: 'https://pc', user: 'me' } }); assert.equal(c.telegram.chatId, 3); assert.equal(alertUrl(c), 'https://pc');
  updateConfig(x => { x.access.domain = { port: 1, url: 'https://d' }; x.alertLinks = 'domain'; }); assert.equal(alertUrl(readConfig()), 'https://d');
  updateConfig(x => { delete x.access.domain; }); assert.equal(alertUrl(readConfig()), 'https://pc'); fs.rmSync(file);
  assert.equal(domainUrl('a.example.com'), 'https://a.example.com'); assert.equal(domainUrl('https://a.com:8443/'), 'https://a.com:8443');
  for (const u of ['http://a.com', 'https://a.com/x', 'https://u@a.com', '']) assert.equal(domainUrl(u), null);
});

test('usage, modes and environment', () => {
  const u = parseUsage('Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-29T07:43:42Z\nGemini Models\tFive Hour Limit Remaining\t100%\t2026-12-25T15:04:43Z\n');
  assert.deepEqual(u.windows.map(w => [w.label, w.usedPercent]), [['5 hours', 0], ['Week', 3]]);
  assert.equal(policy('anything unknown').approvalPolicy, 'untrusted');
  process.env.OPENAI_API_KEY = 'x'; process.env.ANTHROPIC_API_KEY = 'x'; const e = cleanEnv(); assert.ok(!e.OPENAI_API_KEY && !e.ANTHROPIC_API_KEY && e.PATH);
});
test('claude history: denied tools and hidden prompts', () => {
  const out = new Map<string, any>(); const r = new ClaudeReader(i => out.set(i.id, i));
  r.user({ uuid: 'u', message: { content: 'hi <system-reminder>secret</system-reminder>' } }, true);
  r.user({ uuid: 'c', message: { content: '<command-name>/x</command-name>' } }, true);
  r.assistant({ id: 'm', content: [{ type: 'tool_use', id: 't', name: 'Write', input: { file_path: '/a', content: 'x' } }] });
  r.user({ message: { content: [{ type: 'tool_result', tool_use_id: 't', is_error: true, content: 'no' }] }, tool_result_meta: [{ permission_decision: { decision: 'reject' } }] }, true);
  assert.equal(out.get('u').text, 'hi'); assert.ok(!out.has('c')); assert.equal(out.get('t').status, 'denied');
});

function fakeRig() {
  const events: ServerEvent[] = [], alerts: string[] = [], answered: any[] = []; let sink: any, opened: any[] = [];
  const adapter: any = { id: 'claude', list: async () => [{ nativeId: 'old', title: 'Old', cwd: '/x', updatedAt: 5 }], history: async () => [{ id: 'h', kind: 'user', text: 'before' }], shutdown() {},
    open: async (o: any, s: any) => { opened.push(o); sink = s; return { nativeId: o.nativeId ?? 'n1', prompt() {}, answer: (...a: any[]) => answered.push(a), interrupt() { s.turnDone({ ok: false, stopped: true }); }, configure: async (c: any) => c.mode !== 'bypassPermissions', close() { s.closed(); } }; } };
  const store = new Store(':memory:');
  const chats = new Chats({ claude: adapter } as any, store, e => events.push(e), k => alerts.push(k));
  return { chats, store, events, alerts, answered, opened, sink: () => sink };
}
test('permission flow, crash and resume', async () => {
  const r = fakeRig();
  await assert.rejects(r.chats.create({ provider: 'claude', kind: 'project', text: 'x' }), /home folder/);
  const c = await r.chats.create({ provider: 'claude', kind: 'general', text: 'hello' });
  r.sink().permission({ id: 'p', title: 'T', options: [{ id: 'allow', label: 'A', tone: 'allow' }] });
  assert.equal((await r.chats.snapshot(c.id)).chat.status, 'waiting');
  await assert.rejects(r.chats.answer(c.id, 'p', 'bogus'), /Unknown/);
  await r.chats.answer(c.id, 'p', 'allow'); assert.equal(r.answered.length, 1);
  await assert.rejects(r.chats.answer(c.id, 'p', 'allow'), /no longer/);
  r.sink().turnDone({ ok: true }); assert.deepEqual(r.alerts, ['permission', 'finished']);
  await r.chats.prompt(c.id, 'more'); r.sink().closed('boom');
  assert.equal(r.store.chat(c.id)!.status, 'interrupted'); assert.equal(r.alerts.at(-1), 'failed');
  await r.chats.prompt(c.id, 'continue'); assert.equal(r.opened.at(-1).nativeId, 'n1');
});
test('terminal sessions are listed and continued; restart marks running chats interrupted', async () => {
  const r = fakeRig(); assert.equal((await r.chats.list()).chats[0].id, 'claude:old');
  await r.chats.prompt('claude:old', 'go on'); assert.equal(r.opened[0].nativeId, 'old');
  await assert.rejects(r.chats.configure('claude:old', { mode: 'bypassPermissions' }), /Wait/);
  await r.chats.stop('claude:old'); assert.equal((await r.chats.snapshot('claude:old')).chat.status, 'idle'); assert.deepEqual(r.alerts, []);
  await r.chats.prompt('claude:old', 'x'); r.store.markInterrupted(); assert.equal(r.store.chat('claude:old')!.status, 'interrupted');
});
test('telegram: links only with the code, ignores strangers, answers /usage', async () => {
  const http = await import('node:http'); const sent: any[] = []; let updates: any[] = [];
  const srv = http.createServer(async (q, s) => { let b = ''; for await (const c of q) b += c; const m = q.url!.split('/').pop(), body = JSON.parse(b); if (m === 'sendMessage') sent.push(body);
    const result = m === 'getMe' ? { username: 'mybot' } : m === 'getUpdates' ? updates.splice(0) : true; setTimeout(() => s.end(JSON.stringify({ ok: true, result })), 15); }).listen(0);
  updateConfig(c => { c.telegram.token = 'T'; c.access = { local: { port: 1, url: 'https://pc' } }; });
  let active: any[] = [], until = 0; const stopped: string[] = [];
  const t = new Telegram({ usage: async () => [{ provider: 'claude', windows: [{ label: 'Week', usedPercent: 50, resetsAt: null }] }], active: () => active, stop: async id => { stopped.push(id); }, today: () => 'Claude: 2 finished', mutedUntil: () => until, mute: u => { until = u; } }, `http://127.0.0.1:${(srv.address() as any).port}`);
  t.start(); const wait = () => new Promise(r => setTimeout(r, 150)); await wait();
  const say = (id: number, text: string) => updates.push({ update_id: Date.now(), message: { text, chat: { id, type: 'private' } } });
  const code = t.pairingLink()!.split('start=')[1];
  say(9, '/usage'); say(9, '/start wrong'); await wait(); assert.equal(sent.length, 0);
  say(7, `/start ${code}`); await wait(); assert.equal(readConfig().telegram.chatId, 7);
  say(9, `/start ${code}`); await wait(); assert.equal(readConfig().telegram.chatId, 7);
  say(7, '/usage'); await wait(); assert.match(sent.at(-1).text, /🟢 <b>Claude<\/b>\n<code>Week █████░░░░░  50%<\/code>/); assert.equal(sent.at(-1).parse_mode, 'HTML');
  await t.alert('permission', { ...chat, title: 'SECRET', cwd: '/secret' }); assert.equal(sent.at(-1).text, 'Claude needs your permission\nhttps://pc/#/chat/claude%3A1');
  const ask = async (text: string) => { say(7, text); await wait(); return sent.at(-1).text as string; };
  assert.match(await ask('/status'), /No agent is working[\s\S]*Claude: 2 finished/); assert.match(await ask('/stop'), /No agent/);
  const at = Date.now() - 12 * 60_000; active = [{ id: 'a', provider: 'claude', waiting: false, since: at }, { id: 'b', provider: 'codex', waiting: true, since: at }];
  assert.match(await ask('/status@mybot'), /🔵 Claude is working \(12 min\)\n🟡 Codex needs your permission/);
  assert.match(await ask('/stop 2'), /Which one/); assert.deepEqual(stopped, []); // a number means nothing until the list was shown
  active = active.slice(1); assert.match(await ask('/stop 1'), /no longer working/); // it was Claude's number
  assert.equal(await ask('/stop 2'), 'Stopping Codex.'); assert.deepEqual(stopped, ['b']);
  assert.match(await ask('/mute soon'), /for how long/); assert.equal(until, 0); assert.match(await ask('/mute 2h'), /Muted until/); assert.ok(Math.abs(until - Date.now() - 7200_000) < 5000);
  assert.match(await ask('/status'), /muted until/); await ask('/unmute'); assert.equal(until, 0);
  const n = sent.length; say(9, '/stop all'); say(9, '/status'); await wait(); assert.equal(sent.length, n); assert.deepEqual(stopped, ['b']);
  t.stop(); srv.closeAllConnections(); srv.close();
});
test('Antigravity app chats: listed, previewed and cloned without touching the app', async () => {
  const { AppChats } = await import('../server/adapters/agy-app.ts'); const { DatabaseSync } = await import('node:sqlite');
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'aih-g-')), id = '11111111-2222-3333-4444-555555555555', conv = path.join(g, 'antigravity/conversations');
  fs.mkdirSync(conv, { recursive: true });
  const s = new DatabaseSync(path.join(g, 'antigravity/conversation_summaries.db'));
  s.exec('PRAGMA journal_mode=WAL; CREATE TABLE conversation_summaries (conversation_id, title, preview, last_modified_time, workspace_uris, nesting_depth, killed)');
  const add = s.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,0)');
  add.run(id, 'My chat', '', '2026-12-25 06:10:39.442706534+00:00', '["file:///home/me/my%20app"]', 0); add.run('sub', 'Subagent', '', '', '[]', 1);
  const c = new DatabaseSync(path.join(conv, `${id}.db`)); c.exec("PRAGMA journal_mode=WAL; CREATE TABLE t (x); INSERT INTO t VALUES ('original')"); // still open, as with the app running
  const app = new AppChats(g, path.join(g, 'tmp')), copy = path.join(g, 'antigravity-cli/conversations', `${id}.db`);
  assert.deepEqual(app.list(), [{ nativeId: id, title: 'My chat', cwd: '/home/me/my app', updatedAt: Date.parse('2026-12-25T06:10:39.442Z'), origin: 'app' }]);
  await app.preview(id, async d => assert.ok(fs.existsSync(path.join(d, 'antigravity-cli/conversations', `${id}.db`))));
  assert.ok(!fs.existsSync(copy)); assert.deepEqual(fs.readdirSync(path.join(g, 'tmp')), []);
  await (await app.import(id))(); assert.ok(app.onlyInApp(id)); // undone after a failed open
  await app.import(id); assert.ok(!app.onlyInApp(id)); assert.equal(app.list().length, 0); assert.equal(fs.statSync(copy).mode & 0o777, 0o600);
  const w = new DatabaseSync(copy); w.exec("UPDATE t SET x='continued'"); w.close();
  await (await app.import(id))(); const r = new DatabaseSync(copy); assert.equal(r.prepare('SELECT x FROM t').get()!.x, 'continued'); r.close(); // never overwritten or removed
  assert.equal(c.prepare('SELECT x FROM t').get()!.x, 'original'); assert.ok(!app.onlyInApp('../../etc/passwd')); c.close(); s.close();
});
test('usage reply: warning colours, time left and escaped errors', () => {
  const now = Date.parse('2026-12-25T10:00:00Z'), w = (label: string, usedPercent: number, mins: number) => ({ label, usedPercent, resetsAt: now + mins * 60_000 });
  const text = usageText([{ provider: 'claude', plan: 'pro', windows: [w('5 hours', 2, 190), w('Week', 92, 3000)] }, { provider: 'codex', windows: [], error: 'a <b> & c' }], now);
  assert.match(text, /🔴 <b>Claude<\/b> · Pro\n<code>5 hours █░░░░░░░░░   2%<\/code>\n<i>resets in 3h 10m/); assert.match(text, /Week {4}█████████░  92%.*\n<i>resets in 2d 2h/); assert.match(text, /a &lt;b&gt; &amp; c/);
});
