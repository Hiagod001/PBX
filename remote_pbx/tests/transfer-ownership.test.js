const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const cli = path.join(__dirname,'../src/live-call-ownership.js');
const bridge = '84f5f43b-60b4-4354-947d-77bd7cdf89a3';
const row = (name,bridgeId='',data='') => [name,'internal','705',1,'Up','Dial',data,'705','','',3,20,bridgeId,'100.1'].join('!');
const fixture = [row('PJSIP/web-709-00000001',bridge),
  row('Local/705@queue-member-00000001;2',bridge,'PJSIP/web-705'),
  row('Local/705@queue-member-00000001;1',bridge),
  row('AudioSocket/127.0.0.1:9099-job',bridge),row('PJSIP/web-705-00000002')].join('\n');

test('privileged ownership CLI ignores old Local names and rejects malformed snapshots',()=>{
  const run=(extension,input)=>spawnSync(process.execPath,[cli,extension],{input,encoding:'utf8'});
  assert.equal(run('705',fixture).stdout.trim(),'PJSIP/web-705-00000002');
  assert.equal(run('709',fixture).stdout.trim().split('\n').length,4);
  assert.equal(run('70',fixture).stdout.trim(),'');
  assert.equal(run('709','broken').status,2);
  assert.equal(run('709;Hangup',fixture).status,2);
});

test('root helper uses live bridges for WhatsApp and refuses a former owner', {skip:process.platform==='win32'},()=>{
  const source=fs.readFileSync(path.join(__dirname,'../scripts/asterisk-control-root.sh'),'utf8');
  const functions=source.slice(source.indexOf('channels_owned_by_extension()'),source.indexOf('\ncase "$ACTION"'));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pbx-transfer-'));
  try {
    fs.mkdirSync(path.join(dir,'scripts'));fs.mkdirSync(path.join(dir,'src'));
    fs.copyFileSync(cli,path.join(dir,'src/live-call-ownership.js'));
    fs.writeFileSync(path.join(dir,'calls'),fixture);
    const script=path.join(dir,'scripts/check.sh');
    fs.writeFileSync(script,`set -euo pipefail
mock_asterisk() { cat "$FIXTURE"; }
${functions.replaceAll('/usr/sbin/asterisk','mock_asterisk')}
EXTENSION=709
channel_belongs_to_extension AudioSocket/127.0.0.1:9099-job
EXTENSION=705
channel_belongs_to_extension PJSIP/web-705-00000002
if channel_belongs_to_extension AudioSocket/127.0.0.1:9099-job; then exit 10; fi
if channel_belongs_to_extension 'Local/705@queue-member-00000001;1'; then exit 11; fi
if channel_belongs_to_extension PJSIP/missing-000000ff; then exit 12; fi
EXTENSION=70
test -z "$(channels_owned_by_extension)"
`);
    const result=spawnSync('bash',[script],{encoding:'utf8',env:{...process.env,FIXTURE:path.join(dir,'calls')}});
    assert.equal(result.status,0,result.stderr||result.error?.message);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
