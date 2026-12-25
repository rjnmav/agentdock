// Builds the downloads for a release into release/: `npm run release` or `npm run release -- x64`.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { VERSION } from '../server/version.ts';

/** The Node.js that goes in the download, with checksums from nodejs.org. Change all three together. */
const NODE = '24.24.0';
const SHA: Record<string, string> = {
  x64: 'dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937',
  arm64: 'b6f6681e3560e4d61ffbcd6686e25640624276f4b6b28015647bbeee0fb9a5a8',
};
const root = path.join(import.meta.dirname, '..'), out = path.join(root, 'release'), cache = path.join(root, 'node_modules/.cache/node');
const sha256 = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const at = (...p: string[]) => path.join(root, ...p);

async function nodeFor(arch: string) {
  const name = `node-v${NODE}-linux-${arch}`, file = path.join(cache, `${name}.tar.gz`);
  if (!fs.existsSync(file) || sha256(file) !== SHA[arch]) {
    fs.mkdirSync(cache, { recursive: true });
    const r = await fetch(`https://nodejs.org/dist/v${NODE}/${name}.tar.gz`);
    if (!r.ok) throw new Error(`Node.js download failed: ${r.status}`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
    if (sha256(file) !== SHA[arch]) { fs.rmSync(file); throw new Error('The Node.js download has the wrong checksum'); }
  }
  return { name, file };
}
/** Licences of everything that is bundled, as they require. */
function notices() {
  const lock = JSON.parse(fs.readFileSync(at('package-lock.json'), 'utf8')).packages as Record<string, any>;
  return Object.entries(lock).filter(([p, i]) => p && !i.dev && !i.optional && fs.existsSync(at(p))).map(([p, i]) => {
    const file = fs.readdirSync(at(p)).find(f => /^(licen[cs]e|copying)/i.test(f));
    return `${p.replace(/^.*node_modules\//, '')} ${i.version} (${i.license})\n\n${file ? fs.readFileSync(at(p, file), 'utf8').trim() : `Licensed under ${i.license}.`}\n`;
  }).join(`\n${'-'.repeat(72)}\n\n`);
}

const wanted = process.argv.slice(2), arches = wanted.length ? wanted : Object.keys(SHA);
if (arches.some(a => !SHA[a])) throw new Error(`Choose from: ${Object.keys(SHA).join(', ')}`);
if (!fs.existsSync(at('web/dist/index.html'))) throw new Error('Build the page first: npm run build');
fs.rmSync(out, { recursive: true, force: true });
const app = path.join(out, 'app');
await build({
  entryPoints: { server: at('server/index.ts'), cli: at('scripts/cli.ts') }, outdir: app, outExtension: { '.js': '.mjs' },
  bundle: true, platform: 'node', format: 'esm', target: 'node24', define: { __RELEASE__: JSON.stringify(VERSION) }, external: ['bufferutil', 'utf-8-validate'], legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
});
const sums: string[] = [];
for (const arch of arches) {
  const top = `agentdock-${VERSION}-linux-${arch}`, dir = path.join(out, top), node = await nodeFor(arch);
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  execFileSync('tar', ['-xzf', node.file, '-C', dir, '--strip-components=2', `${node.name}/bin/node`]);
  execFileSync('tar', ['-xzf', node.file, '-C', dir, '--strip-components=1', '--transform=s/LICENSE$/NODE-LICENSE/', `${node.name}/LICENSE`]);
  fs.cpSync(app, path.join(dir, 'app'), { recursive: true }); fs.cpSync(at('web/dist'), path.join(dir, 'web/dist'), { recursive: true });
  for (const f of ['bin/agentdock', 'install.sh', 'LICENSE', 'README.md', 'docs/access.md']) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.copyFileSync(at(f), path.join(dir, f)); }
  fs.writeFileSync(path.join(dir, 'THIRD-PARTY-LICENSES'), notices());
  execFileSync('tar', ['-czf', path.join(out, `${top}.tar.gz`), '--owner=0', '--group=0', '--numeric-owner', '-C', out, top]);
  fs.rmSync(dir, { recursive: true }); sums.push(`${sha256(path.join(out, `${top}.tar.gz`))}  ${top}.tar.gz`);
}
fs.rmSync(app, { recursive: true });
fs.copyFileSync(at('install.sh'), path.join(out, 'install.sh')); sums.push(`${sha256(at('install.sh'))}  install.sh`);
fs.writeFileSync(path.join(out, 'SHA256SUMS'), sums.join('\n') + '\n');
for (const f of fs.readdirSync(out)) console.log(`${(fs.statSync(path.join(out, f)).size / 1e6).toFixed(1).padStart(6)} MB  ${f}`);
