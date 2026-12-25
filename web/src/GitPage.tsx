import { ArrowClockwise, ArrowLeft, ArrowUUpLeft, CaretRight, GitBranch } from '@phosphor-icons/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Chat, Diff, GitFile, GitStatus } from '../../shared/protocol.ts';
import { PROVIDER_NAMES } from '../../shared/protocol.ts';
import { api, chatPath, message, shortPath } from './api.ts';
import { Confirm, DiffView } from './parts.tsx';

const LABEL: Record<GitFile['state'], string> = { untracked: 'New', new: 'New', changed: 'Changed', deleted: 'Deleted', renamed: 'Renamed', conflict: 'Conflict' };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function FileRow({ base, file, version, checked, onCheck, onUndo, canUndo }: { base: string; file: GitFile; version: number; checked: boolean; onCheck(on: boolean): void; onUndo(): void; canUndo: boolean }) {
  const [open, setOpen] = useState(false), [diff, setDiff] = useState<Diff | null>(null), [error, setError] = useState('');
  useEffect(() => { if (!open) return; let live = true; setError(''); api<Diff>(`${base}/diff?path=${encodeURIComponent(file.path)}`).then(d => live && setDiff(d), e => live && setError(message(e))); return () => { live = false; }; }, [open, base, file.path, version]);
  return (
    <li className="change">
      <div className="change-head">
        <label className="tick"><input type="checkbox" checked={checked} onChange={e => onCheck(e.target.checked)} aria-label={`Include ${file.path}`} /></label>
        <button aria-expanded={open} onClick={() => setOpen(o => !o)}><span className="change-path">{file.from ? `${file.from} → ${file.path}` : file.path}</span><span className={`badge ${file.state}`}>{LABEL[file.state]}</span><CaretRight className={`caret ${open ? 'open' : ''}`} aria-hidden /></button>
      </div>
      {open && <>{error ? <p className="error pad">{error}</p> : diff ? <DiffView diff={diff} /> : <p className="muted pad">Loading…</p>}
        {canUndo && <div className="pad"><button className="btn small danger" onClick={onUndo}><ArrowUUpLeft aria-hidden />Undo this file</button></div>}</>}
    </li>
  );
}

