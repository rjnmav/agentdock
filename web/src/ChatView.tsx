import { ArrowLeft, PaperPlaneRight, SlidersHorizontal, Stop } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Chat, Item, Permission, ProviderId, ProviderInfo, ServerEvent } from '../../shared/protocol.ts';
import { PROVIDER_NAMES } from '../../shared/protocol.ts';
import { api, message, shortPath, socket, useConnected } from './api.ts';
import { Confirm, Dialog, ItemView, PermissionCard, ProviderTag, Status } from './parts.tsx';

interface View { chat: Chat; items: Item[]; permissions: Permission[] }

function apply(v: View | null, e: ServerEvent, id: string): View | null {
  if (e.type === 'snapshot') return e.chat.id === id ? { chat: e.chat, items: e.items, permissions: e.permissions } : v;
  if (!v) return v;
  if (e.type === 'chat') return e.chat.id === id ? { ...v, chat: e.chat } : v;
  if (!('chatId' in e) || e.chatId !== id) return v;
  if (e.type === 'item') {
    const i = v.items.findIndex(x => x.id === e.item.id);
    return { ...v, items: i < 0 ? [...v.items, e.item] : v.items.with(i, e.item) };
  }
  if (e.type === 'delta') {
    const i = v.items.findLastIndex(x => x.id === e.itemId), old = v.items[i];
    if (!old) return { ...v, items: [...v.items, { id: e.itemId, kind: e.kind, text: e.text }] };
    return old.kind === 'tool' ? v : { ...v, items: v.items.with(i, { ...old, text: old.text + e.text }) };
  }
  if (e.type === 'permission') return { ...v, permissions: [...v.permissions.filter(p => p.id !== e.permission.id), e.permission] };
  if (e.type === 'permissionGone') return { ...v, permissions: v.permissions.filter(p => p.id !== e.id) };
  return v;
}

export function useFolderWarnings(cwd: string | null, chatId?: string) {
  const [w, set] = useState<string[]>([]);
  useEffect(() => {
    set([]); if (!cwd) return;
    let live = true;
    api(`folder-use?path=${encodeURIComponent(cwd)}${chatId ? `&chat=${encodeURIComponent(chatId)}` : ''}`).then(r => {
      if (!live) return;
      const out: string[] = [];
      for (const a of r.agents) out.push(`${PROVIDER_NAMES[a.provider as ProviderId]} is already working in this folder (“${a.title}”). They could overwrite each other's edits.`);
      if (r.terminals.length) out.push(`${r.terminals.map((t: ProviderId) => PROVIDER_NAMES[t]).join(' and ')} is open in a terminal in this folder. If it is the same chat, continuing here could mix up its history.`);
      set(out);
    }).catch(() => {});
    return () => { live = false; };
  }, [cwd, chatId]);
  return w;
}

