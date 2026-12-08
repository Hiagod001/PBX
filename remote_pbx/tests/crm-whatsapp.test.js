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

test('two linked agents use separate audio and ending one preserves the other', {timeout:5000}, async t => {
  const jobs = ['865','866'].map((extension,i) => ({
    id:require('node:crypto').randomUUID(), extension, phone:'3499999000'+i
  }));
  const requests = new Set();
  const ended = new Set();
  const media = net.createServer();
  media.listen(0,'127.0.0.1');
  await once(media,'listening');
  t.after(()=>media.close());
  const gateway = {
    status:async()=>({connected:true, account:'553431950833', busy:requests.size===2}),
    settings:async()=>({url:'http://127.0.0.1'}),
    request:async(path,opts)=>{
      if (path === '/internal/calls') requests.add(opts.body.id);
      if (path.endsWith('/hangup')) ended.add(path.split('/')[3]);
      return {phase:'answered'};
    }
  };
  const legs = [];
  for (const job of jobs) {
    const callback = await prepareCallback(job,'whatsapp-553431950833',gateway,{address:'127.0.0.1',mediaPort:media.address().port});
    t.after(callback.cancel);
    const [,address,key] = callback.channel.split('/');
    const connected = once(media,'connection');
    const agent = net.connect(Number(address.split(':')[1]),'127.0.0.1');
    t.after(()=>agent.destroy());
    agent.write(identity(key));
    const [peer] = await connected;
    t.after(()=>peer.destroy());
    assert.deepEqual((await once(peer,'data'))[0],identity(job.id));
    legs.push({agent,peer});
  }
  async function audio({agent,peer},value) {
    const frame = Buffer.from([16,0,2,value,value]);
    const read = once(peer,'data');
    agent.write(frame);
    assert.deepEqual((await read)[0],frame);
  }
  await Promise.all(legs.map((leg,i)=>audio(leg,i+1)));
  const closed = once(legs[0].peer,'close');
  legs[0].agent.end();
  await closed;
  await audio(legs[1],9);
  assert.deepEqual([...ended],[jobs[0].id]);
  legs[1].agent.end();
});

for (const ending of ['gateway-ended', 'media-closed']) {
  test(`${ending} sends an explicit AudioSocket hangup to Asterisk`, {timeout:5000}, async t => {
    const job = {id:require('node:crypto').randomUUID(), extension:'866', phone:'34991708282'};
    const media = net.createServer();
    media.listen(0,'127.0.0.1'); await once(media,'listening');
    t.after(()=>media.close());
    let phase = 'answered', fail = false, polls = 0;
    const gateway = {
      status:async()=>({connected:true,account:'553431950833'}),
      settings:async()=>({url:'http://127.0.0.1'}),
      request:async(path, options)=>{
        if (!options) { polls++; if (fail) throw Error('temporarily unavailable'); }
        return {phase};
      }
    };
    const callback = await prepareCallback(job,'whatsapp-553431950833',gateway,
      {address:'127.0.0.1',mediaPort:media.address().port,statusInterval:15});
    t.after(callback.cancel);
    const [,address,key] = callback.channel.split('/');
    const connected = once(media,'connection');
    const agent = net.connect(Number(address.split(':')[1]),'127.0.0.1');
    t.after(()=>agent.destroy());
    const received = []; agent.on('data',chunk=>received.push(chunk));
    const finished = once(agent,'end');
    agent.write(identity(key));
    const [peer] = await connected; t.after(()=>peer.destroy());
    await once(peer,'data');
    phase = 'bridged'; fail = true;
    await new Promise(resolve=>setTimeout(resolve,70));
    assert(polls >= 2);
    assert.equal(agent.readableEnded,false,'status errors must not disconnect an active call');
    fail = false;
    if (ending === 'gateway-ended') phase = 'ended'; // media deliberately stays open
    else peer.end();
    await finished;
    assert.deepEqual(Buffer.concat(received).subarray(-3),Buffer.from([0,0,0]));
  });
}
