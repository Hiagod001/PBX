(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuditPresentation = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const labels = {
    company:'Empresa', trunk:'Tronco principal', trunks:'Troncos', extensions:'Ramais', queues:'Filas',
    ringGroups:'Grupos de toque', inboundRoutes:'Rotas de entrada', outboundRules:'Regras de saída',
    outbound:'Chamadas de saída', businessHours:'Horários de atendimento', recording:'Gravações',
    voicemail:'Caixa postal', security:'Segurança', ivr:'URAs', users:'Usuários', menus:'Menus liberados',
    options:'Opções', name:'Nome', number:'Número', extension:'Ramal', id:'Identificação', username:'Login',
    role:'Perfil de acesso', permissions:'Permissões', allowedExtensions:'Ramais autorizados',
    departments:'Setores autorizados', department:'Setor', mustChangePassword:'Trocar senha no próximo acesso',
    pauseDurationSeconds:'Duração da pausa',pauseLimitSeconds:'Limite permitido',overdueSeconds:'Tempo além do limite',releasedAt:'Liberada em',startedAt:'Início da pausa',extensionName:'Nome do ramal',interaction:'Interação',page:'Tela',control:'Controle utilizado',sourceKind:'Origem do registro',params:'Destino da ação',input:'Dados enviados',error:'Motivo da falha',
    managePauses:'Pausar e retomar atendentes', releaseExpiredPauses:'Liberar pausas vencidas', expiredPauseReleased:'Pausa vencida liberada', interveneCalls:'Intervir nas chamadas',
    members:'Atendentes', strategy:'Distribuição das chamadas', timeout:'Tempo de toque', retry:'Intervalo entre tentativas',
    maxWait:'Espera máxima', maxLen:'Limite de pessoas na fila', wrapupTime:'Tempo após atendimento',
    pauseLimits:'Limites de pausa', enabled:'Habilitado', active:'Ativo', type:'Tipo', description:'Descrição',
    destination:'Destino', destinationType:'Tipo de destino', finalDestination:'Destino final', finalDestinationType:'Tipo do destino final',
    fallbackDestination:'Destino alternativo', fallbackType:'Tipo de destino alternativo', overflowQueues:'Filas do transbordo simultâneo', overflowMaxWait:'Espera no transbordo (segundos)',
    audio:'Áudio', playback:'Áudio', digit:'Tecla', key:'Tecla', greeting:'Saudação', invalid:'Opção inválida',
    menu:'Menu', menuId:'Menu da URA', entryMenuId:'Menu inicial', defaultDestination:'Destino padrão',
    callerId:'Número apresentado', callerid:'Número apresentado', callerIdNumber:'Número apresentado',
    host:'Servidor', port:'Porta', transport:'Transporte de telefonia', codecs:'Formatos de áudio',
    authMode:'Autenticação', usage:'Uso do tronco', simultaneousCalls:'Chamadas simultâneas',
    inboundDestination:'Destino de entrada', inboundDestinationType:'Tipo de destino de entrada',
    recordCalls:'Gravar chamadas', context:'Rota de chamadas', group:'Grupo', callGroup:'Grupo de discagem', pickupGroup:'Grupo de captura',
    outboundRule:'Regra de saída', dialGroup:'Grupo de discagem', costCenter:'Centro de custo',
    maxRetries:'Limite de tentativas', attempts:'Tentativas', interval:'Intervalo', batchSize:'Chamadas por rodada',
    numbers:'Contatos da campanha', trunksIds:'Troncos selecionados', trunkIds:'Troncos selecionados',
    acceptedDigit:'Tecla de confirmação', digitTimeout:'Espera pela tecla', channel:'Canal de ligação',
    status:'Situação', start:'Início', end:'Fim', days:'Dias', startTime:'Início', endTime:'Fim',
    statusTone:'Situação', reason:'Motivo', paused:'Em pausa', limit:'Limite', deadline:'Prazo para voltar',
    reports:'Relatórios', recordings:'Gravações', audioFiles:'Áudios da URA', audios:'Áudios da URA',
    dialer:'Discador', routing:'Rotas e regras', statusView:'Monitor de Filas', overview:'Visão Geral',
    system:'Sistema', audit:'Auditoria', contacts:'Agenda', agenda:'Agenda', sipAllowedNetworks:'Redes SIP permitidas',
    allowedNetworks:'Redes permitidas', blockedIps:'IPs bloqueados', allowExternalCalls:'Permitir chamadas externas',
    mainNumber:'Número principal',sipUser:'Usuário do tronco',sipServer:'Servidor do tronco',notes:'Observações',
    blockExtension:'Ramal bloqueado',bridgeMode:'Modo de conexão',temporary:'Cadastro temporário',
    monthlyQuotaValue:'Limite mensal de gastos',monthlyQuotaMinutes:'Limite mensal de minutos',timeoutLimit:'Duração máxima da chamada',extensionType:'Tipo de ramal',
    trunkId:'Tronco',did:'Número que recebe a chamada',greetingDescription:'Descrição da saudação',invalidAudio:'Áudio de opção inválida',
    timeoutAudio:'Áudio ao esgotar o tempo',timeoutSeconds:'Espera pela tecla',allowDirectDial:'Permitir discar ramal diretamente',
    menuRepeat:'Repetições do menu',timeoutDestination:'Destino ao esgotar o tempo',invalidDestination:'Destino de opção inválida',
    looseOptions:'Opções avulsas',timeConditions:'Condições de horário',hiddenTargetCards:'Cards ocultos',flowLayout:'Organização visual dos cards',
    hideEntryNode:'Ocultar card de entrada',duplicateTargetCards:'Atalhos dos cards',fallback:'Destino alternativo',
    local:'Ligações locais',mobile:'Celulares',ddd:'Interurbanos',international:'Internacionais',special:'Números especiais',
    defaultTrunk:'Tronco padrão',dialPrefix:'Prefixo de discagem',stripDigits:'Dígitos removidos',areaCode:'DDD',
    prependAreaCodeToLocal:'Acrescentar DDD nas chamadas locais',nationalPrefix:'Prefixo nacional',emergencyEnabled:'Permitir chamadas de emergência',
    emergencyNumbers:'Números de emergência',timezone:'Fuso horário',weekdays:'Dias de atendimento',afterHoursDestinationType:'Tipo do destino fora do horário',
    afterHoursDestination:'Destino fora do horário',format:'Formato',path:'Local de armazenamento',emailDomain:'Domínio de e-mail',
    requireStrongPasswords:'Exigir senhas fortes',blockInternationalByDefault:'Bloquear ligações internacionais por padrão',fail2banEnabled:'Bloqueio de tentativas suspeitas',
    firewallEnabled:'Proteção de rede',tlsEnabled:'Conexão criptografada',srtpEnabled:'Áudio criptografado',publicAddress:'Endereço público',
    allowedSipNetworks:'Redes SIP permitidas',localNetworks:'Redes locais',rtpPortStart:'Início das portas de áudio',rtpPortEnd:'Fim das portas de áudio',
    totalNumbers:'Quantidade de contatos',maxConcurrent:'Chamadas simultâneas',retryAttempts:'Tentativas',intervalSeconds:'Intervalo entre rodadas'
  };
  const values = {admin:'Administrador',supervisor:'Supervisor',operator:'Operador',extension:'Ramal',queue:'Fila',
    ringall:'Tocar em todos',leastrecent:'Há mais tempo sem atender',fewestcalls:'Menos chamadas atendidas',
    random:'Aleatório',rrmemory:'Rodízio com memória',linear:'Ordem da lista',wrandom:'Aleatório com prioridade',
    inbound:'Somente entrada',outbound:'Somente saída',both:'Entrada e saída',
    sip:'Telefonia',whatsapp:'WhatsApp',hangup:'Encerrar ligação',ivr:'URA',ringgroup:'Grupo de toque',
    running:'Em andamento',paused:'Pausado',completed:'Concluído',draft:'Rascunho',password:'Usuário e senha',ip:'Endereço IP'};
  const actionLabels = {
    'config-update':'Configuração atualizada','users-update':'Usuários atualizados','pause-limits':'Limites de pausa atualizados',
    'ivr-audio-delete':'Áudio da URA excluído','agenda-refresh':'Atualização da agenda solicitada',
    'monitor-pause-agent':'Atendente colocado em pausa','monitor-resume-agent':'Atendente liberado da pausa',
    'monitor-transfer-waiting':'Chamada em espera encaminhada','monitor-hangup-channel':'Chamada encerrada pelo gestor',
    'monitor-spy':'Escuta iniciada','monitor-whisper':'Orientação ao atendente iniciada','monitor-barge':'Participação na chamada iniciada',
    'dialer-campaign-create':'Campanha criada','dialer-campaign-update':'Campanha atualizada',
    'dialer-campaign-start':'Campanha iniciada','dialer-campaign-pause':'Campanha pausada','dialer-campaign-delete':'Campanha excluída',
    listen:'Reprodução da gravação solicitada',download:'Download da gravação solicitado'
  };
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const sensitive = key => /^(password|newPassword|currentPassword|passwordHash|sipPassword|secret|token|accessToken|refreshToken|authorization|defaultPin)$/i.test(key);
  const label = key => labels[key] || String(key || 'Alteração').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/[_-]/g,' ').replace(/^./,c=>c.toUpperCase());
  function value(v, key) {
    if (sensitive(key) || v === '[redacted]') return 'Valor protegido';
    if (v === undefined || v === null || v === '') return 'Não definido';
    if (typeof v === 'boolean') return v ? 'Sim' : 'Não';

    if (Array.isArray(v)) return v.length ? v.map(item=>value(item,key)).join(', ') : 'Nenhum';
    if (object(v)) return Object.entries(v).filter(([k])=>!sensitive(k)).map(([k,x])=>`${label(k)}: ${value(x,k)}`).join('; ') || 'Sem informações';
    // Translate enumerated settings only, never names or user-entered descriptions.
    if (/(destination|fallback)/i.test(key) && typeof v==='string') {
      const ref=/^(queue|extension|ivr|ringgroup)[:/](.+)$/.exec(v);
      if(ref) return `${values[ref[1]]} ${ref[2]}`;
    }
    if (['timeout','retry','maxWait','wrapupTime','timeoutSeconds','intervalSeconds','digitTimeout'].includes(key) && typeof v==='number') return `${v} segundos`;
    if (['pauseDurationSeconds','pauseLimitSeconds','overdueSeconds'].includes(key) && typeof v==='number') return `${Math.floor(v/60)} min ${v%60} s`;
    if (['startedAt','deadline','releasedAt'].includes(key) && !isNaN(Date.parse(v))) return new Date(v).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
    return ['role','strategy','type','destinationType','finalDestinationType','fallbackType','inboundDestinationType','afterHoursDestinationType','usage','authMode','status','channel','transport'].includes(key)
      ? values[v] || String(v) : String(v);
  }
  function entity(item, section, index) {
    if (section === 'extensions') return `Ramal ${item.number || '?'}${item.name ? ' — '+item.name : ''}`;
    if (section === 'users') return `Usuário ${item.username || item.name || index+1}`;
    const name = item.name || item.label || item.id || item.digit || item.key || index+1;
    const number = item.number || item.extension;
    return `${name}${number && String(number)!==String(name) ? ' ('+number+')' : ''}`;
  }
  function identity(items, section) {
    const candidates = section === 'extensions' ? ['number'] : section === 'users' ? ['username','id'] : ['id','number','digit','key','name'];
    return candidates.find(k=>items.every(x=>object(x) && x[k] !== undefined) && new Set(items.map(x=>String(x[k]))).size===items.length);
  }
  function changes(event) {
    const rows=[];
    function row(location,field,before,after) { rows.push({location,field,before,after}); }
    function walk(before, after, location, key) {
      if (equal(before,after)) return;
      if (sensitive(key)) { row(location,label(key),'Valor protegido','Valor protegido'); return; }

      if (Array.isArray(before) || Array.isArray(after)) {
        const a=Array.isArray(before)?before:[], b=Array.isArray(after)?after:[];

        const id=identity(a.length?a:b,key);
        if (id && [...a,...b].every(x=>object(x)&&x[id]!==undefined) && new Set(a.map(x=>String(x[id]))).size===a.length && new Set(b.map(x=>String(x[id]))).size===b.length) {
          const old=new Map(a.map(x=>[String(x[id]),x])),next=new Map(b.map(x=>[String(x[id]),x]));
          for (const ident of new Set([...old.keys(),...next.keys()])) {
            const left=old.get(ident),right=next.get(ident),name=entity(right||left,key,0);
            const place=[location,label(key),name].filter(Boolean).join(' → ');
            if (!left || !right) row(place,'Cadastro',left?'Existia':'Não existia',right?'Criado':'Excluído');
            if (left && right) walk(left,right,place,'');
          }
          return;
        }
        if ([...a,...b].every(x=>!object(x)&&!Array.isArray(x))) {
          const added=b.filter(x=>!a.includes(x)),removed=a.filter(x=>!b.includes(x));
          if (!added.length&&!removed.length) { row(location,label(key)+' — ordem',value(a,key),value(b,key));return; }
          const format = list => key==='members' || key==='allowedExtensions' ? list.map(n=>'Ramal '+n).join(', ') : value(list,key);
          if (removed.length) row(location,key==='members'?'Atendentes removidos':label(key)+' — removidos',format(removed),'Removido');
          if (added.length) row(location,key==='members'?'Atendentes adicionados':label(key)+' — adicionados','Não participava',format(added));
          return;
        }
        for(let i=0;i<Math.max(a.length,b.length);i++)walk(a[i],b[i],location,`${label(key)} ${i+1}`);
        return;
      }
      if (object(before)||object(after)) {
        const a=object(before)?before:{},b=object(after)?after:{};
        const place=[location,key?label(key):''].filter(Boolean).join(' → ');
        for (const field of new Set([...Object.keys(a),...Object.keys(b)])) walk(a[field],b[field],place,field);
        return;
      }
      const field = location.includes('Menus liberados') ? ({status:'Monitor de Filas',trunk:'Troncos',extensions:'Ramais',queues:'Filas de atendimento',ivr:'URAs',recordings:'Gravações',audio:'Áudios da URA',system:'Sistema'}[key]||label(key)) : label(key);
      row(location||'Configuração',field,value(before,key),value(after,key));
    }
    const recorded=(event.changes||[]).filter(Boolean);
    if (recorded.length) for (const change of recorded) walk(change.before,change.after,'',change.field||'');
    else if (event.action==='users-update' && (Array.isArray(event.before)||Array.isArray(event.after))) walk(event.before,event.after,'','users');
    else walk(event.before,event.after,event.action?.startsWith('dialer-')?'Discador → '+(event.after?.name||event.before?.name||'Campanha'):'','');
    return rows;
  }
  function describe(event) {
    const rows=changes(event),locations=[...new Set(rows.map(r=>r.location))];
    let summary=locations.slice(0,3).join(' • ')+(locations.length>3?` • mais ${locations.length-3} local(is)`:'');
    if (rows.length===1) summary+=` — ${rows[0].field}: ${rows[0].after==='Removido'?rows[0].before:rows[0].after}`;
    if (!summary) summary = event.target ? `Ramal ${event.target}` : event.source || event.destination ? `Chamada: ${event.source||'Não informado'} → ${event.destination||'Não informado'}` : 'Ação registrada';
    if (!rows.length && event.action==='config-update') summary = (event.sections||[]).length ? 'Áreas: '+event.sections.map(label).join(', ') : 'Nenhuma alteração de configuração';
    if (!rows.length && event.action?.startsWith('dialer-')) summary = 'Campanha: '+(event.after?.name||event.before?.name||event.summary||'Não informada');
    let title=actionLabels[event.action]||event.label||'Ação registrada';
    if(event.action==='request-action'||event.action==='ui-activity') summary=event.summary||event.label||summary;
    if(event.action==='ui-activity') summary+=' — interação informada pelo navegador; consulte o resultado da ação no registro do servidor.';
    if(event.action==='monitor-resume-agent' && event.after?.expiredPauseReleased) {
      title='Pausa vencida liberada';
      summary=`Ramal ${event.target||event.after.extension}${event.after.extensionName?' — '+event.after.extensionName:''} · excedeu ${value(event.after.overdueSeconds,'overdueSeconds')} · limite ${value(event.after.pauseLimitSeconds,'pauseLimitSeconds')}`;
    }
    if(['listen','download'].includes(event.action)) summary=`${event.action==='listen'?'Solicitou escutar':'Solicitou baixar'} a gravação · ${event.source||'Origem não informada'} → ${event.destination||'Destino não informado'}${event.extension?' · ramal '+event.extension:''}`;
    return {title,summary,rows};
  }
  return {describe,label,value};
});