export function ChatView({ id, providers }: { id: string; providers: ProviderInfo[] | null }) {
  const [view, setView] = useState<View | null>(null), [error, setError] = useState(''), [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false), [settings, setSettings] = useState(false);
  const [text, setText] = useState(() => sessionStorage.getItem('draft:' + id) ?? '');
  const scroller = useRef<HTMLDivElement>(null), input = useRef<HTMLTextAreaElement>(null), pinned = useRef(true);
  const connected = useConnected();

  useEffect(() => {
    let queue: ServerEvent[] = [], frame = 0;
    const flush = () => { frame = 0; const q = queue; queue = []; setView(v => q.reduce((a, e) => apply(a, e, id), v)); };
    const off = socket.listen(e => {
      if (e.type === 'error' && e.chatId === id) return setError(e.message);
      if (e.type === 'snapshot') setError('');
      queue.push(e);
      // Frames stop in a hidden tab, so fall back to a timer there.
      if (!frame) frame = document.hidden ? window.setTimeout(flush, 200) : requestAnimationFrame(flush);
    });
    socket.open(id);
    return () => { off(); cancelAnimationFrame(frame); clearTimeout(frame); socket.leave(id); };
  }, [id]);
  useEffect(() => { sessionStorage.setItem('draft:' + id, text); }, [id, text]);
  useLayoutEffect(() => { const s = scroller.current; if (s && pinned.current) s.scrollTop = s.scrollHeight; }, [view]);
  useLayoutEffect(() => { const t = input.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 200) + 'px'; } }, [text]);

  const chat = view?.chat, busy = chat?.status === 'running' || chat?.status === 'waiting';
  const warnings = useFolderWarnings(chat && chat.kind === 'project' ? chat.cwd : null, id);
  const provider = providers?.find(p => p.id === chat?.provider), mode = provider?.modes.find(m => m.id === chat?.mode);

  async function send() {
    if (!text.trim() || sending || busy) return;
    setSending(true); setSendError(''); pinned.current = true;
    try { await api(`chats/${encodeURIComponent(id)}/prompt`, { text }); setText(''); } catch (e) { setSendError(message(e)); }
    setSending(false);
  }
  return (
    <main className="pane chat">
      <header className="bar">
        <a className="icon-btn back" href="#/" aria-label="Back to chats"><ArrowLeft /></a>
        <div className="bar-text">
          <h1>{chat?.title ?? 'Chat'}</h1>
          {chat && <p><ProviderTag id={chat.provider} />{chat.origin === 'app' && <span className="badge">App</span>}<Status value={chat.status} /><span className="ellipsis">{chat.kind === 'general' ? 'General chat' : shortPath(chat.cwd)}</span></p>}
        </div>
        {chat && <button className={`btn small ${mode?.dangerous ? 'danger' : ''}`} onClick={() => setSettings(true)}><SlidersHorizontal aria-hidden />{mode?.label ?? 'Settings'}</button>}
      </header>
      {!connected && <p className="banner" role="status">Reconnecting…</p>}
      <div className="scroll" ref={scroller} onScroll={e => { const s = e.currentTarget; pinned.current = s.scrollHeight - s.scrollTop - s.clientHeight < 80; }}>
        <div className="thread">
          {error && <p className="error" role="alert">{error}</p>}
          {!view && !error && <p className="muted center">Loading chat…</p>}
          {view?.items.map(i => <ItemView key={i.id} item={i} />)}
          {chat?.status === 'running' && <p className="working" role="status"><span className="dots" aria-hidden><i /><i /><i /></span>{PROVIDER_NAMES[chat.provider]} is working</p>}
          {view?.permissions.map(p => <PermissionCard key={p.id} chatId={id} permission={p} />)}
          {chat?.status === 'interrupted' && <p className="notice">This was interrupted before it finished. Send a message to continue.</p>}
        </div>
      </div>
      {view && <form className="composer" onSubmit={e => { e.preventDefault(); void send(); }}>
        {chat?.origin === 'app' && <p className="info">This chat is from the Antigravity app. Sending a message continues it here as a copy; the original in the app stays as it is.</p>}
        {warnings.map(w => <p key={w} className="warning">{w}</p>)}
        {sendError && <p className="error" role="alert">{sendError}</p>}
        <div className="composer-row">
          <textarea ref={input} rows={1} aria-label="Message" placeholder={busy ? 'Wait for the agent to finish' : 'Message'} value={text} onChange={e => setText(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); void send(); } }} />
          {busy ? <button type="button" className="round stop" aria-label="Stop" onClick={() => api(`chats/${encodeURIComponent(id)}/stop`, {}).catch(e => setSendError(message(e)))}><Stop weight="fill" /></button>
            : <button className="round" aria-label="Send" disabled={!text.trim() || sending}><PaperPlaneRight weight="fill" /></button>}
        </div>
      </form>}
      {settings && chat && <Settings chat={chat} provider={provider} onClose={() => setSettings(false)} />}
    </main>
  );
}

function Settings({ chat, provider, onClose }: { chat: Chat; provider?: ProviderInfo; onClose(): void }) {
  const [error, setError] = useState('');
  async function set(change: object) { setError(''); try { await api(`chats/${encodeURIComponent(chat.id)}/settings`, change); } catch (e) { setError(message(e)); } }
  return (
    <Dialog title="Chat settings" onClose={onClose}>
      <div className="dialog-body">
        {!provider || provider.error ? <p className="muted">{provider?.error ?? 'Loading…'}</p> : <Pickers provider={provider} value={chat} onChange={set} />}
        <p className="muted">Folder: {chat.kind === 'general' ? 'none (general chat)' : shortPath(chat.cwd)}</p>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

export function Pickers({ provider, value, onChange }: { provider: ProviderInfo; value: { mode: string; model: string | null; effort: string | null }; onChange(c: { mode?: string; model?: string | null; effort?: string | null }): void }) {
  const [risky, setRisky] = useState<string | null>(null);
  const model = provider.models.find(m => m.id === value.model) ?? (value.model ? undefined : provider.models.find(m => m.isDefault));
  const mode = provider.modes.find(m => m.id === value.mode);
  return (
    <>
      <label className="field"><span>Model</span>
        <select value={value.model ?? ''} onChange={e => onChange({ model: e.target.value || null, effort: null })}>
          <option value="">Agent's default</option>
          {provider.models.filter(m => m.id !== 'default').map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select></label>
      {!!model?.efforts.length && <label className="field"><span>Effort</span>
        <select value={value.effort ?? ''} onChange={e => onChange({ effort: e.target.value || null })}>
          <option value="">Default</option>{model.efforts.map(x => <option key={x} value={x}>{x}</option>)}
        </select></label>}
      <label className="field"><span>Mode</span>
        <select value={value.mode} onChange={e => { const m = provider.modes.find(m => m.id === e.target.value)!; if (m.dangerous) setRisky(m.id); else onChange({ mode: m.id }); }}>
          {provider.modes.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>{mode && <small className={mode.dangerous ? 'error' : ''}>{mode.description}</small>}</label>
      {risky && <Confirm title="Skip all approvals?" action="Skip approvals in this chat" onYes={() => onChange({ mode: risky })} onClose={() => setRisky(null)}>
        <p>{provider.name} will run any command and change any file on this computer without asking you. This applies to this chat only.</p></Confirm>}
    </>
  );
}
