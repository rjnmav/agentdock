import { PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import type { SavedPrompt } from '../../shared/protocol.ts';
import { api, message } from './api.ts';
import { PickFiles, type Files } from './files.tsx';
import { Dialog } from './parts.tsx';

/** Opened with the + button: attach files, or put a saved prompt in the message box. */
export function AddSheet({ files, draft, onPrompt, onClose }: { files: Files; draft: string; onPrompt(text: string): void; onClose(): void }) {
  const [prompts, setPrompts] = useState<SavedPrompt[] | null>(null), [error, setError] = useState('');
  const [edit, setEdit] = useState<{ id?: number; title: string; text: string } | null>(null), [removing, setRemoving] = useState<number | null>(null);
  useEffect(() => { api('prompts').then(setPrompts, e => setError(message(e))); }, []);
  const change = (path: string, body: object) => { setError(''); api(path, body).then(p => { setPrompts(p); setEdit(null); setRemoving(null); }, e => setError(message(e))); };
  return (
    <Dialog title={edit ? (edit.id ? 'Edit prompt' : 'New prompt') : 'Add to message'} onClose={onClose}>
      {error && <p className="error" role="alert">{error}</p>}
      {edit ? <form className="dialog-body" onSubmit={e => { e.preventDefault(); change('prompts', edit); }}>
        <label className="field"><span>Name</span><input autoFocus maxLength={80} value={edit.title} onChange={e => setEdit({ ...edit, title: e.target.value })} /></label>
        <label className="field"><span>Prompt</span><textarea rows={5} value={edit.text} onChange={e => setEdit({ ...edit, text: e.target.value })} /></label>
        <div className="actions end"><button type="button" className="btn" onClick={() => setEdit(null)}>Back</button><button className="btn primary" disabled={!edit.title.trim() || !edit.text.trim()}>Save</button></div>
      </form> : <div className="dialog-body">
        <PickFiles label="Photo or file" onFiles={f => { void files.add(f); onClose(); }} />
        <section className="saved"><h3>Saved prompts</h3>
          {prompts && !prompts.length && <p className="muted">Save what you ask often, such as “Run the tests and fix any failures”.</p>}
          <ul>{prompts?.map(p => <li key={p.id}>
            {removing === p.id ? <><span className="saved-text">Delete “{p.title}”?</span><button className="btn small" onClick={() => setRemoving(null)}>Keep</button><button className="btn small danger" onClick={() => change('prompts/delete', { id: p.id })}>Delete</button></>
              : <><button className="saved-text" onClick={() => { onPrompt(p.text); onClose(); }}><strong>{p.title}</strong><small className="ellipsis">{p.text}</small></button>
                <button className="icon-btn" aria-label={`Edit ${p.title}`} onClick={() => setEdit(p)}><PencilSimple /></button><button className="icon-btn" aria-label={`Delete ${p.title}`} onClick={() => setRemoving(p.id)}><Trash /></button></>}
          </li>)}</ul>
          <button className="btn wide" onClick={() => setEdit({ title: '', text: draft })}><Plus aria-hidden />{draft.trim() ? 'Save this message as a prompt' : 'New prompt'}</button>
        </section>
      </div>}
    </Dialog>
  );
}
