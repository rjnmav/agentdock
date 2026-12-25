#!/usr/bin/env python3
"""Installs, updates, rolls back and removes a built release, as a user would.
Usage: python3 test/install.py   (after `npm run build && npm run release -- x64`)
Runs as a separate service (agentdock-test) with its own folders, beside any real AgentDock."""
import functools, hashlib, http.server, json, os, platform, pty, re, select, shutil, socket, subprocess, sys, tempfile, threading, time, urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ARCH = {'x86_64': 'x64', 'aarch64': 'arm64'}[platform.machine()]
VERSION = json.loads((ROOT / 'package.json').read_text())['version']
tmp = Path(tempfile.mkdtemp(prefix='agentdock-install-')); home = tmp / 'home with space'; site = tmp / 'site'; home.mkdir(); site.mkdir()
SERVICE = 'agentdock-test'
real_config = os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))
def free():
    with socket.socket() as s: s.bind(('127.0.0.1', 0)); return s.getsockname()[1]
port, web = free(), free()
env = {**os.environ, 'HOME': str(home), 'XDG_CONFIG_HOME': real_config, 'AGENTDOCK_SERVICE': SERVICE, 'AGENTDOCK_CONFIG_DIR': str(home / 'config'), 'AGENTDOCK_DATA_DIR': str(home / 'data'), 'AGENTDOCK_DOWNLOAD': f'http://127.0.0.1:{web}'}
failed = 0
def ok(name, good, info=''):
    global failed
    print('PASS' if good else 'FAIL', name, '' if good else f'\n{info}', flush=True); failed += not good

def pack(version, breaks=False):
    """Publishes the built release under another version number, optionally one that cannot start."""
    work = tmp / 'pack'; shutil.rmtree(work, ignore_errors=True); work.mkdir(); name = f'agentdock-{version}-linux-{ARCH}'
    subprocess.run(['tar', '-xzf', ROOT / f'release/agentdock-{VERSION}-linux-{ARCH}.tar.gz', '-C', work], check=True)
    if version != VERSION:
        (work / f'agentdock-{VERSION}-linux-{ARCH}').rename(work / name)
        for f in (work / name / 'app').glob('*.mjs'): f.write_text(f.read_text().replace(f'"{VERSION}"', f'"{version}"'))
    if breaks: (work / name / 'app/server.mjs').write_text('process.exit(1)')
    out = site / f'download/v{version}'; out.mkdir(parents=True); file = out / f'{name}.tar.gz'
    subprocess.run(['tar', '--use-compress-program=gzip -1', '-cf', file, '-C', work, name], check=True)
    (out / 'SHA256SUMS').write_text(f'{hashlib.sha256(file.read_bytes()).hexdigest()}  {file.name}\n'); shutil.copy(ROOT / 'install.sh', out)

def run(command, answers=(), timeout=70, **more):
    """Runs a command in a terminal of its own, answering prompts as they appear."""
    pid, fd = pty.fork()
    if pid == 0: os.chdir(home); os.execvpe('bash', ['bash', '-c', command], {**env, **more})
    out, seen, answers, end = '', 0, list(answers), time.time() + timeout
    while time.time() < end:
        if select.select([fd], [], [], .2)[0]:
            try: data = os.read(fd, 9000)
            except OSError: break
            if not data: break
            out += data.decode('utf8', 'replace')
        if answers and answers[0][0] in out[seen:]:
            seen = len(out); time.sleep(.3); os.write(fd, (answers.pop(0)[1] + '\r').encode())
    else: os.kill(pid, 9)
    return os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]), out
def cli(*a, **k): return run(f'"$HOME/.local/bin/agentdock" {" ".join(a)}', **k)
def current(): return os.path.basename(os.readlink(home / '.local/lib/agentdock/current'))
def page():
    try:
        with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/me', timeout=5) as r: return json.load(r)
    except Exception as e: return str(e)
def curl(version): return f'curl -fsSL {env["AGENTDOCK_DOWNLOAD"]}/download/v{version}/install.sh | bash'

