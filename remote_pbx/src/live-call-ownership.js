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

function connectedChannels(channels = [], extension) {
  const number = String(extension || '');
  if (!/^\d{2,8}$/.test(number)) return [];
  const owned = new Set(channels.filter(c => endpointNumber(c.channel) === number));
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

module.exports = {extensionCandidates, connectedChannels};
