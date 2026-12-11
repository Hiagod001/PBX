const test=require('node:test'), assert=require('node:assert/strict');
const origin=require('../src/report-origin'), outcomes=require('../src/call-outcomes');
const { _test: report }=require('../server');
const {billingQrReader}=require('../src/billing-whatsapp-qr');
const {WhatsAppDialer}=require('../src/whatsapp-dialer');
const id='dlr-'+'1'.repeat(24), config={trunks:[{id:'trunk-2',name:'Chipeira GSM'}, {id:'sip',name:'Linha principal'}],queues:[{id:'V',name:'Chipeira Vendas'},{id:'85',name:'Cobrança'}],extensions:[]};
const fixture={id:'c',linkedId:'c',uniqueId:'c',type:'inbound',status:'failed',duration:5};
function classify(patch={},extra=[],events=[],campaigns=[]) {
  const c={...fixture,...patch}, legs=[c,...extra.map(l=>({...fixture,...l}))];
  return outcomes.reconcile([c],legs,new Map([['c',events]]),config, origin.campaignIndex(campaigns,config))[0];
}
test('an automatic outbound attempt on a trunk is not an inbound missed call',()=>{
  const c=classify({channel:'PJSIP/trunk-2-00123456', observedTrunk:'trunk-2',accountCode:id});
  assert.equal(c.type,'outbound');assert.equal(c.noQueueLabel,'Chipeira (tronco de chips)');assert.equal(outcomes.isMissed(c),false);
});
test('a default or unnamed SIP trunk cannot prove that hardware was a chipeira',()=>{
  assert.equal(classify({trunk:'trunk-2'}).noQueueKey,'__unknown__');
  assert.equal(classify({observedTrunk:'sip',accountCode:id}).noQueueKey,'__dialer__');
});
test('campaign association requires the exact attempt, never a shared phone number or a guessed queue',()=>{
  const rows=[{attempt:id,name:'Recuperação',kind:'queue',destination:'V'}];
  const c=classify({},[{accountCode:id}],[],rows);
  assert.equal(c.noQueueLabel,'Campanha da Chipeira');assert.equal(c.campaignName,'Recuperação');assert.ok(!c.queue);
  assert.equal(classify({accountCode:id},[],[],[{...rows[0],attempt:id+'2'}]).noQueueKey,'__dialer__');
  assert.equal(classify({accountCode:id},[],[],[{...rows[0],kind:'extension'}]).noQueueKey,'__dialer__');
});
test('recorded queue wins over campaign destination, other origins are independent',()=>{
  assert.deepEqual(classify({accountCode:id},[],[{event:'ENTERQUEUE',queue:'85',time:1}]).queueHistory,['85']);
  assert.equal(classify({queue:'85',accountCode:id}).noQueueLabel,undefined);
  assert.equal(classify({observedTrunk:'WhatsApp'}).noQueueKey,'__whatsapp__');
  assert.equal(classify({context:'crm-callback'}).noQueueKey,'__crm__');
  assert.equal(classify({type:'internal'}).noQueueKey,'__internal__');
});
test('2,000 simulated queue-less calls reconcile between detail filters and summary, independently of calls that reached a queue',()=>{
  const calls=Array.from({length:2000},(_,i)=>classify([{observedTrunk:'trunk-2'}, {accountCode:id}, {}, {observedTrunk:'WhatsApp'}][i%4]));
  calls.push(classify({queue:'85'}));
  const select=queue=>report.applyReportFilters(calls,report.parseReportFilters({queue}));
  assert.equal(select('__none__').length,2000);assert.equal(select('__any__').length,1);
  for(const entry of report.reportQueueSummary(calls)) assert.equal(select(entry.key).length,entry.total);
});
test('QR only uses the billing host and reauthenticates after a gateway restart',async()=>{
  let logins=0, reads=0;
  const reader=billingQrReader(async()=>({url:'http://whatsapp-cobranca:8080',pairingKey:'X'.repeat(32)}),async(url,opts)=>{
    assert.equal(new URL(url).hostname,'whatsapp-cobranca');
    if(url.endsWith('/api/login')){logins++;return new Response(null,{status:204,headers:{'set-cookie':'lab_session=abc; HttpOnly'}});}
    assert.equal(opts.headers.cookie,'lab_session=abc'); reads++;
    return reads===1?new Response(null,{status:401}):reads===2?new Response('<svg/>',{headers:{'content-type':'image/svg+xml'}}):new Response(null,{status:204});
  });
  assert.equal(await reader(),'<svg/>');assert.equal(await reader(),null);assert.equal(logins,2);
  await assert.rejects(billingQrReader(async()=>({url:'http://whatsapp-gateway:8080'}),()=>assert.fail())());
});
test('a delegated Trunks user cannot obtain an account QR',()=>{
  let status=0;report.requireAdmin({session:{user:{role:'supervisor',permissions:{menus:{trunk:true}}}},path:'/api/trunks/whatsapp-cobranca/qr'},
    {status(code){status=code;return this;},json(){}},()=>assert.fail());assert.equal(status,403);
});
test('independent workers never reconcile another gateway call or borrow its account',async()=>{
  const uuid='d6cf5f8e-03ac-44b3-91ae-39f34e7b206c'; let sends=0, writes=0;
  const d=new WhatsAppDialer({expectedAccount:'553400000001',ownsCampaign:c=>c.id==='billing',
    readCampaigns:async()=>[{id:'other',transport:'whatsapp',numbers:[{status:'queued',waCallId:uuid}]}],
    updateCampaigns:async()=>{writes++;},enqueue:async()=>{sends++;}});
  d.request=async()=>({connected:true,account:'553400000002'});
  assert.equal((await d.status(true)).connected,false);
  await d.event({id:uuid,phase:'answered'},{});await d.tick({});
  assert.equal(sends+writes,0);
});

test('archived retries recover the campaign, without copying customer numbers or inferring queue entry',()=>{
  const {parseArchive}=require('../src/report-dialer-archive');
  const text=['Account: '+id,'Setvar: DIALER_CAMPAIGN_ID=camp-billing','Setvar: DIALER_DEST_TYPE=queue','Setvar: DIALER_DESTINATION=85','Setvar: DIALER_TARGET=55555555'].join('\n');
  assert.deepEqual(parseArchive(id,text),[id,'camp-billing','queue','85']);
  assert.equal(parseArchive('dlr-'+'2'.repeat(24),text),null);
});
