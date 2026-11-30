const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
process.env.PBX_DATABASE_ENABLED = 'false';
const { _test } = require('../server');
const source = fs.readFileSync(require.resolve('../server'), 'utf8');
const config = { extensions: [{number:'201',department:'A'},{number:'202',department:'B'},{number:'203',department:'B'}], queues:[{id:"support",members:["202"]},{id:"empty",members:[]}] };
const request = (rights = {}, scope = {allowedExtensions:['201'],departments:[]}, role = 'user') => ({session:{user:{username:'gestor',role,...scope,permissions:{menus:{status:true},managePauses:true,interveneCalls:false,...rights}}}});
function harness(req, status = {}, pauses = {}) {
  const routes = {}, commands = [], audits = [];
  const context = { ..._test, auditTrail:require('../src/audit-trail'), app:{post:(url,...handlers)=>routes[url]=handlers.at(-1),get:(url,...handlers)=>routes[url]=handlers.at(-1)},
    requireAuth(){}, getConfig:async()=>config, readPbxStatus:async()=>({extensions:[],...status}), readExtensionPauses:async()=>pauses, requestQueueCapture:async(...args)=>{commands.push(args);return "requested"},
    updateExtensionPause:async(...args)=>commands.push(args), writeSystemAuditEvent:async(...args)=>audits.push(args),
    pauseReasons:new Set(['Cafezinho']), Date, console };
  vm.runInNewContext(source.slice(source.indexOf('app.post("/api/pbx/monitor/action"'), source.indexOf('app.get("/api/pbx/reports/export/pdf"')),context);
  vm.runInNewContext(source.slice(source.indexOf('app.get("/api/pbx-status"'),source.indexOf('app.get("/api/registration-logs"')),context);
  const run = async (url,body={}) => {
    const res={statusCode:200,status(n){this.statusCode=n;return this},json(body){this.body=JSON.parse(JSON.stringify(body));return this}};
    await routes[url]({...req,body},res);return res;
  };
  return {run,commands,audits};
}

test('pause and resume work outside extension and department scope; audit keeps target', async()=>{
  for(const scope of [{allowedExtensions:['201'],departments:[]},{allowedExtensions:[],departments:['A']}]) {
    const h=harness(request({},scope));
    assert.equal((await h.run('/api/pbx/monitor/action',{action:'pause-agent',target:'202',reason:'Cafezinho'})).statusCode,200);
    assert.equal((await h.run('/api/pbx/monitor/action',{action:'resume-agent',target:'202',pauseId:'pause-202'})).statusCode,200);
    assert.equal(h.commands.length,2);assert.equal(h.commands[0][0],'202');assert.equal(h.commands[1][3].expectedPauseId,'pause-202');
    assert.equal(h.commands[1][3].adminRelease,false);assert.equal(h.audits[0][2].target,'202');
    assert.equal(_test.userCanMonitorExtension(request({},scope),config,'202'),false);
  }
});
test('permission and monitor menu remain mandatory; nonexistent extension and invalid reason rejected',async()=>{
  for(const rights of [{managePauses:false},{menus:{status:false}}]) {
    const req=request(rights),h=harness(req);
    assert.equal((await h.run('/api/pbx/monitor/action',{action:'pause-agent',target:'202',reason:'Cafezinho'})).statusCode,403);
    assert.equal(h.commands.length,0);
  }
  const h=harness(request());
  assert.equal((await h.run('/api/pbx/monitor/action',{action:'pause-agent',target:'999',reason:'Cafezinho'})).statusCode,404);
  assert.equal((await h.run('/api/pbx/monitor/action',{action:'pause-agent',target:'202',reason:'invalid'})).statusCode,400);
  assert.equal(h.commands.length,0);
});
test('monitor offers global pause targets and reserves expired pauses for the separate grant',async()=>{
  const status={extensions:[{number:'201',captureReady:true},{number:'202',captureReady:true},{number:'203',paused:true,pauseId:'p3',pauseExpired:true},{number:'204',paused:true,pauseId:'p4'}]};
  const h=harness(request(),status),r=await h.run('/api/pbx-status');
  assert.deepEqual(r.body.pauseTargets,['201','202']);assert.deepEqual(r.body.resumeTargets,{'204':'p4'});
  assert.deepEqual(r.body.captureTargets,[]);
  const admin=harness(request({}, {}, 'admin'),status);
  assert.deepEqual((await admin.run('/api/pbx-status')).body.resumeTargets,{'203':'p3','204':'p4'});
  const denied=harness(request({managePauses:false}),status);
  const d=await denied.run('/api/pbx-status');assert.deepEqual(d.body.pauseTargets,[]);assert.deepEqual(d.body.resumeTargets,{});
});


