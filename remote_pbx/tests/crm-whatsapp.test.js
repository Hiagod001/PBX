const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const {once} = require('node:events');
const {prepareCallback, identity} = require('../src/crm-whatsapp');
const {callFile} = require('../src/crm-manual');

test('linked agent answers before WhatsApp dispatch, audio travels both ways and hangup closes the same job', {timeout:5000}, async t => {
  const job = {id:'12345678-1234-1234-1234-123456789abc', extension:'777', phone:'34991708282'};
  const outgoing = [];
  const media = net.createServer();
  media.listen(0, '127.0.0.1');
  await once(media,'listening');
  t.after(()=>media.close());
  let ended;
  const hangup = new Promise(resolve => { ended = resolve; });
  const gateway = {
    status:async()=>({connected:true,account:'553431950833'}),
    settings:async()=>({url:'http://127.0.0.1'}),
    request:async(path, options)=>{
      if (path === '/internal/calls') outgoing.push(options.body);
      if (path.endsWith('/hangup')) ended(path);
      return {phase:'answered'};
    }
  };
  const callback = await prepareCallback(job, 'whatsapp-553431950833', gateway, {address:'127.0.0.1', mediaPort:media.address().port});
  t.after(callback.cancel);
  assert.match(callFile(job, callback.channel), /Local\/777@crm-callback\/n/);
  const [,address,key] = callback.channel.split('/');
  const agent = net.connect(Number(address.split(':')[1]), '127.0.0.1');
  t.after(()=>agent.destroy());
  await once(agent, 'connect');
  assert.equal(outgoing.length, 0);
  const connected = once(media, 'connection');
  agent.write(identity(key));
  const [peer] = await connected;
  t.after(()=>peer.destroy());
  const [hello] = await once(peer, 'data');
  assert.deepEqual(hello, identity(job.id));
  assert.deepEqual(outgoing, [{id:job.id,number:'5534991708282'}]);
  const frame = Buffer.from([16,0,2,1,2]);
  const toPeer = once(peer, 'data');
  agent.write(frame);
  assert.deepEqual((await toPeer)[0], frame);
  const toAgent = once(agent, 'data');
  peer.write(frame);
  assert.deepEqual((await toAgent)[0], frame);
  agent.end();
  assert.equal(await hangup, '/internal/calls/'+job.id+'/hangup');
});