export function GitPage({ id, chat }: { id: string; chat?: Chat }) {
  const base = `chats/${encodeURIComponent(id)}/git`;
  const [s, setS] = useState<GitStatus | null>(null), [error, setError] = useState(''), [busy, setBusy] = useState(''), [done, setDone] = useState(''), [version, setVersion] = useState(0);
  const [skipped, setSkipped] = useState<Set<string>>(new Set()), [text, setText] = useState(''), [undo, setUndo] = useState<string[] | null>(null), [push, setPush] = useState(false), [undone, setUndone] = useState<{ id: string; what: string } | null>(null);
  const turn = useRef(0);
  const load = useCallback(() => { const t = ++turn.current; return api<GitStatus>(base).then(r => { if (t === turn.current) { setS(r); setVersion(v => v + 1); } }, e => { if (t === turn.current) setError(message(e)); }); }, [base]);
  const working = chat?.status === 'running' || chat?.status === 'waiting';
  useEffect(() => { void load(); const f = () => { if (!document.hidden) void load(); }; document.addEventListener('visibilitychange', f); return () => document.removeEventListener('visibilitychange', f); }, [load, chat?.status]);
  async function act(name: string, f: () => Promise<unknown>) { setBusy(name); setError(''); setDone(''); try { await f(); } catch (e) { setError(message(e)); } await load(); setBusy(''); }
  const repo = s?.repo ? s : null, chosen = repo?.files.filter(f => !skipped.has(f.path)).map(f => f.path) ?? [];
  return (
    <main className="pane">
      <header className="bar"><a className="icon-btn" href={'#' + chatPath(id)} aria-label="Back to the chat"><ArrowLeft /></a>
        <div className="bar-text"><h1>Changes</h1>{repo && <p><GitBranch aria-hidden /><span className="ellipsis">{repo.branch ?? 'no branch'} · {shortPath(repo.root)}</span></p>}</div>
        <button className="icon-btn" aria-label="Refresh" disabled={!!busy} onClick={() => void act('load', async () => {})}><ArrowClockwise className={busy === 'load' ? 'spin' : ''} /></button></header>
      <div className="scroll"><div className="form wide-form">
        {working && <p className="warning">{PROVIDER_NAMES[chat!.provider]} is still working here, so these changes may not be complete.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {done && <p className="info" role="status">{done}</p>}
        {undone && <div className="info undone" role="status"><span>Undid changes to {undone.what}.</span><button className="btn small" disabled={!!busy} onClick={() => void act('restore', async () => { await api(`${base}/restore`, { id: undone.id }); setUndone(null); })}>Put back</button></div>}
        {!s && !error && <p className="muted">Reading changes…</p>}
        {s && !s.repo && <p className="muted">This folder is not in a Git repository, so there is nothing to show.</p>}
        {repo && !repo.total && <p className="muted">No changes to commit.</p>}
        {repo && !!repo.total && <>
          <section><div className="change-tools"><h2>{plural(repo.total, 'changed file')}</h2>
            <button className="btn small" onClick={() => setSkipped(chosen.length ? new Set(repo.files.map(f => f.path)) : new Set())}>{chosen.length ? 'Choose none' : 'Choose all'}</button></div>
            {repo.total > repo.files.length && <p className="warning">Only the first {repo.files.length} files are shown.</p>}
            <ul className="changes">{repo.files.map(f => <FileRow key={f.path} base={base} file={f} version={version} checked={!skipped.has(f.path)} canUndo={repo.commits && f.state !== 'conflict'} onUndo={() => setUndo([f.path])}
              onCheck={on => setSkipped(o => { const n = new Set(o); if (on) n.delete(f.path); else n.add(f.path); return n; })} />)}</ul></section>
          <form onSubmit={e => { e.preventDefault(); void act('commit', async () => { await api(`${base}/commit`, { paths: chosen, message: text }); setText(''); setDone(`Committed ${plural(chosen.length, 'file')}.`); }); }}>
            <label className="field"><span>Commit message</span><textarea rows={2} value={text} onChange={e => setText(e.target.value)} /></label>
            <div className="actions"><button className="btn primary" disabled={!chosen.length || !text.trim() || !!busy}>{busy === 'commit' ? 'Committing…' : `Commit ${plural(chosen.length, 'file')}`}</button>
              {repo.commits && <button type="button" className="btn danger" disabled={!chosen.length || !!busy} onClick={() => setUndo(chosen)}>Undo {plural(chosen.length, 'file')}</button>}</div>
          </form></>}
        {repo?.push && <section><h2>Push</h2>
          <p>{repo.push.ahead ? `${plural(repo.push.ahead, 'commit')} not yet on ${repo.push.to}.` : `Everything committed is on ${repo.push.to}.`}{!!repo.push.behind && ` ${plural(repo.push.behind, 'commit')} there are not here yet, so pull first.`}</p>
          {!!repo.push.ahead && <div className="actions"><button className="btn" disabled={!!busy} onClick={() => setPush(true)}>{busy === 'push' ? 'Pushing…' : `Push ${plural(repo.push.ahead, 'commit')}`}</button></div>}</section>}
      </div></div>
      {push && repo?.push && <Confirm title={`Push to ${repo.push.to}?`} action="Push" onYes={() => void act('push', async () => { await api(`${base}/push`, {}); setDone('Pushed.'); })} onClose={() => setPush(false)}><p>{plural(repo.push.ahead, 'commit')} will be uploaded. Anyone who can see that repository will be able to see them.</p></Confirm>}
      {undo && <Confirm title={undo.length === 1 ? 'Undo this file?' : `Undo ${undo.length} files?`} action="Undo changes" onClose={() => setUndo(null)}
        onYes={() => { const what = undo.length === 1 ? undo[0] : `${undo.length} files`; void act('undo', async () => { const r = await api(`${base}/undo`, { paths: undo }); setUndone({ id: r.id, what }); }); }}>
        <p>{undo.length === 1 ? <code>{undo[0]}</code> : 'The chosen files'} will go back to the last commit. New files will be removed.</p><p className="muted">The changes are kept in Git’s stash, so you can put them back.</p></Confirm>}
    </main>
  );
}