try:
    major, minor, patch = map(int, VERSION.split('-')[0].split('.'))
    good, bad, damaged = f'{major}.{minor}.{patch + 1}', f'{major}.{minor}.{patch + 2}', f'{major}.{minor}.{patch + 3}'
    pack(VERSION); pack(good); pack(bad, breaks=True); pack(damaged)
    with open(next((site / f'download/v{damaged}').glob('*.tar.gz')), 'ab') as f: f.write(b'x')
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', web), functools.partial(Quiet, directory=str(site))).serve_forever, daemon=True).start()
    (home / 'config').mkdir(); (home / 'config/config.json').write_text(json.dumps({'access': {'local': {'port': port, 'url': f'http://localhost:{port}'}}, 'telegram': {'token': ''}}))

    code, out = run(curl(VERSION), [('Choose a password', 'test-password-1'), ('Type it again', 'test-password-1')], AGENTDOCK_VERSION=f'v{VERSION}')
    ok('installs through a pipe, asking for a password', code == 0 and 'AgentDock is running' in out and 'test-password-1' not in out, out)
    ok('the page answers', page() == {'loggedIn': False, 'passwordSet': True, 'needsCode': False}, page())
    with urllib.request.urlopen(f'http://127.0.0.1:{port}/') as r: html = r.read().decode()
    asset = re.search(r'/assets/[^"]+\.js', html); ok('the page files are included', bool(asset) and len(urllib.request.urlopen(f'http://127.0.0.1:{port}{asset[0]}').read()) > 100_000, html)
    code, out = cli('status'); ok('status', f'{VERSION}: running' in out, out)
    code, out = run(curl(VERSION), AGENTDOCK_VERSION=f'v{VERSION}'); ok('installing again changes nothing', code == 0 and 'already installed' in out, out)
    code, out = cli('update', AGENTDOCK_VERSION=f'v{good}'); ok('updates', code == 0 and current() == good and page() != '' and isinstance(page(), dict), out)
    code, out = cli('update', AGENTDOCK_VERSION=f'v{bad}'); ok('a version that cannot start is rolled back', code == 1 and 'was put back' in out and current() == good and isinstance(page(), dict), out)
    code, out = cli('update', AGENTDOCK_VERSION=f'v{damaged}'); ok('a damaged download is refused', code == 1 and 'wrong checksum' in out and current() == good and isinstance(page(), dict), out)
    code, out = cli('update', AGENTDOCK_VERSION='v../../x'); ok('a strange version is refused', code == 1 and 'no release' in out, out)
    left = sorted(p.name for p in (home / '.local/lib/agentdock').iterdir()); ok('nothing is left behind', left == ['current', 'versions'], left)
    code, out = cli('uninstall', answers=[('Remove AgentDock', 'y'), ('Also delete', 'n')])
    ok('uninstalls and keeps settings', code == 0 and not (home / '.local/lib/agentdock').exists() and not (home / '.local/bin/agentdock').is_symlink() and (home / 'config/config.json').exists() and isinstance(page(), str), out)
    code, out = run(curl(VERSION), [('password', 'test-password-1'), ('Type it again', 'test-password-1')], AGENTDOCK_VERSION=f'v{VERSION}'); ok('installs again after that', code == 0 and isinstance(page(), dict), out)
    code, out = cli('uninstall', answers=[('Remove AgentDock', 'y'), ('Also delete', 'y')]); ok('uninstalls with its data', code == 0 and not (home / 'config').exists() and not (home / 'data').exists(), out)
finally:
    subprocess.run(['systemctl', '--user', 'disable', '--now', SERVICE], capture_output=True)
    (Path(real_config) / f'systemd/user/{SERVICE}.service').unlink(missing_ok=True); subprocess.run(['systemctl', '--user', 'daemon-reload'])
    shutil.rmtree(tmp, ignore_errors=True)
sys.exit(1 if failed else 0)
