import { useEffect, useState } from 'react';
import type { ClientEvent, ServerEvent } from '../../shared/protocol.ts';

export class ApiError extends Error { status: number; constructor(m: string, s: number) { super(m); this.status = s; } }
export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new ApiError('Cannot reach the server. Check your connection, and Tailscale if you use it.', 0); }
  const data = await res.json().catch(() => ({ error: `Server error ${res.status}` }));
  if (res.status === 401 && path !== 'login') window.dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new ApiError(data.error, res.status);
  return data;
}
export async function upload(data: Blob, name: string): Promise<{ id: string; name: string }> {
  let res: Response;
  try { res = await fetch(`/api/uploads?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: data }); }
  catch { throw new ApiError('the upload was cut off. Files can be up to 25 MB.', 0); }
  const r = await res.json().catch(() => ({ error: res.status === 413 ? 'it is too large for your proxy' : `Server error ${res.status}` }));
  if (res.status === 401) window.dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new ApiError(r.error, res.status);
  return r;
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Live connection: reconnects by itself and tells the server whether this page is on screen. */
class Socket {
  private ws: WebSocket | null = null;
  private listeners = new Set<(e: ServerEvent) => void>();
  private stateListeners = new Set<(up: boolean) => void>();
  private chat: string | null = null;
  private retry = 0;
  private timer = 0;
  private on = false;
  up = false;
  constructor() {
    document.addEventListener('visibilitychange', () => { this.presence(); if (document.visibilityState === 'visible') this.reconnectNow(); });
    window.addEventListener('pagehide', () => this.send({ type: 'presence', visible: false }));
    window.addEventListener('online', () => this.reconnectNow());
    setInterval(() => this.presence(), 10_000);
  }
  start() { this.on = true; this.connect(); }
  stop() { this.on = false; clearTimeout(this.timer); this.ws?.close(); }
  private presence() { this.send({ type: 'presence', visible: document.visibilityState === 'visible' }); }
  private reconnectNow() { if (this.on && !this.up) { this.retry = 0; this.connect(); } }
  private setUp(up: boolean) { this.up = up; this.stateListeners.forEach(f => f(up)); }
  private connect() {
    clearTimeout(this.timer);
    if (!this.on || (this.ws && this.ws.readyState <= WebSocket.OPEN)) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => { this.retry = 0; this.setUp(true); this.presence(); if (this.chat) this.send({ type: 'subscribe', chatId: this.chat }); };
    ws.onmessage = m => { const e = JSON.parse(m.data); this.listeners.forEach(f => f(e)); };
    ws.onclose = () => {
      this.ws = null; this.setUp(false);
      if (!this.on) return;
      if (this.retry === 1) api('me').then(me => { if (!me.loggedIn) window.dispatchEvent(new Event('signed-out')); }).catch(() => {});
      this.timer = window.setTimeout(() => this.connect(), Math.min(10_000, 500 * 2 ** this.retry++));
    };
  }
  private send(e: ClientEvent) { if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(e)); }
  open(chatId: string) { this.chat = chatId; this.send({ type: 'subscribe', chatId }); }
  leave(chatId: string) { if (this.chat === chatId) this.chat = null; this.send({ type: 'unsubscribe', chatId }); }
  listen(f: (e: ServerEvent) => void) { this.listeners.add(f); return () => { this.listeners.delete(f); }; }
  onState(f: (up: boolean) => void) { this.stateListeners.add(f); return () => { this.stateListeners.delete(f); }; }
}
export const socket = new Socket();
export function useConnected() { const [up, set] = useState(socket.up); useEffect(() => socket.onState(set), []); return up; }

export function useRoute() {
  const [r, set] = useState(location.hash.slice(1) || '/');
  useEffect(() => { const f = () => set(location.hash.slice(1) || '/'); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f); }, []);
  return r;
}
export const go = (r: string, replace = false) => { if (replace) location.replace('#' + r); else location.hash = r; };
export const chatPath = (id: string) => `/chat/${encodeURIComponent(id)}`;

export function when(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) return new Date(t).toLocaleDateString(undefined, { weekday: 'short' });
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}
export const shortPath = (p: string) => p.replace(/(^|\s)\/home\/[^/\s]+(?=\/|$)/g, '$1~');
