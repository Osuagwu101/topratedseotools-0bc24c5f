#!/usr/bin/env python3
"""Switch the ChatGPT account router to this version. Run with sudo from this folder.
Undo: delete the zz-guard.conf drop-in, then daemon-reload and restart the router."""
import os, shutil, subprocess, time, urllib.request
from pathlib import Path

here = Path(__file__).resolve().parent
dest = Path('/opt/trst-chatgpt-router')
dest.mkdir(mode=0o755, exist_ok=True)
for name in ('entry.mjs', 'router.mjs', 'guard.mjs', 'session-lookup.mjs'):
    shutil.copy(here / name, dest / name)
    os.chmod(dest / name, 0o644)
mode = Path('/etc/trst-chatgpt-router/mode')
mode.parent.mkdir(mode=0o755, exist_ok=True)
if not mode.exists():
    mode.write_text('closed\n')
    os.chmod(mode, 0o644)
drop = Path('/etc/systemd/system/trst-chatgpt-account-router.service.d/zz-guard.conf')
env = '/home/ubuntu/pilots/chatgpt-account1-normal-20261224'
drop.write_text(f'[Service]\nWorkingDirectory={dest}\nExecStart=\nExecStart=/usr/bin/node --env-file={env}/.env --env-file={env}/.runtime.env {dest}/entry.mjs\n')
os.chmod(drop, 0o644)

def restart():
    subprocess.run(['systemctl', 'daemon-reload'], check=True)
    subprocess.run(['systemctl', 'restart', 'trst-chatgpt-account-router.service'], check=True)

restart()
for _ in range(40):
    time.sleep(0.5)
    try:
        if urllib.request.urlopen('http://127.0.0.1:6141/__trst/router-health', timeout=3).read() == b'ready':
            print('ROUTER_INSTALLED')
            break
    except OSError:
        pass
else:
    drop.unlink()
    restart()
    raise SystemExit('New router did not start; previous router restored.')
