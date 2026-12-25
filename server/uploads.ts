import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { UserError } from './chats.ts';
import { UPLOADS_DIR } from './config.ts';

const MAX = 25_000_000;
/** Pictures the agents can look at directly. SVG is left out: it can carry scripts. */
const IMAGES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif' };
/** The smallest limit among the agents is 5 MB after base64. A bigger picture is still sent as a file path. */
const MAX_IMAGE = 3_700_000;

export function safeName(name: string) {
  const base = name.split(/[/\\]/).at(-1)!.replace(/[\p{C}<>:"|?*]/gu, '').replace(/^\.+/, '').trim() || 'file';
  const ext = path.extname(base).slice(0, 12);
  return path.basename(base, path.extname(base)).slice(0, 80) + ext;
}
/** Turns the id given to the page back into a path, only for files that were really uploaded. */
export function uploadPath(id: string) {
  const m = id.match(/^([0-9a-f]{16})\/([^/\\]+)$/), file = m && m[2] === safeName(m[2]) ? path.join(UPLOADS_DIR, m[1], m[2]) : null;
  if (!file || !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new UserError('That attached file was not found. Attach it again.', 404);
  return file;
}
export async function saveUpload(req: IncomingMessage, rawName: string) {
  const name = safeName(rawName), key = crypto.randomBytes(8).toString('hex'), dir = path.join(UPLOADS_DIR, key);
  if (Number(req.headers['content-length']) > MAX) throw new UserError('Files can be up to 25 MB', 413);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let size = 0;
  try {
    await pipeline(req, async function* (chunks) { for await (const c of chunks) { size += c.length; if (size > MAX) throw new UserError('Files can be up to 25 MB', 413); yield c; } },
      fs.createWriteStream(path.join(dir, name), { mode: 0o600 }));
  } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
  return { id: `${key}/${name}`, name, size };
}
export function sendUpload(res: ServerResponse, id: string) {
  const file = uploadPath(id), type = IMAGES[path.extname(file).toLowerCase()];
  res.setHeader('Content-Type', type ?? 'application/octet-stream');
  if (!type) res.setHeader('Content-Disposition', 'attachment'); // never opened as a page on this address
  res.setHeader('Cache-Control', 'private, max-age=86400');
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}
export interface Picture { path: string; type: string }
export function pictures(files: string[]): Picture[] {
  return files.flatMap(file => {
    const type = IMAGES[path.extname(file).toLowerCase()];
    if (!type || !path.resolve(file).startsWith(UPLOADS_DIR + path.sep)) return [];
    const st = fs.lstatSync(file, { throwIfNoEntry: false });
    return st?.isFile() && st.size <= MAX_IMAGE ? [{ path: file, type }] : [];
  });
}
