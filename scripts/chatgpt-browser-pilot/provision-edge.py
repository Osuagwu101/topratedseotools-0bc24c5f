#!/usr/bin/env python3
"""Stage isolated HTTP/TURN services; activate only after pilot DNS and TLS exist."""
import argparse
import hashlib
import json
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile

ROOT = Path('/home/ubuntu/pilots/chatgpt-account1')
PRIVATE = Path('/etc/trst-chatgpt-pilot')
SITE = Path('/etc/nginx/sites-available/chatgpt-account1-pilot')
LINK = Path('/etc/nginx/sites-enabled/chatgpt-account1-pilot')
WEBROOT = Path('/var/lib/trst-chatgpt-pilot-acme')
CERT = Path('/etc/letsencrypt/live/trst-chatgpt-pilot')
TURN = Path('/opt/trst-chatgpt-pilot/turn')
IP = '142.44.162.207'
HOSTS = ('chatgpt-pilot.topratedseotools.com', 'voice-pilot.topratedseotools.com')
PROTECTED = ('/etc/nginx/sites-enabled/chatgpt-proxy', '/etc/nginx/sites-enabled/topratedseotools')

def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)

def capture(*args):
    return subprocess.check_output(args, text=True)

def install(path, content, mode='600', group=None):
    with tempfile.NamedTemporaryFile(mode='w', delete=False) as handle:
        handle.write(content)
        temp = Path(handle.name)
    temp.chmod(0o600)
    try:
        args = ['sudo','install','-m',mode]
        if group:
            args += ['-g',group]
        run(*args,str(temp),str(path))
    finally:
        temp.unlink(missing_ok=True)

def http_config():
    return f'''# Dedicated pilot only; production vhosts are never edited.
server {{
    listen 80;
    server_name {' '.join(HOSTS)};
    access_log off;
    location ^~ /.well-known/acme-challenge/ {{ root {WEBROOT}; default_type text/plain; }}
    location / {{ return 404; }}
}}
'''

