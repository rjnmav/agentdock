import { ArrowUp, CaretRight, CheckCircle, Folder, House, Prohibit, SpinnerGap, WarningCircle, X, XCircle } from '@phosphor-icons/react';
import { memo, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Answers, ChatStatus, Diff, Item, Permission, ProviderId, ToolItem } from '../../shared/protocol.ts';
import { PROVIDER_NAMES, splitFiles } from '../../shared/protocol.ts';
import { api, message, shortPath } from './api.ts';
import { SentFiles } from './files.tsx';

export const ProviderTag = ({ id }: { id: ProviderId }) => <span className={`tag ${id}`}>{PROVIDER_NAMES[id]}</span>;

const STATUS: Record<ChatStatus, string> = { idle: '', running: 'Working', waiting: 'Needs you', interrupted: 'Interrupted', failed: 'Failed' };
export function Status({ value }: { value: ChatStatus }) {
  if (value === 'idle') return null;
  return <span className={`status ${value}`}>{value === 'running' && <SpinnerGap className="spin" aria-hidden />}{value === 'waiting' && <WarningCircle weight="fill" aria-hidden />}{STATUS[value]}</span>;
}

export function DiffView({ diff }: { diff: Diff }) {
  return (
    <figure className="diff">
      <figcaption>{shortPath(diff.path)}</figcaption>
      <pre tabIndex={0} aria-label={`Changes to ${diff.path}`}>{diff.patch.replace(/\n$/, '').split('\n').map((l, i) => {
        const kind = l.startsWith('@@') ? 'hunk' : l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : '';
        return <span key={i} className={kind}>{l || ' '}{'\n'}</span>;
      })}</pre>
    </figure>
  );
}

const TOOL_ICON = { running: <SpinnerGap className="spin" aria-label="Running" />, done: <CheckCircle aria-label="Done" />, failed: <XCircle aria-label="Failed" />, denied: <Prohibit aria-label="Denied" /> };
function Tool({ item }: { item: ToolItem }) {
  const more = !!(item.output || item.diffs?.length || (item.detail && item.detail !== item.title));
  const head = <><span className={`tool-icon ${item.status}`}>{TOOL_ICON[item.status]}</span><span className="tool-title">{shortPath(item.title)}</span></>;
  if (!more) return <div className="tool"><div className="tool-head">{head}</div></div>;
  return (
    <details className="tool" open={!!item.diffs?.length && item.status === 'done'}>
      <summary className="tool-head">{head}<CaretRight className="caret" aria-hidden /></summary>
      {item.detail && !item.diffs?.length && <pre tabIndex={0}>{item.detail}</pre>}
      {item.diffs?.map(d => <DiffView key={d.path} diff={d} />)}
      {item.output && !(item.diffs?.length && item.status === 'done') && <pre tabIndex={0} className="output">{item.output}</pre>}
    </details>
  );
}

export const ItemView = memo(function ItemView({ item }: { item: Item }) {
  switch (item.kind) {
    case 'user': { const { text, files } = splitFiles(item.text); return <div className="user"><p>{text}</p>{!!files.length && <SentFiles paths={files} />}</div>; }
    case 'text': return <div className="prose"><Markdown remarkPlugins={[remarkGfm]} components={{ a: p => <a href={p.href} target="_blank" rel="noreferrer noopener">{p.children}</a>, table: p => <div className="table"><table>{p.children}</table></div> }}>{item.text}</Markdown></div>;
    case 'thinking': return <details className="thinking"><summary>Thinking<CaretRight className="caret" aria-hidden /></summary><p>{item.text}</p></details>;
    case 'notice': return <p className="notice">{item.text}</p>;
    case 'tool': return <Tool item={item} />;
  }
});

