#!/usr/bin/env python3
"""Apply only the tool-scoped device-overflow function to the legacy SW runtime.
The legacy process has its own UI/transport; retain it rather than replacing it
with the main application. No sessions, histories, settings or nginx are changed.
"""
from pathlib import Path
import argparse,subprocess,tempfile,os,time
parser=argparse.ArgumentParser()
parser.add_argument("--root",required=True);parser.add_argument("--apply",action="store_true")
args=parser.parse_args()
matches=list((Path(args.root)/".output/server").rglob("stealthwriter-controls.server-*.mjs"))
if len(matches)!=1:raise SystemExit("Expected exactly one StealthWriter controls module")
target=matches[0];before=target.read_text()
start=before.index("async function suspendTopRatedAccountForDeviceLimit(userId) {")
end=before.index("async function reactivateTopRatedAccount(userId) {",start)
replacement='''async function suspendTopRatedAccountForDeviceLimit(userId) {
 const now=new Date().toISOString();
 const controls=await supabaseAdmin.from("stealthwriter_user_controls").update({
   status:"suspended",suspended_reason:"device_limit_exceeded",suspended_at:now,updated_at:now
 }).eq("user_id",userId);
 if(controls.error)throw new Error(controls.error.message);
 const sessions=await supabaseAdmin.from("stealthwriter_proxy_sessions").update({status:"revoked"})
   .eq("user_id",userId).in("status",["issued","active"]);
 if(sessions.error)throw new Error(sessions.error.message);
}
'''
after=before[:start]+replacement+before[end:]
if before==after:print("Tool-scoped device overflow already installed");raise SystemExit(0)
assert 'profiles' not in replacement and 'ban_duration' not in replacement
with tempfile.NamedTemporaryFile(suffix=".mjs",mode="w",delete=False) as tmp:
 tmp.write(after);temp=Path(tmp.name)
try:subprocess.run(["node","--check",str(temp)],check=True)
finally:temp.unlink(missing_ok=True)
print("Validated: only StealthWriter overflow function changes")
if args.apply:
 backup=Path("/home/ubuntu/deploy/backups")/("sw-device-scope-"+str(time.time_ns())+".mjs")
 backup.parent.mkdir(parents=True,exist_ok=True);backup.write_text(before);backup.chmod(0o600)
 staged=target.with_suffix(".device-update.mjs");staged.write_text(after);os.replace(staged,target)
 print("Installed tool-scoped overflow; backup="+str(backup))
