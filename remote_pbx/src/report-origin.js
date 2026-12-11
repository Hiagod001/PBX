'use strict';

// Only explicit call records identify a SIM gateway. The fallback SIP trunk in
// inferTrunk() is useful for display, but is never evidence of a physical SIM.
const labels = {
  __sim__: 'Chipeira (tronco de chips)',
  __chipcampaign__: 'Campanha da Chipeira',
  __whatsapp__: 'WhatsApp',
  __dialer__: 'Discador automático',
  __crm__: 'Botão Discar do Campanhas',
  __internal__: 'Entre ramais',
  __unknown__: 'Origem não identificada'
};
function attempt(leg) {
  return [leg.accountCode, leg.userField?.split(':')[0] === 'dialer' && leg.userField.split(':')[1]]
    .find(value => /^(?:dlr-[a-f0-9]{24}|wa-[a-f0-9-]{36})$/i.test(value || '')) || '';
}
function identify(group, config) {
  const attemptId = group.map(attempt).find(Boolean);
  const wa = group.some(l => /^dialer-whatsapp$/i.test(l.context) || /^wa-/i.test(attempt(l)) || /^whatsapp$/i.test(l.observedTrunk));
  const crm = group.some(l => /^crm-[a-f0-9-]{36}$/i.test(l.accountCode) || l.context === 'crm-callback');
  const dialer = group.some(l => !!attempt(l) || l.context === 'dialer-interactive');
  const chip = group.some(l => l.observedTrunk && (config.trunks || []).some(t =>
    t.id === l.observedTrunk && /chipeira|\bgsm\b/i.test(t.name || '')));
  const internal = group.some(l => l.type === 'internal') && group.every(l => !l.observedTrunk && !l.trunk);
  return { bucket: wa ? '__whatsapp__' : chip ? '__sim__' : dialer ? '__dialer__' : crm ? '__crm__' : internal ? '__internal__' : '__unknown__',
    initiated: dialer || crm, attemptId };
}
function tag(call, evidence, campaign) {
  if (call.queue || call.queueHistory?.length) return;
  const key = evidence.bucket === '__dialer__' && campaign?.chip ? '__chipcampaign__' : evidence.bucket;
  call.noQueueKey = key;
  call.noQueueLabel = labels[key];
  if (campaign) call.campaignName = campaign.name;
}
function campaignIndex(rows, config) {
  const result = new Map();
  const chipQueues = new Set((config.queues || []).filter(q => /chipeira/i.test(q.name)).map(q => String(q.id)));
  for (const row of rows) {
    if (!row.attempt) continue;
    // A saved dispatch destination is evidence of the intended team only.
    // It cannot establish queue entry or the hardware used for the call.
    const team = row.kind !== 'extension' && chipQueues.has(String(row.destination)) &&
      (row.kind === 'queue' || !(config.extensions || []).some(e => String(e.number) === String(row.destination)));
    result.set(row.attempt, {name: row.name, chip: team || /chipeira/i.test(row.name || '')});
  }
  return result;
}
module.exports = { labels, attempt, identify, tag, campaignIndex };
