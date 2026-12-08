const net = require('node:net');
const os = require('node:os');
const crypto = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { whatsappNumber } = require('./whatsapp-dialer');
const { matchesWhatsAppTrunk } = require('./whatsapp-trunk');

function identity(id) {
  return Buffer.concat([Buffer.from([1, 0, 16]), Buffer.from(id.replace(/-/g, ''), 'hex')]);
}

function endAgent(agent) {
  if (agent.destroyed || agent.writableEnded) return;
  // AudioSocket needs its explicit termination frame, not just a TCP EOF.
  agent.end(Buffer.from([0, 0, 0]));
  const deadline = setTimeout(() => agent.destroy(), 1000);
  deadline.unref();
  agent.once('close', () => clearTimeout(deadline));
}

async function watchCall(peer, gateway, uri, interval) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  peer.once('close', stop);
  try {
    while (!peer.destroyed) {
      await delay(interval, undefined, {signal:controller.signal});
      // An unavailable status service is not proof that the caller hung up.
      const record = await gateway.request(uri).catch(() => null);
      if (record?.phase === 'ended') return;
    }
  } catch (error) {
    if (error.name !== 'AbortError') throw error;
  } finally { peer.off('close', stop); }
}

// Asterisk opens this socket only after the linked agent answers.
async function prepareCallback(job, route, gateway, options = {}) {
  const address = options.address || Object.values(os.networkInterfaces()).flat()
    .find(entry => entry?.family === 'IPv4' && !entry.internal)?.address;
  if (!address) throw new Error('Interface do PBX indisponível.');
  const key = crypto.randomUUID();
  const hello = identity(key);
  let claimed = false;
  const server = net.createServer(socket => {
    socket.on('error', () => socket.destroy());
    socket.setTimeout(3000, () => socket.destroy());
    let buffer = Buffer.alloc(0);
    function handshake(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < hello.length) return;
      if (claimed || !hello.equals(buffer.subarray(0, hello.length))) return socket.destroy();
      claimed = true;
      clearTimeout(expiry);
      server.close();
      socket.setTimeout(0);
      socket.off('data', handshake);
      bridge(socket, buffer.subarray(hello.length), job, route, gateway, options).catch(error => {
        console.error('[crm-whatsapp]', job.id, error.message);
      }).finally(() => endAgent(socket));
    }
    socket.on('data', handshake);
  });
  server.listen(0, address);
  await once(server, 'listening');
  const cancel = () => { if (server.listening) server.close(); };
  const expiry = setTimeout(cancel, 35000);
  expiry.unref();
  return { channel: 'AudioSocket/' + address + ':' + server.address().port + '/' + key + '/c(slin)', cancel };
}

async function bridge(agent, initial, job, route, gateway, options) {
  let peer;
  let mediaReady = false;
  let pending = initial;
  function receive(chunk) {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 3) {
      const length = 3 + pending.readUInt16BE(1);
      if (pending.length < length) break;
      if (pending[0] === 0) return agent.destroy();
      if (mediaReady && !peer.destroyed && pending[0] === 0x10) {
        if (!peer.write(pending.subarray(0, length))) {
          agent.pause();
          peer.once('drain', () => agent.resume());
        }
      }
      pending = pending.subarray(length);
    }
  }
  agent.on('data', receive);
  receive(Buffer.alloc(0));
  const status = await gateway.status(true);
  if (agent.destroyed || status.busy || !matchesWhatsAppTrunk({trunkIds:[route]}, status)) return;
  const uri = '/internal/calls/' + job.id;
  const host = new URL((await gateway.settings()).url).hostname;
  if (agent.destroyed) return;
  const tone = Buffer.alloc(323);
  tone[0] = 0x10;
  tone.writeUInt16BE(320, 1);
  for (let i = 0; i < 160; i++) tone.writeInt16LE(Math.round(3000 * Math.sin(2*Math.PI*450*i/8000)), 3+i*2);
  const silence = Buffer.from(tone);
  silence.fill(0, 3);
  let ticks = 0;
  const ring = setInterval(() => {
    if (!agent.destroyed && agent.writableLength < 8192) agent.write(ticks++ % 250 < 50 ? tone : silence);
  }, 20);
  try {
    await gateway.request('/internal/calls', {method:'POST', body:{id:job.id, number:whatsappNumber(job.phone)}});
    const deadline = Date.now() + 95000;
    while (!agent.destroyed && Date.now() < deadline) {
      const record = await gateway.request(uri);
      if (agent.destroyed || record.phase === 'ended') break;
      if (record.phase === 'answered') {
        clearInterval(ring);
        peer = net.createConnection(options.mediaPort || 9099, host);
        agent.once('close', () => peer.destroy());
        const closed = new Promise(resolve => peer.once('close', resolve));
        peer.on('error', () => peer.destroy());
        await Promise.race([once(peer, 'connect'), closed]);
        if (peer.destroyed || agent.destroyed) break;
        peer.write(identity(job.id));
        mediaReady = true;
        peer.pipe(agent, {end:false});
        await watchCall(peer, gateway, uri, options.statusInterval || 2000);
        break;
      }
      await delay(300);
    }
  } finally {
    clearInterval(ring);
    endAgent(agent);
    peer?.destroy();
    await gateway.request(uri + '/hangup', {method:'POST'}).catch(() => {});
  }
}
module.exports = { prepareCallback, identity };
