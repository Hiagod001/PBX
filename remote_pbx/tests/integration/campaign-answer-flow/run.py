import os,sys,wave,struct,math,subprocess as sp,time,pathlib,re
import tempfile
image=os.environ.get('PBX_ASTERISK_TEST_IMAGE')
if not image:sys.exit('Set PBX_ASTERISK_TEST_IMAGE to a locally installed Asterisk 20 test image.')
temp=tempfile.TemporaryDirectory()
root=pathlib.Path(temp.name)
sp.run(['node',str(pathlib.Path(__file__).with_name('fixture.cjs')),str(root/'lab.conf')],check=True)
name='pbx-flow-offline-'+str(os.getpid())
def run(*argv):return sp.check_output(argv,text=True,stderr=sp.STDOUT)
f=root/'tone.wav'
with wave.open(str(f),'wb') as w:
 w.setparams((1,2,8000,0,'NONE',''));w.writeframes(b''.join(struct.pack('<h',int(8000*math.sin(i*2*math.pi*440/8000))) for i in range(12000)))
f.chmod(0o644)
cases=[]
try:
 run('docker','run','--pull','never','-d','--name',name,'--network','none','--cpus','1','--memory','480m','-v',str(root/'lab.conf')+':/etc/asterisk/extensions.conf:ro','-v',str(f)+':/tmp/uai-tone.wav:ro','--entrypoint','/usr/sbin/asterisk',image,'-f','-vvvvv')
 for i in range(30):
  try:
   ready=run('docker','exec',name,'asterisk','-rx','dialplan show s@dialer-campaign-message')
   if 'Playback' in ready:break
  except sp.CalledProcessError:pass
  time.sleep(.4)
 else:raise RuntimeError('dialplan de laboratÃ³rio nÃ£o carregou')
 run('docker','exec',name,'mkdir','-p','/var/spool/asterisk/outgoing')
 for idx,t in enumerate(['sip','whatsapp']):
  for j,(mode,kind,early,bad) in enumerate([('audio_end','queue',False,False),('audio_transfer','queue',False,False),('audio_transfer','extension',False,False),('direct','extension',False,False),('audio_transfer','extension',True,False),('audio_transfer','extension',False,True),('audio_end','queue',True,False),('audio_end','queue',False,False)]):
   key='t'+str(idx)+str(j)+('r' if j==7 else 'x' if early else 'z');cases.append((key,mode,kind,early,bad))
   prefix='WA_' if idx else 'DIALER_'
   fields={'UAI_ANSWER_MODE':mode,'UAI_PROMPT':'/tmp/absent-uai' if bad else '/tmp/uai-tone',prefix+'TARGET':'0000000',prefix+'ATTEMPT_ID':key,prefix+'DEST_TYPE':kind,prefix+'DESTINATION':'999' if kind=='extension' else 'support'}
   call='Channel: Local/'+key+'@lab-callee/n\nContext: dialer-'+('whatsapp' if idx else 'interactive')+'\nExtension: s\nPriority: 1\nMaxRetries: 0\n' + ''.join('Setvar: '+k+'='+str(v)+'\n' for k,v in fields.items())
   sp.run(['docker','exec','-i',name,'sh','-c','cat >/tmp/'+key+'.call && mv /tmp/'+key+'.call /var/spool/asterisk/outgoing/'],input=call,text=True,check=True)
 time.sleep(7)
 logs=re.sub(r'\x1b\[[0-9;]*[a-zA-Z]', '',run('docker','logs',name))
 for key,mode,kind,early,bad in cases:
  lines='\n'.join(l for l in logs.splitlines() if 'Local/'+key+'@lab-callee-' in l and 'Executing [' in l and ';1"' in l)
  allrows=[l for l in logs.splitlines() if 'Local/'+key+'@lab-callee-' in l and 'Executing [' in l]
  if key.endswith('r'):
   assert any(' Ringing(' in l for l in allrows) and not any(' Playback(' in l or '@dialer-' in l for l in allrows);print('PASS',key,'no answer: no playback or transfer');continue
  if mode=='audio_end' and not early:
   answered=next(i for i,l in enumerate(allrows) if '@lab-callee:' in l and ' Answer(' in l)
   audio=next(i for i,l in enumerate(allrows) if ' Playback(' in l)
   ended=next(i for i,l in enumerate(allrows) if ':announcement_done:' in l)
   hung=next(i for i,l in enumerate(allrows) if '@dialer-campaign-message:' in l and ' Hangup(' in l)
   assert answered<audio<ended<hung
  play=' Playback(' in lines; complete=':announcement_done:' in lines; fail=':audio_failed:' in lines
  queue= ('queue-support,s,1' in lines or 'CDR(queue)=support' in lines)
  ext=' Dial(' in lines; expected=mode!='audio_end' and not early and not bad
  if not lines or play!=(mode!='direct') or complete!=(play and not early and not bad) or fail!=bad or (queue or ext)!=expected or (expected and ((kind=='queue')!=queue)):
   print('FAIL',key,play,complete,fail,queue,ext);print(lines[-4400:]);raise SystemExit(1)
  if expected and mode=='audio_transfer':
   assert lines.index(':announcement_done:') < (lines.index(' Dial(') if ext else lines.index('queue-support,s,1') if 'queue-support,s,1' in lines else lines.index('CDR(queue)=support'))
  print('PASS',key,mode,kind,'early',early,'missing',bad)
finally:
 sp.run(['docker','rm','-fv',name],stdout=sp.DEVNULL)
 temp.cleanup()
