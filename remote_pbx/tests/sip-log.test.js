const test=require('node:test'),assert=require('node:assert/strict');
const {parseSipLogs}=require('../src/sip-log');
const {renderModules}=require('../src/asterisk');
const cfg={extensions:[{number:'777',name:'Hiago'}],trunks:[{id:'trunk-main',name:'Operadora',username:'carrier'}]};
test('internal function errors are not registrations; channel ids in log prefix are parsed',()=>{
 const [e]=parseSipLogs('[Nov 30 16:43:30] ERROR[326009][C-0000004e] pbx_functions.c: Function IF not registered',cfg);
 assert.equal(e.kind,'system');assert.equal(e.outcome,'erro');assert.equal(e.subjectLabel,'Serviço de telefonia');assert.equal(e.time,'Nov 30 16:43:30');assert(!e.title.includes('sucesso'));
});
test('web extension and remote address are identified from structured authentication event',()=>{
 const [e]=parseSipLogs('[2026-11-30 17:10:00] SECURITY[1] res_security_log.c: SecurityEvent="SuccessfulAuth",Service="PJSIP",AccountID="web-777",LocalAddress="IPV4/UDP/10.0.0.1/5060",RemoteAddress="IPV4/UDP/131.0.113.74/5090"',cfg);
 assert.equal(e.extension,'777');assert.equal(e.ip,'131.0.113.74');assert.match(e.subjectLabel,/Hiago/);assert.equal(e.title,'Autenticação SIP aceita.');
});
test('unregister is not a registration success and failed login identifies its actual source',()=>{
 const rows=parseSipLogs("[Nov 30 16:01:00] NOTICE[2] res_pjsip_registrar.c: Removed contact 'sip:777@10.1.1.1:5060' from AOR 'web-777'\n[Nov 30 16:02:00] NOTICE[2] res_pjsip/pjsip_distributor.c: Request 'REGISTER' from '\"Hiago\" <sip:web-777@uaipbx.uaitelecom.com.br>' failed for '131.0.113.74:5090' - Failed to authenticate",cfg);
 assert.equal(rows[0].outcome,'erro');assert.equal(rows[0].ip,'131.0.113.74');assert.equal(rows[0].extension,'777');assert.equal(rows[1].outcome,'info');assert.match(rows[1].title,/desconectado/);
});
test('unknown accounts are not invented extensions, and normal challenges are not failures',()=>{
 const [e]=parseSipLogs('[Nov 30 16:00:00] SECURITY[1] res_security_log.c: SecurityEvent="ChallengeSent",AccountID="9999",RemoteAddress="IPV6/TCP/2001:db8::1/5060"',cfg);
 assert.equal(e.extension,'');assert.equal(e.subjectLabel,'Identificador SIP 9999');assert.equal(e.outcome,'info');assert.equal(e.ip,'2001:db8::1');
 assert.equal(parseSipLogs('[Nov 30 16:00:00] VERBOSE[1] pbx.c: Executing Set("PJSIP/777-001", "endpoint=777")',cfg).length,0);
});
test('required functions and security logger are loaded on subsequent applies',()=>{
 assert.match(renderModules(),/^load = func_logic\.so$/m);assert.match(renderModules(),/^load = res_security_log\.so$/m);
});
test('trunk authentication is identified without disclosing authentication responses',()=>{
 const [e]=parseSipLogs('[Nov 30 17:00:00] SECURITY[2] res_security_log.c: SecurityEvent="SuccessfulAuth",AccountID="carrier",Challenge="private-challenge",ReceivedResponse="private-response"',cfg);
 assert.equal(e.subjectLabel,'Tronco Operadora');assert.equal(e.extension,'');assert(!e.message.includes('private-'));assert.match(e.message,/\[protegido\]/);
});
