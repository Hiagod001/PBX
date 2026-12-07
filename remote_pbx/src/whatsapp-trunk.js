function whatsappTrunk(status = {}) {
  if (!/^55\d{10,11}$/.test(status.account || '')) return null;
  return { id: `whatsapp-${status.account}`, name: `WhatsApp — +${status.account}`, mainNumber: status.account,
    maxConcurrent: Number(status.maxConcurrent) || 1, transport: 'whatsapp', usage: 'outbound', active: Boolean(status.connected), connected: Boolean(status.connected) };
}
function matchesWhatsAppTrunk(campaign, status) {
  const trunk = whatsappTrunk(status);
  return Boolean(trunk?.active && campaign.trunkIds?.length === 1 && campaign.trunkIds[0] === trunk.id);
}
module.exports = { whatsappTrunk, matchesWhatsAppTrunk };
