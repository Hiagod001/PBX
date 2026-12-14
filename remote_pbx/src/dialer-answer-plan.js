'use strict';
// Apply the same small, scoped changes to generated and already-installed contexts.
function withCampaignAnswerFlows(input) {
  if (input.includes('\n[dialer-campaign-message]\n')) return input;
  function scoped(ctx, edit) {
    const start=input.indexOf('\n['+ctx+']\n');
    if(start<0)throw Error('Contexto de campanha ausente: '+ctx);
    let end=input.indexOf('\n[',start+2); if(end<0)end=input.length;
    const part=input.slice(start,end);
    const once=(s,a,b)=>{if(s.split(a).length!==2)throw Error('Trecho de campanha inesperado: '+ctx+' '+a);return s.replace(a,()=>b);};
    input=input.slice(0,start)+edit(part,once)+input.slice(end);
  }
  const message=(attempt,target)=>' same => n,ExecIf($["${UAI_ANSWER_MODE}"="audio_end" | "${UAI_ANSWER_MODE}"="audio_transfer"]?Gosub(dialer-campaign-message,s,1(${'+attempt+'},${'+target+'})))\n';
  scoped('dialer-interactive',(s,once)=>{
    let a=' same => n,Set(TIMEOUT(response)=';
    s=once(s,a,message('DIALER_ATTEMPT_ID','DIALER_TARGET')+' same => n,GotoIf($["${UAI_ANSWER_MODE}"="direct" | "${UAI_ANSWER_MODE}"="audio_transfer"]?accepted,auto)\n'+a);
    a=' same => n,Set(CALLERID(num)=${DIALER_TARGET})';
    s=once(s,a,' same => n,Goto(route)\n same => n(auto),Set(CDR(userfield)=dialer:${DIALER_ATTEMPT_ID}:forwarded:${DIALER_TARGET})\n'+a.replace('n,','n(route),'));
    a=' same => n,UserEvent(DialerAccept,Campaign:${DIALER_CAMPAIGN_ID},Number:${DIALER_TARGET},Digit:${DIALER_DIGIT})';
    return once(s,a,' same => n,ExecIf($["${UAI_ANSWER_MODE}"="" | "${UAI_ANSWER_MODE}"="key_transfer"]?'+a.split('n,')[1]+')');
  });
  scoped('dialer-whatsapp',(s,once)=>{
    const a=' same => n,Gosub(record-call,s,1(${WA_TARGET},${WA_DESTINATION}))';
    return once(s,a,message('WA_ATTEMPT_ID','WA_TARGET')+a);
  });
  return input.trimEnd()+'\n\n[dialer-campaign-message]\n'+[
    'exten => s,1,GotoIf($["${UAI_PROMPT}"=""]?failed)',
    ' same => n,Playback(${UAI_PROMPT})',
    ' same => n,GotoIf($["${PLAYBACKSTATUS}"!="SUCCESS"]?failed)',
    ' same => n,Set(CDR(userfield)=dialer:${ARG1}:announcement_done:${ARG2})',
    ' same => n,GotoIf($["${UAI_ANSWER_MODE}"="audio_end"]?done)',
    ' same => n,Return()',
    ' same => n(failed),Set(CDR(userfield)=dialer:${ARG1}:audio_failed:${ARG2})',
    ' same => n,Hangup(41)',
    ' same => n(done),Hangup()',''
  ].join('\n');
}
function withOptionalCampaignKey(input) {
  const plan = withCampaignAnswerFlows(input);
  const context = /\n\[dialer-interactive\]\n[\s\S]*?(?=\n\[|$)/;
  const match = plan.match(context);
  if (!match) throw Error('Contexto dialer-interactive ausente');
  if (match[0].includes('exten => prompt-ended,1,')) return plan;

  const wait = ' same => n,WaitExten(${DIALER_TIMEOUT})';
  const event = ']?UserEvent(DialerAccept,';
  if (!match[0].includes(wait) || !match[0].includes(event)) throw Error('Fluxo de aceite do Discador inesperado');
  const block = match[0].trimEnd()
    .replace(wait, ' same => n,GotoIf($["${UAI_ANSWER_MODE}"="key_or_audio_end"]?prompt-ended,1)\n' + wait)
    .replace(event, ' | ("${UAI_ANSWER_MODE}"="key_or_audio_end" & "${CDR(userfield)}"="dialer:${DIALER_ATTEMPT_ID}:accepted:${DIALER_TARGET}")]?UserEvent(DialerAccept,');
  return plan.replace(context, () => block + '\n' + [
    'exten => prompt-ended,1,GotoIf($["${BACKGROUNDSTATUS}"="SUCCESS"]?accepted,auto)',
    ' same => n,Set(CDR(userfield)=dialer:${DIALER_ATTEMPT_ID}:audio_failed:${DIALER_TARGET})',
    ' same => n,Hangup(41)', ''
  ].join('\n'));
}
module.exports={withCampaignAnswerFlows:withOptionalCampaignKey};
