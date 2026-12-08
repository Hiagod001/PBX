const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ownership=require('../src/live-call-ownership');
const {_test:api}=require('../server');
const B='10000000-1111-2222-3333-444444444444', C='20000000-1111-2222-3333-444444444444';
function scenario(source, destination, transport, localQueue=false) {
  const bridge=localQueue||transport==='whatsapp-manual'?C:B;
  const customer={channel:transport==='sip'?'PJSIP/trunk-1-00000001':'AudioSocket/127.0.0.1:9099-job',bridgedTo:B,extension:source,data:'PJSIP/web-'+source,linkedId:'old',state:'Up'};
  const agent={channel:`PJSIP/web-${destination}-00000002`,bridgedTo:bridge,linkedId:'old',state:'Up'};
  const locals=bridge===C?[
    {channel:`Local/${source}@${transport==='whatsapp-manual'?'crm-callback':'queue-member'}-00000001;1`,bridgedTo:B,linkedId:'old'},
    {channel:`Local/${source}@${transport==='whatsapp-manual'?'crm-callback':'queue-member'}-00000001;2`,bridgedTo:C,linkedId:'old'}
  ]:[];
  return {customer,agent,channels:[agent,...locals,customer]}; // deliberate agent-first order
}

for(const transport of ['sip','whatsapp-campaign','whatsapp-manual']) {
  test(`${transport}: transfers release any extension, including repeated and queue transfers`,()=>{
    for(const source of ['10','70','505','581','705','709','777','865','866','9999','12345678']) {
      for(const queue of [false,true]) {
        const dest=source==='777'?'709':'777';
        const before=scenario(source,source,transport,queue);
        assert.equal(ownership.transferCustomerChannel(before.channels,source),before.customer);
        assert.equal(ownership.transferCustomerChannel(before.channels,source,before.agent.channel),before.customer);
        const after=scenario(source,dest,transport,queue);
        assert.deepEqual(ownership.connectedChannels(after.channels,source),[]);
        assert.deepEqual(api.extensionStatusFromPbx({activeChannels:after.channels},source).active,[]);
        assert.equal(ownership.transferCustomerChannel(after.channels,source,before.agent.channel),null);
        assert.equal(ownership.transferCustomerChannel(after.channels,dest),after.customer);
        assert.equal(ownership.connectedChannels(after.channels,dest).length,after.channels.length);
        after.agent.channel='PJSIP/web-222-00000003';
        assert.deepEqual(ownership.connectedChannels(after.channels,dest),[]);
        assert.equal(ownership.transferCustomerChannel(after.channels,'222'),after.customer);
      }
    }
  });
  test(`${transport}: canceled or rejected transfer retains the client, separate consultation is never guessed`,()=>{
    const original=scenario('865','865',transport);
    const consult=[{channel:'PJSIP/web-865-00000009',bridgedTo:'30000000-1111-2222-3333-444444444444'},
      {channel:'PJSIP/web-777-0000000a',bridgedTo:'30000000-1111-2222-3333-444444444444'}];
    const active=[...original.channels,...consult];
    assert.equal(ownership.transferCustomerChannel(active,'865'),null);
    assert.equal(ownership.transferCustomerChannel(active,'865',original.agent.channel),original.customer);
    assert.equal(ownership.transferCustomerChannel(original.channels,'865'),original.customer);
    assert.deepEqual(ownership.connectedChannels([],'865'),[]);
  });
}

test('direct transfer API selects customer leg for SIP and WhatsApp even when the agent channel comes first',async()=>{
  const source=fs.readFileSync(require.resolve('../server'),'utf8');
  const code=source.slice(source.indexOf('app.post("/api/extensions/transfer"'),source.indexOf('app.post("/api/extensions/action"'));
  for(const transport of ['sip','whatsapp-campaign','whatsapp-manual']) {
    const call=scenario('865','865',transport);let route,command;
    const config={extensions:[{number:'865'},{number:'777'}],queues:[{id:'15',number:'15'}]};
    vm.runInNewContext(code,{
      app:{post:(_path,_auth,fn)=>{route=fn;}},requireExtensionAuth:()=>{},getConfig:async()=>config,
      readPbxStatus:async(_config,options)=>{assert.equal(options.fresh,true);return {activeChannels:call.channels};},
      ownedChannelForRequest:api.ownedChannelForRequest,require:()=>ownership,
      runAsteriskControl:async(...args)=>{command=args;return 'OK';}
    });
    const req={session:{extension:{number:'865'}},body:{target:'777',channel:call.agent.channel}};
    const res={status(n){throw Error('Unexpected HTTP '+n);},json(body){assert.equal(body.ok,true);}};
    await route(req,res);
    assert.equal(command[0],'redirect');assert.equal(command[2].channel,call.customer.channel);
    req.body.target='15';await route(req,res);assert.equal(command[2].target,'15');
  }
});