export function PermissionCard({ chatId, permission: p }: { chatId: string; permission: Permission }) {
  const [busy, setBusy] = useState(''), [error, setError] = useState('');
  const [picked, setPicked] = useState<Answers>({}), [other, setOther] = useState<Record<string, string>>({});
  const name = useId();
  const answersFor = () => Object.fromEntries((p.questions ?? []).map(q => [q.id, other[q.id]?.trim() ? [...(q.multi ? picked[q.id] ?? [] : []), other[q.id].trim()] : picked[q.id] ?? []]));
  const complete = !p.questions || Object.values(answersFor()).every(a => a.length);
  async function choose(option: string, allow: boolean) {
    setBusy(option); setError('');
    try { await api(`chats/${encodeURIComponent(chatId)}/answer`, { permission: p.id, option, answers: allow && p.questions ? answersFor() : undefined }); }
    catch (e) { setError(message(e)); setBusy(''); }
  }
  return (
    <section className="permission" aria-label="Permission needed">
      <h2><WarningCircle weight="fill" aria-hidden />{p.questions ? p.title : 'Permission needed'}</h2>
      {!p.questions && <p className="permission-title">{shortPath(p.title)}</p>}
      {p.reason && <p className="muted">{p.reason}</p>}
      {p.detail && p.detail !== p.title && <pre tabIndex={0}>{p.detail}</pre>}
      {p.diffs?.map(d => <DiffView key={d.path} diff={d} />)}
      {p.questions?.map(q => (
        <fieldset key={q.id}>
          <legend>{q.question}</legend>
          {q.options.map(o => (
            <label key={o.label} className="choice">
              <input type={q.multi ? 'checkbox' : 'radio'} name={`${name}-${q.id}`} checked={(picked[q.id] ?? []).includes(o.label)}
                onChange={e => { const v = e.target.checked; setPicked(s => ({ ...s, [q.id]: q.multi ? (v ? [...(s[q.id] ?? []), o.label] : (s[q.id] ?? []).filter(x => x !== o.label)) : [o.label] })); if (!q.multi) setOther(s => ({ ...s, [q.id]: '' })); }} />
              <span><strong>{o.label}</strong>{o.description && <small>{o.description}</small>}</span>
            </label>
          ))}
          <label className="field"><span>{q.options.length ? 'Or your own answer' : 'Your answer'}</span><input value={other[q.id] ?? ''} onChange={e => setOther(s => ({ ...s, [q.id]: e.target.value }))} /></label>
        </fieldset>
      ))}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="actions">
        {p.options.map((o, i) => <button key={o.id} disabled={!!busy || (o.tone === 'allow' && !complete)} className={o.tone === 'deny' ? 'btn danger' : i === 0 ? 'btn primary' : 'btn'} onClick={() => choose(o.id, o.tone === 'allow')}>{busy === o.id ? 'Sending…' : o.label}</button>)}
      </div>
    </section>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null), id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose} onClick={e => { if (e.target === ref.current) ref.current?.close(); }}>
      <div className="dialog">
        <header><h2 id={id}>{title}</h2><button className="icon-btn" aria-label="Close" onClick={() => ref.current?.close()}><X /></button></header>
        {children}
      </div>
    </dialog>
  );
}

export function Confirm({ title, children, action, onYes, onClose }: { title: string; children: ReactNode; action: string; onYes(): void; onClose(): void }) {
  return <Dialog title={title} onClose={onClose}><div className="dialog-body">{children}</div><div className="actions end"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => { onYes(); onClose(); }}>{action}</button></div></Dialog>;
}

export function FolderPicker({ start, onPick, onClose }: { start: string | null; onPick(p: string): void; onClose(): void }) {
  const [at, setAt] = useState<{ path: string; home: string; parent: string | null; folders: string[] } | null>(null), [error, setError] = useState('');
  const open = (path?: string) => { setError(''); api('folders' + (path ? `?path=${encodeURIComponent(path)}` : '')).then(setAt, e => setError(message(e))); };
  useEffect(() => open(start ?? undefined), []);
  return (
    <Dialog title="Choose a folder" onClose={onClose}>
      <p className="path">{at ? shortPath(at.path) : 'Loading…'}</p>
      {error && <p className="error" role="alert">{error}</p>}
      <ul className="folders">
        {at?.parent && <li><button onClick={() => open(at.parent!)}><ArrowUp aria-hidden />Up one folder</button></li>}
        {at?.folders.map(f => <li key={f}><button onClick={() => open(`${at.path}/${f}`)}><Folder aria-hidden />{f}<CaretRight className="end-icon" aria-hidden /></button></li>)}
        {at && !at.folders.length && <li className="muted pad">No folders inside this one.</li>}
      </ul>
      <div className="actions end">
        {at && at.path !== at.home && <button className="btn" onClick={() => open(at.home)}><House aria-hidden />Home</button>}
        <button className="btn primary" disabled={!at} onClick={() => { onPick(at!.path); onClose(); }}>Use this folder</button>
      </div>
    </Dialog>
  );
}
