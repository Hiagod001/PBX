const test=require('node:test'),assert=require('node:assert/strict');
const flow=require('../public/dialer-answer-flow');
const {dialerCallFileContent,dialerResultFromReport}=require('../server')._test;
const {whatsappCallFile}=require('../src/whatsapp-dialer');
const {renderExtensions}=require('../src/asterisk');
const {defaultConfig}=require('../src/store');
const id='d6cf5f8e-03ac-44b3-91ae-39f34e7b206c';
const lead={number:'34999990000',waCallId:id,attemptId:'wa-'+id,trunkId:'trunk-operadora'};
for(const t of ['sip','whatsapp']) for(const m of ['audio_end','audio_transfer','direct']){
 test(t+' '+m+' generates a single intended path',()=>{
   const c={transport:t,answerMode:m,id:'flow-test',audio:m==='direct'?'':'custom/test',digit:'1',destinationType:'extension',destination:m==='audio_end'?'':'777'};
   const call=t==='whatsapp'?whatsappCallFile(c,lead):dialerCallFileContent(defaultConfig,c,lead);
   assert.ok(call.includes('Setvar: UAI_ANSWER_MODE='+m));
   assert.equal(call.includes('Setvar: UAI_PROMPT=custom/test'),m!=='direct');
   assert.equal(flow.sendsToAgent(c),m!=='audio_end');
 });
}
test('existing modes are preserved, validation fails closed and audio must be a catalog sound name',()=>{
 assert.equal(flow.mode({transport:'whatsapp'}),'direct');assert.equal(flow.mode({}),'key_transfer');
 assert.equal(flow.valid('key_transfer','whatsapp'),false);
 for(const audio of ['','../passwd','https://example.org/x','custom/test\nSetvar: X=1'])
   assert.throws(()=>flow.vars({transport:'whatsapp',answerMode:'audio_end',audio}));
 assert.throws(()=>flow.vars({answerMode:'other'}));
});
test('optional SIP key keeps digit acceptance distinct from forwarding after the message',()=>{
  const campaign={transport:'sip',answerMode:'key_or_audio_end',digit:'1',audio:'custom/test',destinationType:'queue',destination:'85'};
  assert.ok(flow.valid(campaign.answerMode,'sip'));
  assert.equal(flow.valid(campaign.answerMode,'whatsapp'),false);
  const call=dialerCallFileContent(defaultConfig,campaign,lead);
  for(const field of ['UAI_ANSWER_MODE=key_or_audio_end','DIALER_DIGIT=1','DIALER_DESTINATION=85','DIALER_AUDIO=custom/test']){
    assert.ok(call.includes('Setvar: '+field+'\n'));
  }
  const plan=renderExtensions(defaultConfig);
  assert.match(plan,/Background\(\$\{DIALER_AUDIO\}\)\n[^\n]*key_or_audio_end[^\n]*prompt-ended,1\)\n[^\n]*WaitExten/);
  assert.match(plan,/exten => prompt-ended,1,GotoIf\([^\n]*BACKGROUNDSTATUS[^\n]*SUCCESS[^\n]*accepted,auto\)\n[^\n]*audio_failed[^\n]*\n[^\n]*Hangup/);
  assert.equal(require('../src/dialer-answer-plan').withCampaignAnswerFlows(plan),plan);
});
test('dialplan waits for successful full playback and reports failure without transferring',()=>{
 const text=renderExtensions(defaultConfig),msg=text.split('[dialer-campaign-message]\n').at(-1);
 assert.match(msg,/Playback\(\$\{UAI_PROMPT\}\)[\s\S]+PLAYBACKSTATUS[\s\S]+announcement_done[\s\S]+audio_end[\s\S]+Return\(\)/);
 assert.match(msg,/n\(failed\)[^\n]+audio_failed[\s\S]+Hangup\(41\)/);
 assert.equal(dialerResultFromReport({userfield:'dialer:test:announcement_done:123'}).label,'Áudio reproduzido até o fim');
 assert.equal(dialerResultFromReport({userfield:'dialer:test:audio_failed:123'}).status,'failed');
});