def https_config():
    return http_config()+f'''
server {{
    listen 443 ssl;
    server_name {HOSTS[0]};
    ssl_certificate {CERT}/fullchain.pem;
    ssl_certificate_key {CERT}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    client_max_body_size 75m;
    location /admin {{ return 404; }}
    location / {{
        proxy_pass http://127.0.0.1:3379;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 600s;
    }}
}}
server {{
    listen 443 ssl;
    server_name {HOSTS[1]};
    ssl_certificate {CERT}/fullchain.pem;
    ssl_certificate_key {CERT}/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    access_log off;
    location / {{ return 404; }}
}}
'''

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--activate',action='store_true')
    args=parser.parse_args()
    if Path(__file__).resolve().parents[2] != ROOT:
        raise SystemExit('Use only the separate pilot checkout.')
    before={p:hashlib.sha256(capture('sudo','cat',p).encode()).hexdigest() for p in PROTECTED}
    for port in (3478,5349):
        # Refuse to overwrite another TURN instance; the existing pilot can be rerun.
        for kind in (socket.SOCK_STREAM,socket.SOCK_DGRAM):
            with socket.socket(socket.AF_INET,kind) as probe:
                try: probe.bind((IP,port))
                except OSError:
                    raise SystemExit('A TURN listener is already running. Inspect it before changing configuration.')
    package=ROOT.parent/'chatgpt-turn-package/root'
    if not (package/'usr/bin/turnserver').is_file():
        raise SystemExit('Download and extract the official Ubuntu coturn package and dependencies first.')
    run('sudo','install','-d','-m','755',str(TURN),str(WEBROOT))
    run('sudo','cp','-a',str(package/'usr'),str(TURN))
    secret_file=PRIVATE/'turn.secret'
    if subprocess.run(['sudo','test','-s',str(secret_file)]).returncode:
        install(secret_file,secrets.token_hex(32)+'\n')
    secret=capture('sudo','cat',str(secret_file)).strip()
    example=(ROOT/'scripts/chatgpt-browser-pilot/voice/turnserver.conf.example').read_text()
    config=example.replace('REPLACE_WITH_THE_PRIVATE_PILOT_TURN_SECRET',secret)
    config=config.replace('/etc/letsencrypt/live/voice-pilot.topratedseotools.com','/etc/trst-chatgpt-pilot/tls')
    config += f'\nuserdb=/var/lib/trst-chatgpt-pilot-turn/turndb\ndenied-peer-ip={IP}\nlistening-ip={IP}\nrelay-ip={IP}\nno-dtls\nno-tcp-relay\nno-software-attribute\nstale-nonce=600\nrelay-threads=1\n'
    install(PRIVATE/'turnserver.conf',config, '640','trst-chatgpt-pilot')
    unit=f'''[Unit]
Description=TopRated isolated ChatGPT pilot TURN
After=network-online.target
ConditionPathExists={PRIVATE}/tls/fullchain.pem
ConditionPathExists={PRIVATE}/tls/privkey.pem
[Service]
User=trst-chatgpt-pilot
Group=trst-chatgpt-pilot
Environment=LD_LIBRARY_PATH={TURN}/usr/lib/x86_64-linux-gnu
ExecStart={TURN}/usr/bin/turnserver -c {PRIVATE}/turnserver.conf --log-file=stdout --pidfile=
Restart=on-failure
RestartSec=5
MemoryMax=128M
MemorySwapMax=0
CPUQuota=30%
TasksMax=32
NoNewPrivileges=true
ProtectHome=true
ProtectSystem=strict
StateDirectory=trst-chatgpt-pilot-turn
StateDirectoryMode=0700
PrivateTmp=true
RestrictSUIDSGID=true
UMask=0077
'''
    install('/etc/systemd/system/trst-chatgpt-pilot-turn.service',unit,'644')
    # The service user needs only group traversal and the two TURN files, never app.env.
    run('sudo','chown','root:trst-chatgpt-pilot',str(PRIVATE))
    run('sudo','chmod','710',str(PRIVATE))
    run('sudo','systemctl','daemon-reload')
    if not args.activate:
        if subprocess.run(['sudo','test','-e',str(SITE)]).returncode:
            install(SITE,http_config(),'644')
            run('sudo','ln','-s',str(SITE),str(LINK))
            try: run('sudo','nginx','-t')
            except subprocess.CalledProcessError:
                run('sudo','rm',str(LINK))
                raise
            run('sudo','systemctl','reload','nginx')
        print('PILOT_EDGE_STAGED TURN_NOT_STARTED=true FIREWALL_UNCHANGED=true')
    else:
        for host in HOSTS:
            ips={item[4][0] for item in socket.getaddrinfo(host,None,socket.AF_INET)}
            if ips != {IP}: raise SystemExit('Both pilot DNS records must point directly to the pilot server.')
        run('sudo','certbot','certonly','--webroot','-w',str(WEBROOT),'--non-interactive',
            '--cert-name','trst-chatgpt-pilot','-d',HOSTS[0],'-d',HOSTS[1])
        for host in HOSTS:
            run('sudo','openssl','x509','-in',str(CERT/'fullchain.pem'),'-noout','-checkhost',host,
                stdout=subprocess.DEVNULL)
        run('sudo','install','-d','-m','750','-g','trst-chatgpt-pilot',str(PRIVATE/'tls'))
        for name in ('fullchain.pem','privkey.pem'):
            run('sudo','install','-m','640','-g','trst-chatgpt-pilot',str(CERT/name),str(PRIVATE/'tls'/name))
        hook = """#!/bin/sh
set -eu
[ "${RENEWED_LINEAGE:-}" = "/etc/letsencrypt/live/trst-chatgpt-pilot" ] || exit 0
for name in fullchain.pem privkey.pem; do
  install -m 640 -g trst-chatgpt-pilot "$RENEWED_LINEAGE/$name" /etc/trst-chatgpt-pilot/tls/$name
done
systemctl try-restart trst-chatgpt-pilot-turn.service
nginx -t && systemctl reload nginx
"""
        run('sudo','install','-d','-m','755','/etc/letsencrypt/renewal-hooks/deploy')
        install('/etc/letsencrypt/renewal-hooks/deploy/trst-chatgpt-pilot', hook, '700')
        env=capture('sudo','cat',str(PRIVATE/'app.env'))
        lines=[line for line in env.splitlines() if not line.startswith(('CHATGPT_PILOT_TURN_SECRET=','CHATGPT_PILOT_TURN_URLS='))]
        lines += ['CHATGPT_PILOT_TURN_SECRET='+json.dumps(secret),
                  'CHATGPT_PILOT_TURN_URLS='+json.dumps('turn:'+HOSTS[1]+':3478?transport=udp,turns:'+HOSTS[1]+':5349?transport=tcp')]
        install(PRIVATE/'app.env','\n'.join(lines)+'\n')
        install(SITE,https_config(),'644')
        run('sudo','nginx','-t')
        run('sudo','systemctl','start','trst-chatgpt-pilot-turn')
        for rule in ('3478/udp','3478/tcp','5349/tcp','54000:54100/udp'):
            run('sudo','ufw','allow',rule,'comment','ChatGPT isolated pilot TURN')
        run('sudo','systemctl','restart','trst-chatgpt-pilot-app')
        run('sudo','systemctl','reload','nginx')
        print('PILOT_EDGE_ACTIVE')
    after={p:hashlib.sha256(capture('sudo','cat',p).encode()).hexdigest() for p in PROTECTED}
    if before != after: raise SystemExit('A protected production vhost changed.')
    print('PRODUCTION_VHOST_HASHES_UNCHANGED=true')

if __name__=='__main__': main()
