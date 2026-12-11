'use strict';

function crmWhatsAppAllowed(id, billingRoute) {
  return typeof id === 'string' && /^whatsapp-55\d{10,11}$/.test(id) && id !== billingRoute;
}

function crmWhatsAppChoices(trunks, billingRoute) {
  return trunks.filter(trunk => trunk.transport === 'whatsapp' && !trunk.billing &&
    crmWhatsAppAllowed(trunk.id, billingRoute));
}

module.exports = { crmWhatsAppAllowed, crmWhatsAppChoices };
