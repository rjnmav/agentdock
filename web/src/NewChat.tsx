import { ArrowLeft, ChatCircle, Folder, FolderOpen, Plus } from '@phosphor-icons/react';
import { useState } from 'react';
import type { Chat, ChatKind, ProviderId, ProviderInfo } from '../../shared/protocol.ts';
import { AddSheet } from './AddSheet.tsx';
import { api, chatPath, go, message, shortPath } from './api.ts';
import { Pickers, useFolderWarnings } from './ChatView.tsx';
import { Attachments, pasted, useFiles } from './files.tsx';
import { Confirm, FolderPicker } from './parts.tsx';

export function NewChat({ providers, chats }: { providers: ProviderInfo[] | null; chats: Chat[] }) {
  const [id, setId] = useState<ProviderId>(() => (localStorage.getItem('provider') as ProviderId) || 'claude');
  const [choice, setChoice] = useState<{ mode?: string; model: string | null; effort: string | null }>({ model: null, effort: null });
  const [kind, setKind] = useState<ChatKind>('project'), [cwd, setCwd] = useState<string | null>(null), [text, setText] = useState('');
  const [picking, setPicking] = useState(false), [confirmHome, setConfirmHome] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [adding, setAdding] = useState(false), files = useFiles('new');
  const provider = providers?.find(p => p.id === id) ?? providers?.[0];
  const warnings = useFolderWarnings(kind === 'project' ? cwd : null);
  const recent = [...new Set(chats.filter(c => c.kind === 'project').map(c => c.cwd))].filter(c => c !== cwd).slice(0, 4);

  async function start(homeConfirmed = false) {
    if (kind === 'project' && !cwd && !homeConfirmed) return setConfirmHome(true);
    setBusy(true); setError('');
    try {
      const chat = await api<Chat>('chats', { provider: provider!.id, kind, cwd: cwd ?? undefined, homeConfirmed, ...choice, mode: choice.mode ?? provider?.defaultMode, text, files: files.ids });
      sessionStorage.removeItem('files:new');
      localStorage.setItem('provider', provider!.id); go(chatPath(chat.id), true);
    } catch (e: any) { setBusy(false); if (e.status === 409) setConfirmHome(true); else setError(message(e)); }
  }
  return (
    <main className="pane">
      <header className="bar"><a className="icon-btn back" href="#/" aria-label="Back to chats"><ArrowLeft /></a><div className="bar-text"><h1>New chat</h1></div></header>
      <div className="scroll"><form className="form" onSubmit={e => { e.preventDefault(); void start(); }}>
        <fieldset><legend>Agent</legend><div className="segments">
          {(providers ?? []).map(p => <label key={p.id}><input type="radio" name="provider" checked={p.id === provider?.id} onChange={() => { setId(p.id); setChoice({ model: null, effort: null }); }} /><span>{p.name}</span></label>)}
          {!providers && <p className="muted">Loading agents…</p>}
          {providers && !providers.length && <p className="error">No agents were found on the computer. Install and sign in to Claude Code, Codex or Antigravity there, then restart AgentDock.</p>}
        </div></fieldset>
        {provider?.error ? <p className="error" role="alert">{provider.name} is not available: {provider.error}</p>
          : provider && <div className="grid"><Pickers provider={provider} value={{ ...choice, mode: choice.mode ?? provider.defaultMode }} onChange={c => setChoice(s => ({ ...s, ...c }))} /></div>}
        <fieldset><legend>Type</legend><div className="segments">
          <label><input type="radio" name="kind" checked={kind === 'project'} onChange={() => setKind('project')} /><span><Folder aria-hidden />Project</span></label>
          <label><input type="radio" name="kind" checked={kind === 'general'} onChange={() => setKind('general')} /><span><ChatCircle aria-hidden />General chat</span></label>
        </div></fieldset>
        {kind === 'project' && <div className="field"><span id="folder-label">Folder</span>
          <button type="button" className="btn wide" aria-describedby="folder-label" onClick={() => setPicking(true)}><FolderOpen aria-hidden /><span className="ellipsis">{cwd ? shortPath(cwd) : 'Choose a folder'}</span></button>
          {!cwd && <small>With no folder chosen, the agent opens in your home folder after you confirm.</small>}
          {!!recent.length && <div className="chips" aria-label="Recent folders">{recent.map(r => <button type="button" key={r} className="chip" onClick={() => setCwd(r)}>{shortPath(r)}</button>)}</div>}
          {warnings.map(w => <p key={w} className="warning">{w}</p>)}
        </div>}
        <label className="field"><span>Message</span><textarea rows={5} value={text} onChange={e => setText(e.target.value)} onPaste={pasted(files)} placeholder="What should the agent do?" /></label>
        <Attachments files={files} />
        <button type="button" className="btn" onClick={() => setAdding(true)}><Plus aria-hidden />Add a file or saved prompt</button>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="btn primary wide" disabled={(!text.trim() && !files.ids.length) || !!files.uploading || !provider || !!provider.error || busy}>{busy ? 'Starting…' : 'Start'}</button>
      </form></div>
      {adding && <AddSheet files={files} draft={text} onPrompt={p => setText(t => t.trim() ? `${t}\n${p}` : p)} onClose={() => setAdding(false)} />}
      {picking && <FolderPicker start={cwd} onPick={setCwd} onClose={() => setPicking(false)} />}
      {confirmHome && <Confirm title="Open in your home folder?" action="Open in home folder" onYes={() => void start(true)} onClose={() => setConfirmHome(false)}>
        <p>No folder is chosen, so the agent will open in your home folder and can see everything in it.</p></Confirm>}
    </main>
  );
}
