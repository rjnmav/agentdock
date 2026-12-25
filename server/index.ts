import fs from 'node:fs';
import { statfs } from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { PROVIDERS, PROVIDER_NAMES, withFiles, type ClientEvent, type ProviderId, type ProviderInfo, type ServerEvent, type Usage } from '../shared/protocol.ts';
import { agy } from './adapters/agy.ts';
import { claude } from './adapters/claude.ts';
import { codex } from './adapters/codex.ts';
import { Alerts } from './alerts.ts';
import { Auth, identityOk, originOk, visitor } from './auth.ts';
import { Chats, UserError } from './chats.ts';
import { notifySettings, readConfig, updateConfig, WAYS, type Way } from './config.ts';
import { Store } from './db.ts';
import { browse, terminalAgents } from './folders.ts';
import { gitCommit, gitDiff, gitPush, gitRestore, gitStatus, gitUndo } from './git.ts';
import { Search } from './search.ts';
import { Telegram } from './telegram.ts';
import { saveUpload, sendUpload, uploadPath } from './uploads.ts';
import { errorText } from './util.ts';
import { command } from './version.ts';
import { countText, midnight, Watch } from './watch.ts';

const DIST = path.join(import.meta.dirname, '../web/dist');
const adapters = { claude, codex, agy };
const store = new Store();
const auth = new Auth(store);
const sockets = new Map<WebSocket, Set<string>>();

function emit(e: ServerEvent) {
  const id = e.type === 'chat' ? null : 'chatId' in e ? e.chatId : null;
  const data = JSON.stringify(e);
  for (const [ws, subs] of sockets) if ((id === null || subs.has(id!)) && ws.readyState === ws.OPEN) ws.send(data);
}
const mutedUntil = () => Number(store.get('muteUntil') ?? 0);
const telegram = new Telegram({ usage: allUsage, active: () => chats.active(), stop: id => chats.stop(id), today: () => countText(store.counts(midnight(Date.now()))), mutedUntil, mute: t => store.set('muteUntil', String(t)) });
const chats: Chats = new Chats(adapters, store, emit, (kind, chat, permissionId) => alerts.raise(kind, chat, permissionId));
const alerts = new Alerts((kind, chat) => void telegram.alert(kind, chat), () => chats.waiting(), Date.now, () => mutedUntil() > Date.now(), () => notifySettings(readConfig()).reminders);
const search = new Search(() => chats.list(), c => chats.history(c));
const watch = new Watch({ usage: allUsage, quiet: () => alerts.quiet(), send: t => telegram.push(t), settings: () => notifySettings(readConfig()), get: k => store.get(k), set: (k, v) => store.set(k, v), counts: t => store.counts(t),
  diskUsed: async () => { const s = await statfs(os.homedir()); return 100 * (1 - s.bavail / s.blocks); } });

/** Remembers a slow answer for a while, and shares one in-flight request. */
function cached<T>(ttl: number, load: () => Promise<T>, keep: (v: T) => boolean) {
  let at = 0, value: T, loading: Promise<T> | null = null;
  return () => {
    if (at && Date.now() - at < ttl) return Promise.resolve(value);
    loading ??= load().then(v => { value = v; at = keep(v) ? Date.now() : 0; return v; }).finally(() => { loading = null; });
    return loading;
  };
}
/** People may have only one or two of the agents. */
const here = () => PROVIDERS.filter(p => adapters[p].installed!());
const infos = PROVIDERS.map(p => cached<ProviderInfo>(3600_000, () => adapters[p].info().catch(e => ({ id: p, name: PROVIDER_NAMES[p], models: [], modes: [], defaultMode: '', error: errorText(e) })), v => !v.error));
const usages = PROVIDERS.map(p => cached<Usage>(30_000, () => adapters[p].usage().catch(e => ({ provider: p, windows: [], error: errorText(e) })), v => !v.error));
function allUsage() { return Promise.all(here().map(p => usages[PROVIDERS.indexOf(p)]())); }

async function body(req: IncomingMessage): Promise<any> {
  let size = 0; const parts: Buffer[] = [];
  for await (const c of req) { size += c.length; if (size > 1_000_000) throw new UserError('Message is too long', 413); parts.push(c); }
  try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (v && typeof v === 'object') return v; } catch { /* below */ }
  throw new UserError('Invalid request');
}
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
/** The message with its attached files, which must have been uploaded here. */
function messageText(b: any) {
  const files = Array.isArray(b.files) ? b.files.slice(0, 20).map((f: unknown) => uploadPath(String(f))) : [], text = (str(b.text) ?? '').trim();
  return withFiles(text || (files.length ? 'Look at the attached files.' : ''), files);
}
const HANDLED = Symbol('the response was already sent');
const strOrNull = (v: unknown) => (v === null ? null : str(v));

