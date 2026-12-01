const test=require('node:test'),assert=require('node:assert/strict');
const {queueEvents,reconcile,isMissed}=require('../src/call-outcomes');
const base={uniqueId:'100.1',linkedId:'100.1',type:'inbound',status:'answered',startedAt:new Date(100000).toISOString(),billsec:30,duration:30,channel:'PJSIP/trunk-a-00000001',lastApp:'Queue',queue:'15'};
const config={extensions:[{number:'777',name:'Agent'}]};
test('URA answered plus ABANDON is a single missed incoming call',()=>{
 const log=queueEvents('100|100.1|15|NONE|ENTERQUEUE||34999999999\n130|100.1|15|NONE|ABANDON|1|1|30');
 const [c]=reconcile([base],[base],log,config);
 assert.equal(c.status,'no_answer');assert.equal(c.disposition,'NO ANSWER');assert.equal(c.billsec,0);assert(isMissed(c));assert.match(c.outcomeReason,/desligou/);
});
test('overflow answered by another queue is not a lost or rejected call',()=>{
 const log=queueEvents('100|100.1|15|NONE|ENTERQUEUE||34999999999\n110|100.1|15|NONE|EXITWITHTIMEOUT|1|1|10\n110|100.1|12|NONE|ENTERQUEUE||34999999999\n115|100.1|12|777|CONNECT|5|101.2|3\n130|100.1|12|777|COMPLETEAGENT|5|15');
 const [c]=reconcile([base],[base,{...base,uniqueId:'100.2',status:'rejected'}],log,config);
 assert.equal(c.status,'answered');assert.equal(c.queue,'12');assert.equal(c.extension,'777');assert.equal(c.billsec,15);assert(!isMissed(c));
});
test('trunk topology repairs inherited internal direction and no-answer attempts do not count separately',()=>{
 const c={...base,type:'internal'};
 const [out]=reconcile([c],[c],queueEvents('130|100.1|15|NONE|ABANDON|1|1|30'),config);
 assert.equal(out.type,'inbound');assert(isMissed(out));
});
test('fallback direct agent answer after queue timeout stays answered',()=>{
 const leg={...base,uniqueId:'100.2',lastApp:'Dial',destinationChannel:'PJSIP/777-00000002'};
 const [c]=reconcile([base],[base,leg],queueEvents('110|100.1|15|NONE|EXITWITHTIMEOUT|1|1|10'),config);
 assert.equal(c.status,'answered');assert(!isMissed(c));
});
test('explicit rejection distinguished from busy without inventing refusal',()=>{
 for(const cause of ['17','21']) {
 const c={...base,type:'outbound',channel:'PJSIP/777-a',status:'busy',hangupcause:cause};
 const [out]=reconcile([c],[c],new Map(),config);
 assert.equal(out.status,cause==='21'?'rejected':'busy');assert(!isMissed(out));
 }
});
test('ring attempts are not queue losses',()=>assert.equal(queueEvents('101|100.1|15|777|RINGNOANSWER|20000').size,0));
