import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.join(import.meta.dirname, '..');
const dirs = new Set(['claude', 'codex', 'agy', 'node'].map(c => path.dirname(execFileSync('which', [c], { encoding: 'utf8' }).trim())));
const PATH = [...dirs, '/usr/local/bin', '/usr/bin', '/bin'].filter((d, i, a) => a.indexOf(d) === i).join(':');
const unit = `[Unit]
Description=AgentDock
After=network-online.target
StartLimitIntervalSec=0

[Service]
WorkingDirectory=${root}
ExecStart=${process.execPath} --disable-warning=ExperimentalWarning --import tsx server/index.ts
Environment=PATH=${PATH}
Restart=always
RestartSec=3
UMask=0022

[Install]
WantedBy=default.target
`;
const file = path.join(os.homedir(), '.config/systemd/user/agentdock.service');
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, unit);
const sc = (...a: string[]) => execFileSync('systemctl', ['--user', ...a], { stdio: 'inherit' });
sc('daemon-reload'); sc('enable', 'agentdock.service'); sc('restart', 'agentdock.service');
console.log(`Installed ${file}`);
