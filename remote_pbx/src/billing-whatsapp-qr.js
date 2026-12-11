'use strict';

// Never forward a browser cookie to the gateway or expose the gateway's cookie
// to the browser. A restarted gateway invalidates its own short-lived session.
function billingQrReader(readSettings, request = fetch) {
  let session = '', login;
  const url = 'http://whatsapp-cobranca:8080';
  async function auth() {
    const config = await readSettings();
    if (config.url !== url || typeof config.pairingKey !== 'string' || config.pairingKey.length < 32)
      throw Error('Configuração da vinculação incompleta.');
    const response = await request(url+'/api/login', {method:'POST', redirect:'error',
      signal:AbortSignal.timeout(3500), body:new URLSearchParams({password:config.pairingKey})});
    const match = response.headers.get('set-cookie')?.match(/^(lab_session=[A-Za-z0-9_-]+);/);
    if (!response.ok || !match) throw Error('Vinculação indisponível.');
    session = match[1];
  }
  return async () => {
    for (let i=0;i<2;i++) {
      if (!session) {
        if (!login) login = auth().finally(()=>{login=null;});
        await login;
      }
      const cookie=session;
      const r=await request(url+'/api/qr',{headers:{cookie},redirect:'error',signal:AbortSignal.timeout(3500)});
      if (r.status===401) { if(session===cookie) session=''; continue; }
      if (r.status===204) return null;
      if (!r.ok || r.headers.get('content-type')?.split(';')[0]!=='image/svg+xml') break;
      return await r.text();
    }
    throw Error('QR Code indisponível.');
  };
}
module.exports = {billingQrReader};
