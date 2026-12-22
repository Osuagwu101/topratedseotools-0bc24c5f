#!/usr/bin/env python3
"""Exercise the real coturn binary privately; never opens a public listener."""
import base64
import hashlib
import hmac
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time

root=Path('/opt/trst-chatgpt-pilot/turn')
env={**os.environ,'LD_LIBRARY_PATH':str(root/'usr/lib/x86_64-linux-gnu')}
secret=secrets.token_hex(32)
username=str(int(time.time())+300)+':'+secrets.token_hex(16)
credential=base64.b64encode(hmac.new(secret.encode(),username.encode(),hashlib.sha1).digest()).decode()
port=41946
with tempfile.TemporaryDirectory(prefix='trst-coturn-check-') as directory:
    config=Path(directory)/'turnserver.conf'
    config.write_text(f'''listening-ip=127.0.0.1
relay-ip=127.0.0.1
listening-port={port}
min-port=56040
max-port=56060
realm=private-pilot-fixture
use-auth-secret
static-auth-secret={secret}
fingerprint
no-tls
no-dtls
no-cli
allow-loopback-peers
relay-threads=1
pidfile={directory}/turn.pid
log-file={directory}/turn.log
''')
    config.chmod(0o600)
    server=subprocess.Popen([str(root/'usr/bin/turnserver'),'-c',str(config)],env=env,
                            stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    try:
        deadline=time.monotonic()+10
        while True:
            if server.poll() is not None: raise RuntimeError('Private coturn exited before readiness.')
            try:
                with socket.create_connection(('127.0.0.1',port),timeout=.2): break
            except OSError:
                if time.monotonic()>deadline: raise RuntimeError('Private coturn did not start.')
                time.sleep(.1)
        test=subprocess.run([str(root/'usr/bin/turnutils_uclient'),'-y','-u',username,'-w',credential,
                             '-p',str(port),'-n','4','127.0.0.1'],env=env,capture_output=True,text=True,timeout=45)
        output=test.stdout+test.stderr
        if test.returncode or 'Total lost packets 0' not in output or 'tot_send_msgs=16, tot_recv_msgs=16' not in output:
            # Only synthetic fixture statistics, never credentials or provider content.
            stats=[line for line in output.splitlines() if any(x in line for x in ('tot_recv_msgs','lost packets','error','ERROR'))]
            raise RuntimeError('Private coturn media test failed: '+str(stats[-5:]))
        print(json.dumps({'realCoturn':'passed','authenticatedAllocation':True,'receivedMessages':16,'lostPackets':0,'publicListenersCreated':False}))
    finally:
        server.terminate()
        try: server.wait(timeout=5)
        except subprocess.TimeoutExpired:
            server.kill();server.wait()
