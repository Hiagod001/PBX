// Dial() data, caller IDs and linked IDs retain the original destination after
// an attended transfer. Only live endpoint channels and bridges imply ownership.
function endpointNumber(name) {
  return String(name || '').match(/^(?:PJSIP|SIP)\/(?:web-)?(\d{2,8})(?:[-/@]|$)/i)?.[1] || '';
}

function extensionCandidates(channel, configured = new Set()) {
  return [...new Set([endpointNumber(channel?.channel), endpointNumber(channel?.bridgedTo)])]
    .filter(number => number && configured.has(number));
}

function bridgeId(channel) {
  const value = channel.bridgeId || channel.bridgedTo || '';
  return /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value) ? value : '';
}

function localPair(name) {
  const match = String(name || '').match(/^(Local\/[^\s]+);[12]$/);
  return match?.[1] || '';
}

function connectedFrom(channels, seeds) {
  const owned = new Set(seeds);
  const pending = [...owned];
  for (const current of pending) {
    const bridge = bridgeId(current), pair = localPair(current.channel);
    for (const other of channels) {
      if (owned.has(other)) continue;
      if ((bridge && bridge === bridgeId(other)) || (pair && pair === localPair(other.channel)) ||
          (current.bridgedTo && current.bridgedTo === other.channel) ||
          (other.bridgedTo && other.bridgedTo === current.channel)) {
        owned.add(other); pending.push(other);
      }
    }
  }
  return channels.filter(c => owned.has(c));
}

function connectedChannels(channels = [], extension) {
  const number = String(extension || '');
  if (!/^\d{2,8}$/.test(number)) return [];
  return connectedFrom(channels, channels.filter(c => endpointNumber(c.channel) === number));
}

function transferCustomerChannel(channels = [], extension, requested = '') {
  const owned = connectedChannels(channels, extension);
  const origins = owned.filter(c => endpointNumber(c.channel) === String(extension));
  const seed = requested ? owned.find(c => c.channel === requested) : origins.length === 1 ? origins[0] : null;
  if (!seed) return null;
  const group = connectedFrom(owned, [seed]);
  const peers = group.filter(c => /^(?:PJSIP|SIP|AudioSocket)\//.test(c.channel) && endpointNumber(c.channel) !== String(extension));
  // Redirect the customer's real channel, not the phone or a Local intermediary.
  // Multiple consultations or conferences require an explicit, unambiguous call.
  return peers.length === 1 ? peers[0] : null;
}

module.exports = {extensionCandidates, connectedChannels, transferCustomerChannel};

// Used by the privileged Asterisk helper as well as the HTTP server. Keep the
// decision identical even when a transfer leaves Local channels behind.
if (require.main === module) {
  const extension = process.argv[2];
  if (!/^\d{2,8}$/.test(extension || '')) process.exit(2);
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; if (input.length > 2 ** 20) process.exit(2); });
  process.stdin.on('end', () => {
    const rows = input.trim() ? input.trim().split(/\r?\n/).map(line => line.split('!')) : [];
    if (rows.some(row => row.length !== 14)) process.exit(2);
    const channels = rows.map(row => ({channel:row[0], bridgedTo:row[12]}));
    for (const call of connectedChannels(channels, extension)) process.stdout.write(call.channel + '\n');
  });
}
