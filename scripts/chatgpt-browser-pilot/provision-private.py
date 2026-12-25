#!/usr/bin/env python3
"""Provision only loopback pilot services. Run as ubuntu from its separate checkout."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import secrets
import socket
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[2]
EXPECTED = Path("/home/ubuntu/pilots/chatgpt-account1")
PRIVATE = Path("/etc/trst-chatgpt-pilot")
PROFILE = Path("/var/lib/trst-chatgpt-pilot")
PILOT_USER = "trst-chatgpt-pilot"
RELAY_ROOT = Path("/opt/trst-chatgpt-pilot")
PROTECTED = [Path("/etc/nginx/sites-enabled/chatgpt-proxy"),
             Path("/etc/nginx/sites-enabled/topratedseotools")]

def output(*command):
    return subprocess.check_output(command, text=True)

def run(*command, **options):
    subprocess.run(command, check=True, **options)

def private_install(target, text, mode="600"):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", delete=False) as staged:
        staged.write(text)
        staged_path = Path(staged.name)
    staged_path.chmod(0o600)
    try:
        run("sudo", "install", "-m", mode, str(staged_path), str(target))
    finally:
        staged_path.unlink(missing_ok=True)

def chatgpt_root_port(config):
    root_ports = set()
    for location in re.finditer(r"location\s+(?:=\s+)?/\s*\{",config):
        depth = 1
        end = location.end()
        while end < len(config) and depth:
            depth += (config[end] == "{") - (config[end] == "}")
            end += 1
        target = re.search(r"proxy_pass\s+http://127\.0\.0\.1:(\d+);", config[location.end():end-1])
        if target:
            root_ports.add(target.group(1))
    if len(root_ports) != 1:
        raise ValueError("Cannot identify the dedicated ChatGPT root route.")
    return root_ports.pop()

def main():
    if ROOT != EXPECTED:
        raise SystemExit("Provisioning requires the dedicated pilot checkout.")
    unit_names = ["display", "browser", "relay", "app"]
    private_environment_exists = subprocess.run(
        ["sudo", "test", "-f", str(PRIVATE/"app.env")],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    ).returncode == 0
    if private_environment_exists and all(
        Path("/etc/systemd/system", f"trst-chatgpt-pilot-{name}.service").is_file() for name in unit_names
    ):
        print("PRIVATE_PILOT_ALREADY_PROVISIONED")
        raise SystemExit(0)

    before = {str(path): hashlib.sha256(output("sudo","cat",str(path)).encode()).hexdigest()
              for path in PROTECTED if path.exists()}
    processes = json.loads(output("pm2","jlist"))
    config = output("sudo","cat","/etc/nginx/sites-enabled/chatgpt-proxy")
    port = chatgpt_root_port(config)
    def process_ports(item):
        env = item["pm2_env"]
        nested = env.get("env",{})
        return {str(value) for value in (
            env.get("PORT"), env.get("NITRO_PORT"), nested.get("PORT"), nested.get("NITRO_PORT")
        ) if value is not None}
    live = next((item for item in processes if port in process_ports(item)
                and item["pm2_env"].get("status") == "online"),None)
    if not live:
        raise SystemExit("The current ChatGPT process is unavailable.")
    live_root = Path(live["pm2_env"]["pm_cwd"]).resolve()
    if ROOT.resolve() == live_root:
        raise SystemExit("The pilot cannot use a production release directory.")
    for candidate in (3379,6139,9239):
        with socket.socket() as probe:
            try:
                probe.bind(("127.0.0.1",candidate))
            except OSError:
                raise SystemExit(f"Pilot port {candidate} is already occupied.")
    run("sudo","-n","true")
    if not (ROOT/"node_modules").exists():
        shutil.copytree(live_root/"node_modules", ROOT/"node_modules", symlinks=True)
    if not (ROOT/".output/server/index.mjs").is_file():
        run("sudo","systemd-run","--wait","--pipe","--collect",
            "--unit=trst-chatgpt-pilot-build",
            "-p","User=ubuntu","-p","WorkingDirectory="+str(ROOT),
            "-p","MemoryMax=768M","-p","MemorySwapMax=0","-p","CPUQuota=40%",
            "/usr/bin/env","NODE_OPTIONS=--max-old-space-size=512","npm","run","build")

    spec=importlib.util.spec_from_file_location("pilot_env_reader", ROOT/"scripts/deploy/ovh_deploy_main.py")
    environment=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(environment)
    source=environment.private_environment_source(live,live_root)
    wanted=["SUPABASE_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_PUBLISHABLE_KEY",
            "CHATGPT_SESSION_ENCRYPTION_KEY","CHATGPT_DURABLE_HISTORY","CHATGPT_ATTACHMENT_HISTORY"]
    # Read only selected runtime values into private process memory.
    node="const names="+json.dumps(wanted)+";process.stdout.write(JSON.stringify(Object.fromEntries(names.filter(k=>process.env[k]).map(k=>[k,process.env[k]]))))"
    values=json.loads(output("/usr/bin/node","--env-file="+str(source),"-e",node))
    runtime=environment.process_environment(live)
    for name in wanted:
        if name in runtime:
            values[name]=runtime[name]
    if not values.get("SUPABASE_URL") or not values.get("SUPABASE_SERVICE_ROLE_KEY"):
        raise SystemExit("The pilot needs the existing backend configuration.")
    run("sudo","install","-d","-m","700",str(PRIVATE))
    run("sudo","install","-d","-m","755",str(RELAY_ROOT))
    run("sudo","install","-m","644",str(ROOT/"scripts/chatgpt-browser-pilot/relay.mjs"),str(RELAY_ROOT/"relay.mjs"))
    try:
        output("id",PILOT_USER)
    except subprocess.CalledProcessError:
        run("sudo","useradd","--system","--create-home","--home-dir",str(PROFILE),
            "--shell","/usr/sbin/nologin",PILOT_USER)
    run("sudo","install","-d","-m","700","-o",PILOT_USER,"-g",PILOT_USER,str(PROFILE))
    secret=secrets.token_hex(32)
    qa=str(uuid.uuid4())
    values.update({
        "CHATGPT_BROWSER_PILOT":"1",
        "CHATGPT_PROXY_PUBLIC_ORIGIN":"https://chatgpt-pilot.topratedseotools.com",
        "CHATGPT_STRICT_BROWSER_PRIVACY":"1",
        "CHATGPT_PILOT_RELAY_URL":"http://127.0.0.1:6139/request",
        "CHATGPT_PILOT_RELAY_KEY":secret,
        # Until a dedicated QA identity is registered, this private lane admits no existing writer.
        "CHATGPT_PILOT_USER_IDS":qa,
        "PORT":"3379","NITRO_PORT":"3379","HOST":"127.0.0.1","NITRO_HOST":"127.0.0.1",
    })
    private_install(PRIVATE/"app.env","".join(k+"="+json.dumps(v)+"\n" for k,v in values.items()))
    private_install(PRIVATE/"relay.env","CHATGPT_PILOT_RELAY_KEY="+secret+"\nCHATGPT_PILOT_CDP_PORT=9239\n")
    xauth=PROFILE/".Xauthority"
    run("sudo","-u",PILOT_USER,"touch",str(xauth))
    run("sudo","chmod","600",str(xauth))
    run("sudo","-u",PILOT_USER,"xauth","-f",str(xauth),"source","-",
        input="add :97 . "+secrets.token_hex(16)+"\n",text=True,
        stdout=subprocess.DEVNULL)
    units={
    "display":f"""[Unit]
    Description=TopRated isolated ChatGPT pilot display
    [Service]
    User={PILOT_USER}
    Group={PILOT_USER}
    ExecStart=/usr/bin/Xvfb :97 -screen 0 1280x900x24 -nolisten tcp -auth {xauth}
    Restart=on-failure
    MemoryMax=64M
    MemorySwapMax=0
    CPUQuota=20%
    UMask=0077
    """,
    "browser":f"""[Unit]
    Description=TopRated isolated ChatGPT Account 1 browser
    After=trst-chatgpt-pilot-display.service
    Requires=trst-chatgpt-pilot-display.service
    [Service]
    User={PILOT_USER}
    Group={PILOT_USER}
    Environment=HOME={PROFILE}
    Environment=DISPLAY=:97
    Environment=XAUTHORITY={xauth}
    ExecStart=/usr/bin/google-chrome-stable --remote-debugging-port=9239 --remote-debugging-address=127.0.0.1 --user-data-dir={PROFILE}/profile --no-first-run --no-default-browser-check --disable-sync --disable-extensions --disable-dev-shm-usage --window-size=1280,900 https://chatgpt.com/
    Restart=on-failure
    RestartSec=5
    MemoryHigh=768M
    MemoryMax=1024M
    MemorySwapMax=128M
    CPUQuota=40%
    TasksMax=256
    UMask=0077
    """,
    "relay":f"""[Unit]
    Description=TopRated isolated ChatGPT Account 1 request relay
    After=trst-chatgpt-pilot-browser.service
    Requires=trst-chatgpt-pilot-browser.service
    [Service]
    User={PILOT_USER}
    Group={PILOT_USER}
    EnvironmentFile={PRIVATE}/relay.env
    WorkingDirectory={RELAY_ROOT}
    ExecStart=/usr/bin/node {RELAY_ROOT}/relay.mjs
    Restart=on-failure
    RestartSec=5
    MemoryMax=96M
    MemorySwapMax=0
    CPUQuota=30%
    UMask=0077
    """,
    "app":f"""[Unit]
    Description=TopRated isolated ChatGPT Account 1 pilot app
    After=trst-chatgpt-pilot-relay.service
    [Service]
    User=ubuntu
    Group=ubuntu
    EnvironmentFile={PRIVATE}/app.env
    WorkingDirectory={ROOT}
    ExecStart=/usr/bin/node {ROOT}/.output/server/index.mjs
    Restart=on-failure
    RestartSec=5
    MemoryMax=256M
    MemorySwapMax=0
    CPUQuota=40%
    UMask=0077
    """
    }
    for name,text in units.items():
        private_install(Path("/etc/systemd/system")/f"trst-chatgpt-pilot-{name}.service",text,"644")
    run("sudo","systemctl","daemon-reload")
    run("sudo","systemctl","start",*[f"trst-chatgpt-pilot-{name}.service" for name in units])
    after={name:hashlib.sha256(output("sudo","cat",name).encode()).hexdigest() for name in before}
    if before != after:
        raise SystemExit("A protected production configuration changed during provisioning.")
    print("PRIVATE_PILOT_PROVISIONED production_config_unchanged=true")

if __name__ == "__main__":
    main()
