import { File as FileIcon, X } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { uploadId } from '../../shared/protocol.ts';
import { message, upload } from './api.ts';

export interface Attached { id: string; name: string }
const SIDE = 2000, SMALL = 1_500_000;
export const isPicture = (name: string) => /\.(png|jpe?g|webp|gif)$/i.test(name);
export const fileUrl = (id: string) => `/api/uploads/${id.split('/').map(encodeURIComponent).join('/')}`;

/** Phone photos are larger than the agents accept, so they are made smaller before sending. */
async function shrink(file: File): Promise<{ data: Blob; name: string }> {
  const name = file.name || 'pasted.png';
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return { data: file, name };
  try {
    const bmp = await createImageBitmap(file), scale = Math.min(1, SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && file.size <= SMALL) { bmp.close(); return { data: file, name }; }
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
    const data = await new Promise<Blob | null>(r => c.toBlob(r, 'image/jpeg', .88));
    return data ? { data, name: name.replace(/\.\w+$/, '') + '.jpg' } : { data: file, name };
  } catch { return { data: file, name }; }
}

/** Files for one message. They are kept with the draft, so a reload does not lose them. */
export function useFiles(key: string) {
  const [files, setFiles] = useState<Attached[]>(() => { try { return JSON.parse(sessionStorage.getItem('files:' + key) ?? '[]'); } catch { return []; } });
  const [uploading, setUploading] = useState(0), [error, setError] = useState('');
  useEffect(() => { sessionStorage.setItem('files:' + key, JSON.stringify(files)); }, [key, files]);
  async function add(list: Iterable<File>) {
    setError('');
    await Promise.all([...list].map(async f => {
      setUploading(n => n + 1);
      try { const { data, name } = await shrink(f), u = await upload(data, name); setFiles(s => [...s, { id: u.id, name: u.name }]); }
      catch (e) { setError(`${f.name || 'The file'} was not attached: ${message(e)}`); }
      setUploading(n => n - 1);
    }));
  }
  return { files, setFiles, uploading, error, add, ids: files.map(f => f.id), remove: (id: string) => setFiles(s => s.filter(f => f.id !== id)) };
}
export type Files = ReturnType<typeof useFiles>;

export function Attachments({ files: f }: { files: Files }) {
  if (!f.files.length && !f.uploading && !f.error) return null;
  return (
    <div className="attached">
      {f.files.map(a => <span key={a.id} className="attachment">{isPicture(a.name) ? <img src={fileUrl(a.id)} alt="" /> : <FileIcon aria-hidden />}<span className="ellipsis">{a.name}</span>
        <button type="button" className="icon-btn" aria-label={`Remove ${a.name}`} onClick={() => f.remove(a.id)}><X /></button></span>)}
      {!!f.uploading && <span className="muted" role="status">Uploading…</span>}
      {f.error && <p className="error" role="alert">{f.error}</p>}
    </div>
  );
}
/** Files shown inside a sent message. */
export function SentFiles({ paths }: { paths: string[] }) {
  return <div className="sent-files">{paths.map(p => { const id = uploadId(p), name = id.slice(17); return (
    <a key={p} href={fileUrl(id)} target="_blank" rel="noreferrer">{isPicture(name) ? <img src={fileUrl(id)} alt={name} loading="lazy" /> : <><FileIcon aria-hidden /><span className="ellipsis">{name}</span></>}</a>); })}</div>;
}
export function PickFiles({ onFiles, label }: { onFiles(f: File[]): void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <><button type="button" className="btn wide" onClick={() => input.current?.click()}><FileIcon aria-hidden />{label}</button>
    <input ref={input} type="file" multiple hidden onChange={e => { const f = [...e.target.files ?? []]; e.target.value = ''; if (f.length) onFiles(f); }} /></>;
}
export const pasted = (f: Files) => (e: React.ClipboardEvent) => { const list = [...e.clipboardData.files]; if (list.length) { e.preventDefault(); void f.add(list); } };
