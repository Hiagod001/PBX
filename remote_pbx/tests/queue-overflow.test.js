const test=require('node:test'),assert=require('node:assert/strict');
const {defaultConfig}=require('../src/store');
const {renderExtensions,renderQueues}=require('../src/asterisk');
const {validateConfig}=require('../src/validation');
function fixture(){const c=structuredClone(defaultConfig);c.queues=[{id:'15',number:'15',name:'Retenção',strategy:'ringall',members:['201'],maxWait:30,timeout:20,fallbackType:'queues',overflowQueues:['12','85'],overflowMaxWait:60},{id:'12',number:'12',members:['201','202'],strategy:'ringall',fallbackType:'none'},{id:'85',number:'85',members:['202'],strategy:'ringall',fallbackType:'none'}];for(const opt of c.ivr.options||[])if(opt.destinationType==="queue")opt.destination="15";return c;}
test('parallel overflow rings unique members of both teams in one native queue',()=>{
 const c=fixture();validateConfig(c);const queues=renderQueues(c),dialplan=renderExtensions(c);
 const derived=queues.split('[overflow-15]')[1];assert(derived);assert.match(derived,/strategy=ringall/);assert.equal((derived.match(/Local\/202@/g)||[]).length,1);assert.match(derived,/ringinuse=no/);
 const flow=dialplan.split('[queue-15]')[1].split('[queue-12]')[0];assert.match(flow,/Queue\(15,tT,,,30\)/);assert.match(flow,/Queue\(overflow-15,tT,,,60\)/);assert(!flow.includes('Gosub(queue-12'));assert.match(flow,/overflowWait/);
 assert.match(dialplan,/DB\(UAI_PAUSED/);assert.match(dialplan,/DB_EXISTS\(UAI_DESK/);
});
test('invalid self, missing and empty overflow targets rejected',()=>{
 for(const ids of [[],['15'],['missing'],['12','12']]) {const c=fixture();c.queues[0].overflowQueues=ids;assert.throws(()=>validateConfig(c));}
});
