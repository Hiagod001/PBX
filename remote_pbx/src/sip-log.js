function parseSipLogs(raw, config = {}) {
  const extensions=new Map((config.extensions||[]).map(e=>[String(e.number),e]));
  const trunks=(config.trunks?.length?config.trunks:[{...(config.trunk||{}),id:'trunk-operadora',name:'Operadora principal'}]).map((t,i)=>({...t,id:t.id||(i===0?'trunk-operadora':`trunk-${i+1}`)}));
  const events=[];
  for(const line of String(raw||'').split(/\r?\n/)) {
    if(!line.trim())continue;
    const header=line.match(/^\[([^\]]+)\]\s+([A-Z]+)(?:\[[^\]]+\])*\s+([^:]+):\s*(.*)$/);
    const message=header?header[4]:line,module=header?.[3]||'',level=header?.[2]||'';
    const system=/\bFunction\s+\S+\s+not registered\b/i.test(message);
    const security=/SecurityEvent=/.test(message);
    const registration=/\bREGISTER\b|\bregistration\b|\bregistered\b|\bunregistered\b|\bregistrar\b|added contact|removed contact|deleted contact|res_pjsip_registrar/i.test(message+' '+module);
    const authentication=/Failed to authenticate|Wrong password|No matching endpoint/i.test(message);
    const contact=/\bContact\b.*\b(Reachable|Unreachable)\b/i.test(message);
    if(!system&&!security&&!registration&&!authentication&&!contact)continue;
    const field=name=>(message.match(new RegExp(name+'="([^"\\r\\n]*)"'))||[])[1]||'';
    const account=field('AccountID') || (message.match(/(?:endpoint|AOR)\s+'([^']+)'/i)||[])[1] || (message.match(/(?:to|from)\s+AOR\s+'([^']+)'/i)||[])[1] || (message.match(/<sips?:([^@>]+)@/i)||[])[1] || (message.match(/Contact\s+([^/\s]+)\//i)||[])[1] || (message.match(/registration attempt to ['"]sips?:([^@'"]+)@/i)||[])[1] || '';
    const normalized=account.replace(/^web-/,'');
    const extension=extensions.get(normalized);
    const trunk=trunks.find(t=>[t.id,t.name,t.username,t.sipUser].filter(Boolean).map(String).includes(account));
    const remote=field('RemoteAddress');
    const ip=(remote.match(/^IPV[46]\/[^/]+\/([^/]+)\//i)||[])[1] || (message.match(/(?:failed for|received from)\s+'?((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?/i)||[])[1] || (message.match(/sips?:[^@\s]+@((?:\d{1,3}\.){3}\d{1,3})/i)||[])[1] || '';
    let outcome='info',title='Evento SIP registrado.',category=security?'Autenticação SIP':'Registro SIP';
    if(system){outcome='erro';category='Telefonia (sistema)';title=`Falha interna de telefonia: função ${(message.match(/Function\s+(\S+)/i)||[])[1]||''} indisponível.`;}
    else if(/InvalidPassword|InvalidAccountID|FailedACL|ChallengeResponseFailed|Failed to authenticate|Wrong password|No matching endpoint|\bfailed\b|\brejected\b|\bnot registered\b/i.test(message)){outcome='erro';title=/No matching endpoint|InvalidAccountID/i.test(message)?'Identificador SIP não reconhecido.':/FailedACL/i.test(message)?'Acesso SIP bloqueado pela rede permitida.':'Autenticação ou registro SIP recusado.';}
    else if(/removed contact|deleted contact|\bunregistered\b|\bunreachable\b|expired/i.test(message)){title=/unreachable/i.test(message)?'Contato SIP sem resposta.':'Contato SIP desconectado ou expirado.';}
    else if(/SuccessfulAuth/i.test(message)){outcome='ok';title='Autenticação SIP aceita.';}
    else if(/ChallengeSent/i.test(message)){title='Solicitada confirmação de autenticação SIP.';}
    else if(/added contact|\bregistered\b|\breachable\b/i.test(message)){outcome='ok';title=/reachable/i.test(message)?'Contato SIP respondeu.':'Contato SIP registrado.';}
    const subjectLabel=system?'Serviço de telefonia':extension?`Ramal ${normalized}${extension.name?' · '+extension.name:''}`:trunk?`Tronco ${trunk.name||trunk.id}`:account?`Identificador SIP ${account}`:'Origem não identificada';
    const time=header?.[1]?.trim()||'';
    let timestamp=Date.parse(/^\d{4}-/.test(time)?time:time+' '+new Date().getFullYear());
    if(timestamp>Date.now()+86400000)timestamp=new Date(new Date(timestamp).setFullYear(new Date().getFullYear()-1)).getTime();
    events.push({time,timestamp:Number.isFinite(timestamp)?timestamp:0,level,module,extension:extension?normalized:'',account,ip,outcome,message:message.replace(/(Challenge|ExpectedResponse|ReceivedResponse|Response)="[^"]*"/g,'$1="[protegido]"'),title,category,subjectLabel,kind:system?'system':'sip'});
  }
  const unique=new Map(events.map(e=>[e.time+'|'+e.message,e]));
  return [...unique.values()].sort((a,b)=>b.timestamp-a.timestamp).slice(0,250);
}
module.exports={parseSipLogs};