test('expired release grant is independent, defaults off and requires monitor access',async()=>{
 const expired={203:{paused:true,pauseId:'p3',deadline:new Date(Date.now()-1000).toISOString()}};
 const status={extensions:[{number:'201',captureReady:true},{number:'203',paused:true,pauseId:'p3',pauseExpired:true},{number:'202',paused:true,pauseId:'p2'}]};
 for(const rights of [{managePauses:true},{interveneCalls:true},{releaseExpiredPauses:true,menus:{status:false}}]) {
  const h=harness(request(rights),status,expired);
  assert.equal((await h.run('/api/pbx/monitor/action',{action:'resume-agent',target:'203',pauseId:'p3'})).statusCode,403);
  assert.equal(h.commands.length,0);
 }
 const h=harness(request({releaseExpiredPauses:true,managePauses:false}),status,expired);
 const r=await h.run('/api/pbx-status');assert.deepEqual(r.body.pauseTargets,[]);assert.deepEqual(r.body.resumeTargets,{'203':'p3'});
 assert.equal((await h.run('/api/pbx/monitor/action',{action:'resume-agent',target:'203',pauseId:'p3'})).statusCode,200);
 assert.equal(h.commands[0][3].adminRelease,true);assert.equal(h.commands[0][3].expectedPauseId,'p3');
 assert.equal((await h.run('/api/pbx/monitor/action',{action:'pause-agent',target:'201',reason:'Cafezinho'})).statusCode,403);
 assert.equal((await h.run('/api/pbx/monitor/action',{action:'resume-agent',target:'202',pauseId:'p2'})).statusCode,403);
 assert.equal(h.commands.length,1);
});

test('intervention reaches all extensions and queues; read-only listening scope stays restricted',async()=>{
 const req=request({interveneCalls:true}),status={extensions:[{number:'201',captureReady:true},{number:'202',captureReady:true}],waitingCalls:[{queue:'empty',channel:'PJSIP/test-01'}]};
 assert.equal(_test.userCanMonitorExtension(req,config,'202'),true);
 assert.equal(_test.userCanMonitorExtension(req,config,'999'),false);
 assert.equal(_test.userCanMonitorExtension(request(),config,'202'),false);
 const h=harness(req,status),r=await h.run('/api/pbx-status');
 assert.deepEqual(r.body.captureTargets,[{number:'201'},{number:'202'}]);assert.deepEqual(r.body.captureQueues,['support','empty']);
 assert.equal((await h.run('/api/pbx/monitor/action',{action:'transfer-waiting',queue:'empty',channel:'PJSIP/test-01',target:'202'})).statusCode,200);
 assert.deepEqual(Array.from(h.commands[0]),['empty','PJSIP/test-01','202']);
 const denied=harness(request(),status);
 assert.equal((await denied.run('/api/pbx/monitor/action',{action:'transfer-waiting',queue:'empty',channel:'PJSIP/test-01',target:'202'})).statusCode,403);
 assert.equal(denied.commands.length,0);
});

test('delegated user managers cannot grant expired release unless they possess it',()=>{
 const account={username:'outro',role:'supervisor',allowedExtensions:[],departments:[],permissions:{menus:{status:true},managePauses:false,releaseExpiredPauses:true}};
 assert.equal(_test.canManageAccount(request({interveneCalls:true}),account),false);
 assert.equal(_test.canManageAccount(request({releaseExpiredPauses:true}),account),true);
 assert.equal(_test.userCanReleaseExpiredPauses(request({releaseExpiredPauses:'true'})),false);
});
