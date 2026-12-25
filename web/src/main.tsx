import { Gauge, GearSix, MagnifyingGlass, Plus } from '@phosphor-icons/react';
import { StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { PROVIDERS, PROVIDER_NAMES, type Chat, type ProviderId, type ProviderInfo } from '../../shared/protocol.ts';
import { api, chatPath, message, shortPath, socket, useRoute, when } from './api.ts';
import { ChatView } from './ChatView.tsx';
import { NewChat } from './NewChat.tsx';
import { Login, SettingsPage, UsagePage } from './Pages.tsx';
import { ProviderTag, Status } from './parts.tsx';
import './style.css';

const PAGE = 60;
function ChatList({ chats, errors, loading, current }: { chats: Chat[]; errors: Partial<Record<ProviderId, string>>; loading: boolean; current: string | null }) {
  const [q, setQ] = useState(''), [provider, setProvider] = useState(''), [folder, setFolder] = useState(''), [limit, setLimit] = useState(PAGE);
  const folders = useMemo(() => [...new Set(chats.filter(c => c.kind === 'project').map(c => c.cwd))].sort(), [chats]);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = chats.filter(c => (!provider || c.provider === provider) && (!folder || (folder === 'general' ? c.kind === 'general' : c.cwd === folder)) && words.every(w => `${c.title} ${c.cwd}`.toLowerCase().includes(w)));
  const active = found.filter(c => c.status === 'running' || c.status === 'waiting').sort((a, b) => Number(b.status === 'waiting') - Number(a.status === 'waiting'));
  const past = found.filter(c => !active.includes(c));
  const row = (c: Chat) => (
    <li key={c.id}><a href={'#' + chatPath(c.id)} className="row" aria-current={c.id === current ? 'page' : undefined}>
      <span className="row-title">{c.title}</span><time>{when(c.updatedAt)}</time>
      <span className="row-meta"><ProviderTag id={c.provider} />{c.origin === 'app' && <span className="badge">App</span>}<Status value={c.status} /><span className="ellipsis">{c.kind === 'general' ? 'General chat' : shortPath(c.cwd)}</span></span></a></li>
  );
  return (
    <nav className="side" aria-label="Chats">
      <header className="side-head"><h1>AgentDock</h1><a className="icon-btn" href="#/usage" aria-label="Usage limits"><Gauge /></a><a className="icon-btn" href="#/settings" aria-label="Settings"><GearSix /></a></header>
      <a className="btn primary new" href="#/new"><Plus weight="bold" aria-hidden />New chat</a>
      <label className="search"><MagnifyingGlass aria-hidden /><input type="search" aria-label="Search chats" placeholder="Search chats" value={q} onChange={e => setQ(e.target.value)} /></label>
      <div className="filters">
        <select aria-label="Agent" value={provider} onChange={e => setProvider(e.target.value)}><option value="">All agents</option>{PROVIDERS.map(p => <option key={p} value={p}>{PROVIDER_NAMES[p]}</option>)}</select>
        <select aria-label="Folder" value={folder} onChange={e => setFolder(e.target.value)}><option value="">All folders</option><option value="general">General chats</option>{folders.map(f => <option key={f} value={f}>{shortPath(f)}</option>)}</select>
      </div>
      <div className="list">
        {Object.entries(errors).map(([p, e]) => <p key={p} className="error pad">{PROVIDER_NAMES[p as ProviderId]} chats could not be listed: {e}</p>)}
        {!!active.length && <><h2>Active now</h2><ul>{active.map(row)}</ul></>}
        {!!past.length && <><h2>Past chats</h2><ul>{past.slice(0, limit).map(row)}</ul></>}
        {past.length > limit && <button className="btn wide" onClick={() => setLimit(l => l + PAGE)}>Show more</button>}
        {!found.length && <p className="muted pad">{loading ? 'Loading chats…' : chats.length ? 'No chats match.' : 'No chats yet. Start one above.'}</p>}
      </div>
    </nav>
  );
}

function App() {
  const [me, setMe] = useState<{ loggedIn: boolean; passwordSet: boolean; needsCode: boolean } | null>(null), [error, setError] = useState('');
  const [chats, setChats] = useState<Chat[]>([]), [errors, setErrors] = useState({}), [loading, setLoading] = useState(true), [providers, setProviders] = useState<ProviderInfo[] | null>(null);
  const route = useRoute();
  const check = useCallback(() => { setError(''); api('me').then(setMe, e => setError(message(e))); }, []);
  const refresh = useCallback(() => api('chats').then(r => { setChats(r.chats); setErrors(r.errors); }).catch(() => {}).finally(() => setLoading(false)), []);
  useEffect(() => { check(); const out = () => { setMe(m => m && { ...m, loggedIn: false }); }; window.addEventListener('signed-out', out); return () => window.removeEventListener('signed-out', out); }, [check]);
  useEffect(() => {
    if (!me?.loggedIn) return;
    socket.start(); void refresh(); api('providers').then(setProviders).catch(() => {});
    const off = socket.listen(e => { if (e.type === 'chat') setChats(cs => [e.chat, ...cs.filter(c => c.id !== e.chat.id)].sort((a, b) => b.updatedAt - a.updatedAt)); });
    const offState = socket.onState(up => { if (up) void refresh(); });
    const t = setInterval(() => { if (!document.hidden) void refresh(); }, 30_000);
    return () => { off(); offState(); clearInterval(t); socket.stop(); };
  }, [me?.loggedIn, refresh]);
  const waiting = chats.filter(c => c.status === 'waiting').length;
  useEffect(() => { document.title = (waiting ? `(${waiting}) ` : '') + 'AgentDock'; }, [waiting]);

  if (error) return <main className="login"><p className="error" role="alert">{error}</p><button className="btn" onClick={check}>Try again</button></main>;
  if (!me) return null;
  if (!me.loggedIn) return <Login passwordSet={me.passwordSet} needsCode={me.needsCode} onDone={check} />;
  const id = route.startsWith('/chat/') ? decodeURIComponent(route.slice(6)) : null;
  return (
    <div className={`app ${route === '/' ? 'at-list' : ''}`}>
      <ChatList chats={chats} errors={errors} loading={loading} current={id} />
      {id ? <ChatView key={id} id={id} providers={providers} /> : route === '/new' ? <NewChat providers={providers} chats={chats} /> : route === '/usage' ? <UsagePage /> : route === '/settings' ? <SettingsPage />
        : <main className="pane empty"><p className="muted">Pick a chat, or start a new one.</p></main>}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