async function api(req: IncomingMessage, res: ServerResponse, url: URL, way: Way): Promise<unknown> {
  const config = readConfig(), route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/me') return { loggedIn: auth.loggedIn(req, way), passwordSet: !!config.password, needsCode: auth.needsCode(way) };
  if (route === 'POST /api/login') {
    const who = visitor(req), b = await body(req);
    if (auth.locked(way, who)) throw new UserError('Too many failed attempts. Try again in 15 minutes.', 429);
    const cookie = auth.login(way, who, str(b.password) ?? '', str(b.code) ?? '', config);
    if (!cookie) throw new UserError(auth.needsCode(way) ? 'Wrong password or code. Each code works only once.' : 'Wrong password', 401);
    res.setHeader('Set-Cookie', cookie); return { ok: true };
  }
  if (!auth.loggedIn(req, way)) throw new UserError('Log in first', 401);
  if (route === 'POST /api/logout') { auth.logout(req); return { ok: true }; }
  if (route === 'GET /api/providers') return Promise.all(here().map(p => infos[PROVIDERS.indexOf(p)]()));
  if (route === 'GET /api/usage') return allUsage();
  if (route === 'GET /api/chats') return chats.list();
  if (route === 'GET /api/folders') return browse(url.searchParams.get('path') ?? undefined);
  if (route === 'GET /api/folder-use') {
    const cwd = url.searchParams.get('path') ?? '';
    return { agents: chats.sharing(cwd, url.searchParams.get('chat') ?? undefined), terminals: await terminalAgents(cwd) };
  }
  if (route === 'POST /api/uploads') return saveUpload(req, url.searchParams.get('name') ?? '');
  if (req.method === 'GET' && url.pathname.startsWith('/api/uploads/')) { sendUpload(res, decodeURIComponent(url.pathname.slice(13))); return HANDLED; }
  if (route === 'GET /api/search') return search.find((url.searchParams.get('q') ?? '').slice(0, 200));
  if (route === 'GET /api/prompts') return store.prompts();
  if (route === 'POST /api/prompts') {
    const b = await body(req), text = str(b.text)?.trim(), title = str(b.title)?.trim();
    if (!text || !title) throw new UserError('Give the prompt a name and some text');
    store.savePrompt({ id: Number.isInteger(b.id) ? b.id : undefined, title: title.slice(0, 80), text }); return store.prompts();
  }
  if (route === 'POST /api/prompts/delete') { store.removePrompt(Number((await body(req)).id)); return store.prompts(); }
  if (route === 'GET /api/telegram') return telegram.status();
  if (route === 'POST /api/telegram/notify') {
    const b = await body(req), change: Record<string, unknown> = {};
    for (const k of ['limits', 'reminders', 'computer', 'summary']) if (typeof b[k] === 'boolean') change[k] = b[k];
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(str(b.summaryAt) ?? '')) change.summaryAt = b.summaryAt;
    updateConfig(c => { c.telegram.notify = { ...c.telegram.notify, ...change }; }); return telegram.status();
  }
  if (route === 'POST /api/telegram/link') return { link: telegram.pairingLink() };
  if (route === 'POST /api/chats') {
    const b = await body(req);
    return chats.create({ provider: b.provider as ProviderId, kind: b.kind === 'general' ? 'general' : 'project', cwd: str(b.cwd), homeConfirmed: b.homeConfirmed === true, model: strOrNull(b.model), effort: strOrNull(b.effort), mode: str(b.mode), text: messageText(b) });
  }
  const g = url.pathname.match(/^\/api\/chats\/([^/]+)\/git(?:\/(diff|commit|push|undo|restore))?$/);
  if (g) {
    const cwd = await chats.folder(decodeURIComponent(g[1]));
    if (req.method === 'GET') { if (!g[2]) return gitStatus(cwd); if (g[2] === 'diff') return gitDiff(cwd, url.searchParams.get('path') ?? ''); }
    else if (req.method === 'POST') {
      const b = await body(req);
      if (g[2] === 'commit') { await gitCommit(cwd, b.paths, str(b.message) ?? ''); return { ok: true }; }
      if (g[2] === 'push') { await gitPush(cwd); return { ok: true }; }
      if (g[2] === 'undo') return gitUndo(cwd, b.paths);
      if (g[2] === 'restore') { await gitRestore(cwd, str(b.id) ?? ''); return { ok: true }; }
    }
  }
  const m = url.pathname.match(/^\/api\/chats\/([^/]+)\/(prompt|answer|stop|settings|unqueue|resume-queue)$/);
  if (m && req.method === 'POST') {
    const id = decodeURIComponent(m[1]), b = await body(req);
    if (m[2] === 'prompt') await chats.prompt(id, messageText(b));
    else if (m[2] === 'answer') await chats.answer(id, str(b.permission) ?? '', str(b.option) ?? '', b.answers);
    else if (m[2] === 'stop') await chats.stop(id);
    else if (m[2] === 'unqueue') await chats.unqueue(id, Number(b.queued));
    else if (m[2] === 'resume-queue') await chats.resumeQueue(id);
    else {
      const change: Record<string, any> = {};
      if (str(b.mode)) change.mode = b.mode;
      for (const k of ['model', 'effort']) if (strOrNull(b[k]) !== undefined) change[k] = b[k];
      await chats.configure(id, change);
    }
    return { ok: true };
  }
  throw new UserError('Not found', 404);
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2' };
function serveFile(res: ServerResponse, pathname: string) {
  let file = path.join(DIST, path.normalize(decodeURIComponent(pathname)));
  if (!file.startsWith(DIST + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(503).end('The page is not built yet. Run: npm run build'); return; }
  res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
  res.setHeader('Cache-Control', pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  fs.createReadStream(file).pipe(res);
}

const handle = (way: Way) => async (req: IncomingMessage, res: ServerResponse) => {
  // img-src blocks remote pictures, so text an agent writes cannot call out from your browser.
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  const json = (status: number, v: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(v)); };
  try {
    const config = readConfig(), url = new URL(req.url ?? '/', 'http://local');
    if (way === 'domain') {
      const base = config.access.domain?.url;
      if (base && req.headers['x-forwarded-proto'] === 'http') { res.writeHead(308, { Location: base + '/' }).end(); return; }
      res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    }
    if (!originOk(req, way, config, req.method !== 'GET') || !identityOk(req, way, config)) {
      return json(403, { error: way === 'tailscale' ? 'Open this page through its Tailscale address, signed in as the owner.' : 'This address is not set up for AgentDock. Check the address and that your proxy passes the Host header on.' });
    }
    if (!url.pathname.startsWith('/api/')) return req.method === 'GET' ? serveFile(res, url.pathname) : json(405, { error: 'Not allowed' });
    const out = await api(req, res, url, way);
    if (out !== HANDLED) json(200, out);
  } catch (e) {
    if (e instanceof URIError) return json(400, { error: 'Invalid address' });
    if (!(e instanceof UserError)) console.error(e);
    if (!res.headersSent) json(e instanceof UserError ? e.status : 500, { error: errorText(e) }); else res.end();
  }
};

const wss = new WebSocketServer({ noServer: true, maxPayload: 100_000 });
const upgrade = (way: Way) => (req: IncomingMessage, socket: Duplex, head: Buffer) => {
  const config = readConfig();
  if (req.url !== '/ws' || !originOk(req, way, config, true) || !identityOk(req, way, config) || !auth.loggedIn(req, way)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  wss.handleUpgrade(req, socket, head, ws => {
    const subs = new Set<string>(); let alive = true;
    sockets.set(ws, subs);
    const beat = setInterval(() => { if (!alive || !auth.loggedIn(req, way) || !readConfig().access[way]) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => {});
    ws.on('close', () => { clearInterval(beat); sockets.delete(ws); alerts.gone(ws); });
    ws.on('message', async raw => {
      let e: ClientEvent; try { e = JSON.parse(String(raw)); } catch { return; }
      alive = true;
      if (e.type === 'presence') alerts.seen(ws, e.visible === true);
      else if (e.type === 'unsubscribe') subs.delete(e.chatId);
      else if (e.type === 'subscribe') {
        const chatId = String(e.chatId);
        try { const s = await chats.snapshot(chatId); subs.add(chatId); if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(s)); }
        catch (err) { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'error', chatId, message: errorText(err) } satisfies ServerEvent)); }
      }
    });
  });
};

const { access } = readConfig();
const servers = WAYS.filter(w => access[w]).map(way => {
  const { port, url } = access[way]!;
  const server = http.createServer(handle(way));
  server.on('upgrade', upgrade(way));
  server.on('error', e => { console.error(errorText(e)); process.exit(1); });
  server.listen(port, '127.0.0.1', () => console.log(`${way}: ${url} (127.0.0.1:${port})`));
  return server;
});
if (!servers.length) { console.log(`No way to connect is on yet. Run: ${command('access')}`); setInterval(() => {}, 2 ** 30); } // stay up, or systemd would keep restarting it
telegram.start(); watch.start(chats.interrupted);
setTimeout(() => void search.update().catch(e => console.error('Search:', errorText(e))), 20_000).unref();
function stop() { telegram.stop(); watch.stop(); search.stop(); chats.shutdown(); for (const ws of sockets.keys()) ws.terminate(); for (const s of servers) s.close(); setTimeout(() => { store.close(); process.exit(0); }, 1500); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('unhandledRejection', e => console.error('Unhandled:', e));
