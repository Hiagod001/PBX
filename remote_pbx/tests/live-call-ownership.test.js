const test = require('node:test');
const assert = require('node:assert/strict');
const {_test:api} = require('../server');
const {connectedChannels,extensionCandidates} = require('../src/live-call-ownership');
const bridge = '84f5f43b-60b4-4354-947d-77bd7cdf89a3';
const otherBridge = '85620741-f57e-4a0c-96d1-1e656159fa86';
const config = {extensions:[{number:'865'},{number:'709'},{number:'866'}]};
const raw = `PJSIP/trunk-ponte-algar-00001565!pbx-capture-target!865!12!Up!Dial!PJSIP/web-865/sip:old@host,20,tT!34999990000!!!3!711!${bridge}!1796761144.16413
PJSIP/web-709-0000156a!from-709!!1!Up!AppDial!(Outgoing Line)!709!!!3!369!${bridge}!1796761486.16432`;

test('completed transfer frees the former agent while preserving customer and current agent',()=>{
  const channels = api.parseChannelOutput(raw), status = {activeChannels:channels};
  assert.deepEqual(api.activeChannelExtensionCandidates(channels[0],new Set(['865','709'])),[]);
  assert.deepEqual(api.activeChannelExtensionCandidates(channels[1],new Set(['865','709'])),['709']);
  assert.deepEqual(api.channelsOwnedByExtension(status,config,'865'),[]);
  assert.deepEqual(api.extensionStatusFromPbx(status,'865').active,[]);
  assert.deepEqual(api.extensionStatusFromPbx(status,'709').active,channels);
  assert.equal(api.ownedChannelForRequest(status,config,'865',channels[0].channel),null);
  assert.equal(api.activeChannelForMonitor(status,'865',channels[0].channel),null);
  assert.deepEqual(api.activeChannelsForMonitor(status,'865'),[]);
  assert.deepEqual(api.channelsOwnedByExtension(status,config,'709'),channels);
});

test('new call by former agent never inherits the transferred call from its old Dial target or linked ID',()=>{
  const channels = api.parseChannelOutput(raw);
  channels.forEach(c=>c.linkedId='same-historical-id');
  const current = {channel:'PJSIP/web-865-00001600',bridgedTo:otherBridge,linkedId:'same-historical-id',state:'Ringing'};
  channels.push(current);
  assert.deepEqual(connectedChannels(channels,'865'),[current]);
  assert.deepEqual(connectedChannels(channels,'709'),channels.slice(0,2));
});

test('native and browser endpoints are recognized without guessing from numbers in UUIDs or caller ID',()=>{
  for (const name of ['PJSIP/865-00000001','PJSIP/web-865-00000002','SIP/865-00000003']) {
    assert.deepEqual(extensionCandidates({channel:name},new Set(['865'])),['865']);
  }
  for (const name of ['AudioSocket/172.22.0.4:865-uuid','PJSIP/trunk-865-00000001','Local/865@queue-member-00000001;2']) {
    assert.deepEqual(extensionCandidates({channel:name,callerId:'865',data:'PJSIP/web-865/sip:old'},new Set(['865'])),[]);
  }
});

test('Local channel pairs join live bridges without assigning their historic extension to an agent',()=>{
  const channels = [
    {channel:'PJSIP/web-709-00000001',bridgedTo:bridge},
    {channel:'Local/865@queue-member-00000001;2',bridgedTo:bridge},
    {channel:'Local/865@queue-member-00000001;1',bridgedTo:otherBridge},
    {channel:'PJSIP/trunk-1-00000002',bridgedTo:otherBridge},
    {channel:'PJSIP/web-866-00000003',bridgedTo:'',linkedId:'same'}
  ];
  assert.deepEqual(connectedChannels(channels,'709'),channels.slice(0,4));
  assert.deepEqual(connectedChannels(channels,'865'),[]);
});

test('explicit live peer names remain supported and stale channel requests are refused',()=>{
  const channels = [{channel:'PJSIP/865-00000001',bridgedTo:'PJSIP/trunk-1-00000002'},
    {channel:'PJSIP/trunk-1-00000002',bridgedTo:'PJSIP/865-00000001'}];
  assert.deepEqual(connectedChannels(channels,'865'),channels);
  assert.deepEqual(api.activeChannelsForMonitor({activeChannels:channels},'865','PJSIP/old'),[]);
  assert.deepEqual(connectedChannels(channels,'865;Hangup'),[]);
});
