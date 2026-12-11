const test = require('node:test');
const assert = require('node:assert/strict');
const { crmWhatsAppAllowed, crmWhatsAppChoices } = require('../src/crm-whatsapp-routes');
const { whatsappTrunk, matchesWhatsAppTrunk } = require('../src/whatsapp-trunk');
const billing = { connected: true, account: '553431950780' };
const primary = { connected: true, account: '553431950833' };
const reserved = whatsappTrunk(billing).id;

test('PBX campaigns can use the connected billing account without a linked Uai Campanhas mailing', () => {
  assert.equal(matchesWhatsAppTrunk({ trunkIds: [reserved] }, billing), true);
  assert.equal(matchesWhatsAppTrunk({ trunkIds: [reserved] }, primary), false);
});
test('the CRM list omits the reserved account even when connected; the campaign list is unchanged', () => {
  const list = [{ id: 'trunk-2', transport: 'sip' }, whatsappTrunk(primary), whatsappTrunk(billing)];
  assert.deepEqual(crmWhatsAppChoices(list, reserved).map(t => t.id), [whatsappTrunk(primary).id]);
  assert.equal(list.length, 3);
  assert.deepEqual(crmWhatsAppChoices([{ ...whatsappTrunk(billing), billing: true }], ''), []);
});
test('manual WhatsApp settings and queued requests cannot use the reserved ID', () => {
  assert.equal(crmWhatsAppAllowed(reserved, reserved), false);
  assert.equal(crmWhatsAppAllowed(whatsappTrunk(primary).id, reserved), true);
  for (const invalid of [null, undefined, '', 'whatsapp', [reserved], {}]) {
    assert.equal(crmWhatsAppAllowed(invalid, reserved), false);
  }
});
