#!/usr/bin/env python3
"""One-hour owner-only sign-in display, expressly approved for this pilot.
No writer request or route uses this display. Tunnel its loopback web port over SSH.
"""
import subprocess
import socket
import time

common=['sudo','systemd-run','--collect','-p','User=trst-chatgpt-pilot',
        '-p','Group=trst-chatgpt-pilot','-p','RuntimeMaxSec=3600',
        '-p','MemoryMax=96M','-p','MemorySwapMax=0','-p','CPUQuota=20%',
        '-p','UMask=0077']
subprocess.run(common+['--unit=trst-chatgpt-pilot-admin-vnc',
    '--setenv=DISPLAY=:97','--setenv=XAUTHORITY=/var/lib/trst-chatgpt-pilot/.Xauthority',
    '/usr/bin/x11vnc','-display',':97','-auth','/var/lib/trst-chatgpt-pilot/.Xauthority',
    '-listen','127.0.0.1','-localhost','-rfbport','5907','-nopw','-forever','-shared','-noxdamage'],check=True)
subprocess.run(common+['--unit=trst-chatgpt-pilot-admin-web','/usr/bin/websockify',
    '--web=/usr/share/novnc','127.0.0.1:6097','127.0.0.1:5907'],check=True)
for port in (5907,6097):
    deadline=time.monotonic()+10
    while True:
        try:
            with socket.create_connection(('127.0.0.1',port),timeout=.5): break
        except OSError:
            if time.monotonic()>deadline: raise RuntimeError('Private owner sign-in listener did not start.')
            time.sleep(.1)
print('PRIVATE_OWNER_LOGIN_READY LOOPBACK_WEB_PORT=6097 MAX_LIFETIME_SECONDS=3600')
