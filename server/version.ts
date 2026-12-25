import fs from 'node:fs';
import path from 'node:path';

declare const __RELEASE__: string | undefined; // filled in by scripts/release.ts
/** The version when installed from a release; null in a copy of the source. */
export const RELEASE = typeof __RELEASE__ === 'undefined' ? null : __RELEASE__;
export const VERSION: string = RELEASE ?? JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../package.json'), 'utf8')).version;
/** How to type one of our commands here. */
export const command = (name: string, args = '') => RELEASE ? `agentdock ${name}${args && ` ${args}`}` : `npm run ${name}${args && ` -- ${args}`}`;
