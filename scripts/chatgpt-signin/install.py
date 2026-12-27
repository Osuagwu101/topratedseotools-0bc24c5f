#!/usr/bin/env python3
"""Install the Admin sign-in gate. Run with sudo on the server, from this folder.
Leaves the ChatGPT browser and relay running untouched."""
import os, pwd, secrets, shutil, subprocess, time
from pathlib import Path

here = Path(__file__).resolve().parent
site = Path('/etc/nginx/sites-available/chatgpt-account1-pilot')
enabled = Path('/etc/nginx/sites-enabled/chatgpt-account1-pilot')
if enabled.exists():
    site = enabled.resolve()
block = '''    location ^~ /signin/ {
        proxy_pass http://127.0.0.1:6190;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_read_timeout 900s;
        proxy_send_timeout 900s;
    }
'''
marker = '    location /admin { return 404; }\n'
text = site.read_text()
if 'location ^~ /signin/' not in text and text.count(marker) != 1:
    raise SystemExit('Unexpected web settings; nothing changed.')

user = pwd.getpwnam('ubuntu')
Path('/opt/trst-chatgpt-signin').mkdir(mode=0o755, exist_ok=True)
shutil.copy(here / 'signin.mjs', '/opt/trst-chatgpt-signin/signin.mjs')
os.chmod('/opt/trst-chatgpt-signin/signin.mjs', 0o644)
etc = Path('/etc/trst-chatgpt-signin')
etc.mkdir(mode=0o750, exist_ok=True)
os.chown(etc, 0, user.pw_gid)
key = etc / 'secret'
if not key.exists():
    key.write_text(secrets.token_urlsafe(48) + '\n')
os.chown(key, 0, user.pw_gid)
os.chmod(key, 0o640)
for unit in ('trst-chatgpt-signin.service', 'trst-chatgpt-signin-vnc.service', 'trst-chatgpt-signin-web.service'):
    shutil.copy(here / unit, '/etc/systemd/system/' + unit)
    os.chmod('/etc/systemd/system/' + unit, 0o644)
subprocess.run(['systemctl', 'daemon-reload'], check=True)
subprocess.run(['systemctl', 'enable', 'trst-chatgpt-signin.service'], check=True)
subprocess.run(['systemctl', 'restart', 'trst-chatgpt-signin.service'], check=True)

if 'location ^~ /signin/' not in text:
    backup = Path('/var/backups/trst-chatgpt-signin')
    backup.mkdir(mode=0o700, parents=True, exist_ok=True)
    shutil.copy2(site, backup / f'nginx-{int(time.time())}.conf')
    site.write_text(text.replace(marker, marker + block))
    try:
        subprocess.run(['nginx', '-t'], check=True)
    except subprocess.CalledProcessError:
        site.write_text(text)
        raise
    subprocess.run(['systemctl', 'reload', 'nginx'], check=True)
print('SIGNIN_GATE_INSTALLED')
