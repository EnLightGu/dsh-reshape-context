"""测试鱼: Windows / Python 3.12. Never attach to an existing DSH process."""
import hashlib
import http.client
from http.cookies import SimpleCookie
import json
import msvcrt
import os
import re
from pathlib import Path
import shutil
import socket
import subprocess as sp
import sys
import tarfile
import threading
import time
from urllib.parse import urlsplit
import uuid

ROOT = Path(__file__).resolve().parents[1]
HOME = ROOT / '.preview/dsh-home'
PROFILE = HOME / 'profiles/preview'
STATE = ROOT / '.preview/test-fish'
NAME = 'dsh-reshape-context'
LIVE = PROFILE / 'node_modules' / NAME
BACKUP = STATE / 'previous'
STOP = STATE / 'stop'
PORT = 42531
QUIET = dict(stdin=sp.DEVNULL, stdout=sp.DEVNULL, stderr=sp.DEVNULL,
             creationflags=sp.CREATE_NO_WINDOW, cwd=ROOT)


def check(condition, message):
    if not condition:
        raise SystemExit('测试鱼 | ' + message)


def validate():
    for item in (HOME, PROFILE, STATE, LIVE, BACKUP):
        check(item.resolve() == item, 'unexpected link in isolated path')
    check((PROFILE / 'cordis.yml').is_file(), 'preview profile missing')
    STATE.mkdir(exist_ok=True)


def lock(name):
    handle = (STATE / name).open('a+b')
    try:
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        handle.close()
        return None
    return handle


def managed():
    handle = lock('server.lock')
    if handle is None:
        return True
    handle.close()
    return False


def listening():
    with socket.socket() as sock:
        sock.settimeout(.4)
        return sock.connect_ex(('127.0.0.1', PORT)) == 0


def wait_for(test, message, seconds=45):
    until = time.monotonic() + seconds
    while not test():
        check(time.monotonic() < until, message)
        time.sleep(.3)


def probe(stream, result):
    # Consume the single-use URL only in memory. Never follow an external redirect.
    for line in stream:
        match = re.search(rb'http://localhost:42531/[^\s\x1b]+', line)
        if not match:
            continue
        try:
            url = urlsplit(match.group().decode('ascii'))
            path = url.path + ('?' + url.query if url.query else '')
            cookies = SimpleCookie()
            for _ in range(3):
                conn = http.client.HTTPConnection('127.0.0.1', PORT, timeout=5)
                headers = {'Host': f'localhost:{PORT}', 'Cookie': '; '.join(
                    m.OutputString(attrs=[]) for m in cookies.values())}
                conn.request('GET', path, headers=headers)
                response = conn.getresponse()
                for value in response.headers.get_all('Set-Cookie', []):
                    cookies.load(value)
                ok = response.status == 200 and response.headers.get_content_type() == 'text/html'
                conn.close()
                if ok:
                    result.set()
                    return
                if response.status not in (301, 302, 303, 307, 308):
                    break
                path = '/'
        except Exception:
            return


def serve(smoke=False):
    guard = lock('server.lock')
    check(guard is not None and not listening(), 'busy')
    # Mirror the installed dsh.cmd launcher without invoking a shell.
    cli = Path(shutil.which('dsh.cmd')).resolve().parents[3]
    exe = cli.parent / 'DeepSeek Harness.exe'
    entry = cli / 'app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('DSH_')}
    env.update(DSH_HOME=str(HOME), ELECTRON_RUN_AS_NODE='1',
               DSH_RESHAPE_COST_FILE=str(STATE / 'cost.ndjson'))
    args = [exe, '--expose-internals', entry, '--profile', 'preview', '--no-open',
            '--host', '127.0.0.1', '--port', str(PORT), '--trusted-host',
            f'localhost:{PORT}', '--public-url', f'http://localhost:{PORT}']
    options = dict(QUIET)
    if smoke:
        options.update(stdout=sp.PIPE, stderr=sp.STDOUT)
    with sp.Popen(args, env=env, **options) as child:
        try:
            if smoke:
                result = threading.Event()
                threading.Thread(target=probe, args=(child.stdout, result), daemon=True).start()
                check(result.wait(30), 'authenticated HTML probe failed')
                print('测试鱼 | HTTP 200 HTML')
                return
            while child.poll() is None and not STOP.exists():
                time.sleep(.25)
        finally:
            if child.poll() is None:
                child.terminate()
            child.wait(timeout=15)


