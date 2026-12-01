const test=require('node:test'),assert=require('node:assert/strict');
const {callFile}=require('../src/crm-manual');
const {renderExtensions}=require('../src/asterisk');const {defaultConfig}=require('../src/store');
test('CRM callback rings the linked extension first and has no automatic retries',()=>{
 const content=callFile({id:'12345678-1234-1234-1234-123456789abc',extension:'777',phone:'34991708282'});
 assert.match(content,/Channel: Local\/777@crm-callback\/n/);assert.match(content,/Context: from-ready-777/);assert.match(content,/Extension: 34991708282/);assert.match(content,/MaxRetries: 0/);
});
test('CRM call file rejects channel and dialplan injection',()=>{
 for(const job of [{extension:'777\nChannel: PJSIP/1',phone:'34991708282'},{extension:'777',phone:'34991708282;1'}])assert.throws(()=>callFile({id:'12345678-1234-1234-1234-123456789abc',...job}));
});
test('trusted callback honors pause and live SIP state before ringing both devices',()=>{
 const section=renderExtensions(defaultConfig).split('[crm-callback]')[1].split('[queue-state]')[0];
 assert.match(section,/UAI_PAUSED/);assert.match(section,/GROUP_COUNT/);assert.match(section,/DEVICE_STATE\(PJSIP\/web-/);assert.match(section,/PJSIP_DIAL_CONTACTS\(\$\{EXTEN\}\)/);
 assert(!section.includes('UAI_DESK')); // The authenticated request is for the agent's own open attendance.
});
