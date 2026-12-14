'use strict';
(function(root, make) {
  const api=make();
  if(typeof module === 'object' && module.exports) module.exports=api;
  else root.PbxAnswerFlow=api;
})(typeof globalThis === 'object' ? globalThis : this, function() {
  const labels=Object.freeze({audio_end:'Tocar áudio e encerrar', audio_transfer:'Tocar áudio e transferir', direct:'Transferir diretamente', key_transfer:'Tocar áudio e aguardar tecla', key_or_audio_end:'Transferir por tecla ou ao fim do áudio'});
  function mode(c={}) { return c.answerMode || (c.transport==='whatsapp'?'direct':'key_transfer'); }
  function usesKey(m) {return m==='key_transfer' || m==='key_or_audio_end';}
  function valid(m,t) {return Object.hasOwn(labels,m) && !(t==='whatsapp' && usesKey(m));}
  function needsAudio(c) {return mode(c)!=='direct';}
  function sendsToAgent(c) {return mode(c)!=='audio_end';}
  function vars(c) {
    const m=mode(c); if(!valid(m,c.transport)) throw Error('Selecione uma ação válida para quando a pessoa atender.');
    const rows=['Setvar: UAI_ANSWER_MODE='+m];
    if(m==='audio_end'||m==='audio_transfer'){
      if(!/^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(c.audio||'') || c.audio.length>120) throw Error('Selecione um áudio válido para a campanha.');
      rows.push('Setvar: UAI_PROMPT='+c.audio);
    }
    return rows;
  }
  return {labels,mode,valid,usesKey,needsAudio,sendsToAgent,vars};
});