def start():
    check(not managed() and not listening(), 'already running or port occupied')
    STOP.unlink(missing_ok=True)
    child = sp.Popen([sys.executable, __file__, '_serve'], **QUIET)
    try:
        wait_for(lambda: child.poll() is not None or (managed() and listening()), 'startup timeout')
        time.sleep(.5)
        check(child.poll() is None and managed() and listening(), 'startup failed')
    except BaseException:
        if child.poll() is None:
            STOP.touch()
        raise


def stop():
    if managed():
        STOP.touch()
        wait_for(lambda: not managed(), 'stop timeout')
    check(not listening(), 'foreign listener, refusing to interfere')


def manifest(path):
    check((path / 'package.json').is_file(), 'missing plugin')
    pkg = json.loads((path / 'package.json').read_bytes())
    check(pkg['name'] == NAME, 'wrong package')
    return pkg


def fingerprint(path):
    digest = hashlib.sha256()
    for f in sorted(path.rglob('*')):
        check(not f.is_symlink() and not f.is_junction(), 'linked package file')
        if f.is_file():
            digest.update(f.relative_to(path).as_posix().encode() + b'\0')
            digest.update(hashlib.sha256(f.read_bytes()).digest())
    return digest.hexdigest()


def swap(rollback):
    check(not managed() and not listening(), 'stop preview first')
    old = manifest(LIVE)
    stage = STATE / uuid.uuid4().hex
    stage.mkdir()
    if rollback:
        candidate = BACKUP
    else:
        sp.run(['node', 'scripts/verify-release.mjs'], cwd=ROOT, check=True)
        pkg = manifest(ROOT)
        archive = ROOT / 'dist' / f"{NAME}-{pkg['version']}.tgz"
        with tarfile.open(archive) as tar:
            for member in tar:
                check(member.isfile() and member.name.startswith('package/'), 'unexpected archive entry')
                tar.extract(member, stage, filter='data')
        candidate = stage / 'package'
        check(manifest(candidate)['version'] == pkg['version'], 'version mismatch')
    new = manifest(candidate)
    for key in ('dependencies', 'optionalDependencies', 'peerDependencies'):
        check(old.get(key) == new.get(key), 'dependency changes require isolated profile reinstall')
    expected = fingerprint(candidate)
    check(not managed() and not listening(), 'preview started during preparation')
    if BACKUP.exists() and not rollback:
        BACKUP.rename(stage / 'older')
    LIVE.rename(stage / 'old')
    try:
        candidate.rename(LIVE)
        check(fingerprint(LIVE) == expected, 'installed bytes differ')
        (stage / 'old').rename(BACKUP)
    except BaseException:
        if LIVE.exists():
            LIVE.rename(candidate)
        (stage / 'old').rename(LIVE)
        if (stage / 'older').exists():
            (stage / 'older').rename(BACKUP)
        raise


if __name__ == '__main__':
    validate()
    action = sys.argv[1] if len(sys.argv) == 2 else 'status'
    if action == '_serve':
        serve()
        sys.exit()
    controller = lock('command.lock')
    check(controller is not None, 'another operation in progress')
    check(action in ('status', 'start', 'stop', 'restart', 'install', 'rollback', 'smoke'), 'unknown command')
    if action == 'smoke':
        serve(smoke=True)
    if action in ('stop', 'restart'):
        stop()
    if action in ('start', 'restart'):
        start()
    if action in ('install', 'rollback'):
        swap(action == 'rollback')
    print('测试鱼 | preview | 127.0.0.1:42531 | managed:', managed(), 'listening:', listening(),
          '|', manifest(LIVE)['version'], fingerprint(LIVE))
