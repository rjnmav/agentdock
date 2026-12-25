import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { PROVIDERS, PROVIDER_NAMES, type ClientEvent, type ProviderId, type ProviderInfo, type ServerEvent, type Usage } from '../shared/protocol.ts';
import { agy } from './adapters/agy.ts';
import { claude } from './adapters/claude.ts';
import { codex } from './adapters/codex.ts';
import { Alerts } from './alerts.ts';
import { Auth, identityOk, originOk } from './auth.ts';
import { Chats, UserError } from './chats.ts';
import { readConfig } from './config.ts';
import { Store } from './db.ts';
import { browse, terminalAgents } from './folders.ts';
import { Telegram } from './telegram.ts';
import { errorText } from './util.ts';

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
const telegram = new Telegram(allUsage);
const chats: Chats = new Chats(adapters, store, emit, (kind, chat, permissionId) => alerts.raise(kind, chat, permissionId));
const alerts = new Alerts((kind, chat) => void telegram.alert(kind, chat), () => chats.waiting());

/** Remembers a slow answer for a while, and shares one in-flight request. */
function cached<T>(ttl: number, load: () => Promise<T>, keep: (v: T) => boolean) {
  let at = 0, value: T, loading: Promise<T> | null = null;
  return () => {
    if (at && Date.now() - at < ttl) return Promise.resolve(value);
    loading ??= load().then(v => { value = v; at = keep(v) ? Date.now() : 0; return v; }).finally(() => { loading = null; });
    return loading;
  };
}
const infos = PROVIDERS.map(p => cached<ProviderInfo>(3600_000, () => adapters[p].info().catch(e => ({ id: p, name: PROVIDER_NAMES[p], models: [], modes: [], defaultMode: '', error: errorText(e) })), v => !v.error));
const usages = PROVIDERS.map(p => cached<Usage>(30_000, () => adapters[p].usage().catch(e => ({ provider: p, windows: [], error: errorText(e) })), v => !v.error));
function allUsage() { return Promise.all(usages.map(u => u())); }

async function body(req: IncomingMessage): Promise<any> {
  let size = 0; const parts: Buffer[] = [];
  for await (const c of req) { size += c.length; if (size > 1_000_000) throw new UserError('Message is too long', 413); parts.push(c); }
  try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); if (v && typeof v === 'object') return v; } catch { /* below */ }
  throw new UserError('Invalid request');
}
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const strOrNull = (v: unknown) => (v === null ? null : str(v));

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const config = readConfig(), route = `${req.method} ${url.pathname}`;
  if (route === 'GET /api/me') return { loggedIn: auth.loggedIn(req), passwordSet: !!config.password };
  if (route === 'POST /api/login') {
    if (auth.locked()) throw new UserError('Too many wrong passwords. Try again in 15 minutes.', 429);
    const cookie = auth.login(str((await body(req)).password) ?? '', config);
    if (!cookie) throw new UserError('Wrong password', 401);
    res.setHeader('Set-Cookie', cookie); return { ok: true };
  }
  if (!auth.loggedIn(req)) throw new UserError('Log in first', 401);
  if (route === 'POST /api/logout') { auth.logout(req); return { ok: true }; }
  if (route === 'GET /api/providers') return Promise.all(infos.map(i => i()));
  if (route === 'GET /api/usage') return allUsage();
  if (route === 'GET /api/chats') return chats.list();
  if (route === 'GET /api/folders') return browse(url.searchParams.get('path') ?? undefined);
  if (route === 'GET /api/folder-use') {
    const cwd = url.searchParams.get('path') ?? '';
    return { agents: chats.sharing(cwd, url.searchParams.get('chat') ?? undefined), terminals: await terminalAgents(cwd) };
  }
  if (route === 'GET /api/telegram') return telegram.status();
  if (route === 'POST /api/telegram/link') return { link: telegram.pairingLink() };
  if (route === 'POST /api/chats') {
    const b = await body(req);
    return chats.create({ provider: b.provider as ProviderId, kind: b.kind === 'general' ? 'general' : 'project', cwd: str(b.cwd), homeConfirmed: b.homeConfirmed === true, model: strOrNull(b.model), effort: strOrNull(b.effort), mode: str(b.mode), text: str(b.text) ?? '' });
  }
  const m = url.pathname.match(/^\/api\/chats\/([^/]+)\/(prompt|answer|stop|settings)$/);
  if (m && req.method === 'POST') {
    const id = decodeURIComponent(m[1]), b = await body(req);
    if (m[2] === 'prompt') await chats.prompt(id, str(b.text) ?? '');
    else if (m[2] === 'answer') await chats.answer(id, str(b.permission) ?? '', str(b.option) ?? '', b.answers);
    else if (m[2] === 'stop') await chats.stop(id);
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

const server = http.createServer(async (req, res) => {
  // img-src blocks remote pictures, so text an agent writes cannot call out from your browser.
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
  const json = (status: number, v: unknown) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(v)); };
  try {
    const config = readConfig(), url = new URL(req.url ?? '/', 'http://local');
    if (!originOk(req, config, req.method !== 'GET') || !identityOk(req, config)) return json(403, { error: 'Open this page through its Tailscale address, signed in as the owner.' });
    if (!url.pathname.startsWith('/api/')) return req.method === 'GET' ? serveFile(res, url.pathname) : json(405, { error: 'Not allowed' });
    json(200, await api(req, res, url));
  } catch (e) {
    if (e instanceof URIError) return json(400, { error: 'Invalid address' });
    if (!(e instanceof UserError)) console.error(e);
    if (!res.headersSent) json(e instanceof UserError ? e.status : 500, { error: errorText(e) }); else res.end();
  }
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 100_000 });
server.on('upgrade', (req, socket, head) => {
  const config = readConfig();
  if (req.url !== '/ws' || !originOk(req, config, true) || !identityOk(req, config) || !auth.loggedIn(req)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
  wss.handleUpgrade(req, socket, head, ws => {
    const subs = new Set<string>(); let alive = true;
    sockets.set(ws, subs);
    const beat = setInterval(() => { if (!alive || !auth.loggedIn(req)) return ws.terminate(); alive = false; ws.ping(); }, 20_000);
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
});

const port = Number(process.env.AGENTDOCK_PORT ?? readConfig().port);
server.listen(port, '127.0.0.1', () => console.log(`AgentDock is listening on 127.0.0.1:${port}`));
server.on('error', e => { console.error(errorText(e)); process.exit(1); });
telegram.start();
function stop() { telegram.stop(); chats.shutdown(); for (const ws of sockets.keys()) ws.terminate(); server.close(); setTimeout(() => { store.close(); process.exit(0); }, 1500); }
process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.on('unhandledRejection', e => console.error('Unhandled:', e));
