#!/usr/bin/env python3
import os,pathlib,tempfile,shutil,subprocess
root=pathlib.Path('/etc/dokploy/pbx-validation/data/asterisk-config')
backup=pathlib.Path(tempfile.mkdtemp(prefix='sip-logs-',dir='/home/dokploy/pbx-validation/data/backups'))
for name in ['modules.conf','logger.conf']:
 p=root/name
 original=p.read_text();updated=original
 if name=='modules.conf':
  for module in ['func_logic.so','res_security_log.so']:
   import re
   if not re.search(r'^\s*load\s*=\s*'+re.escape(module)+r'\s*$',updated,re.M):updated+='\nload = '+module+'\n'
 else:
  import re
  if not re.search(r'^\s*security\.log\s*=>',updated,re.M):updated+='\nsecurity.log => security\n'
 if updated==original:continue
 shutil.copy2(p,backup/name)
 assert p.read_text()==original
 st=p.stat();tmp=p.with_name(p.name+'.sip-fix.tmp');tmp.write_text(updated);os.chmod(tmp,st.st_mode);os.chown(tmp,st.st_uid,st.st_gid);os.replace(tmp,p)
for command in ['module load func_logic.so','module load res_security_log.so','logger reload','core show function IF','logger show channels']:
 r=subprocess.run(['docker','exec','pbx-validation-jlmjrm-asterisk-1','asterisk','-rx',command],capture_output=True,text=True)
 print(r.stdout.strip());print(r.stderr.strip()) if r.stderr else None
 if r.returncode:raise SystemExit(r.returncode)
print('Backup:',backup)
