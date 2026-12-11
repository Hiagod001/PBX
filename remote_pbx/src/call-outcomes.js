const origin = require('./report-origin');
const fs = require('node:fs/promises');

function queueEvents(text) {
  const index = new Map();
  for (const line of text.split(/\r?\n/)) {
    const [time, id, queue, agent, event, ...data] = line.split('|');
    if (!/^\d+\.\d+$/.test(id || '') || !['ENTERQUEUE','CONNECT','ABANDON','EXITWITHTIMEOUT','EXITEMPTY','COMPLETEAGENT','COMPLETECALLER','ATTENDEDTRANSFER','TRANSFER'].includes(event)) continue;
    const list = index.get(id) || [];
    list.push({time:Number(time)*1000,queue,agent,event,data}); index.set(id,list);
  }
  for (const list of index.values()) list.sort((a,b)=>a.time-b.time);
  return index;
}

let snapshot = {expires:0,index:new Map()}, pending;
async function readQueueEvents() {
  if (snapshot.expires > Date.now()) return snapshot.index;
  if (pending) return pending;
  pending = (async()=>{
    const file = process.env.ASTERISK_QUEUE_LOG || '/var/log/asterisk/queue_log';
    let text='';
    // Rotated uncompressed logs keep historical outcomes available too.
    for (const name of [file+'.2',file+'.1',file]) {
      try { text += '\n'+await fs.readFile(name,'utf8'); }
      catch(e) { if(e.code!=='ENOENT') throw e; }
    }
    snapshot={expires:Date.now()+5000,index:queueEvents(text)};
    return snapshot.index;
  })();
  try {return await pending;} finally {pending=null;}
}

function isMissed(call) { return call.type==='inbound' && ['no_answer','failed','canceled','busy','rejected'].includes(call.status); }
function humanLeg(call) {
  return call.status==='answered' && Boolean(call.destinationChannel || call.dstchannel) && /^(dial|queue)$/i.test(call.lastApp || call.lastapp || '');
}
function reconcile(calls, legs, index, config, attempts = new Map()) {
  const groups=new Map();
  for(const leg of legs) {const id=String(leg.linkedId||leg.uniqueId);const list=groups.get(id)||[];list.push(leg);groups.set(id,list);}
  return calls.map(call=>{
    const group=groups.get(String(call.linkedId||call.uniqueId))||[call];
    const events=[...new Set(group.flatMap(l=>[l.uniqueId,l.linkedId]).filter(Boolean))].flatMap(id=>index.get(id)||[]).sort((a,b)=>a.time-b.time);
    const connected=events.find(e=>e.event==='CONNECT');
    const lastQueue=[...events].reverse().find(e=>['ENTERQUEUE','ABANDON','EXITWITHTIMEOUT','EXITEMPTY'].includes(e.event));
    const terminal=[...events].reverse().find(e=>['ABANDON','EXITWITHTIMEOUT','EXITEMPTY'].includes(e.event));
    const inbound=group.find(l=>/^(?:PJSIP|SIP)\/trunk-/i.test(l.channel||''));
    const answered=group.find(humanLeg);
    const out={...call,originalStatus:call.status,queueHistory:[...new Set(events.map(e=>e.queue))]};
    const evidence=origin.identify(group,config);
    if(evidence.initiated) {
      out.type='outbound';out.typeLabel='Saída';out.direction='outbound';
      const target=group.map(l=>String(l.userField||'').match(/^dialer:[^:]+:(?:answered|accepted):([+\d]+)(?:$|[;:])/i)?.[1]).find(Boolean);
      if(target)out.destination=target;
    } else if(inbound) {out.type='inbound';out.typeLabel='Entrada';out.direction='inbound';out.source=inbound.source;}
    if(connected || answered) {
      out.status='answered';out.statusLabel='Atendida';
      if(connected) {
        out.queue=connected.queue;
        const number=(connected.agent.match(/(?:Local\/|PJSIP\/|^)(?:web-)?(\d+)/)||[])[1];
        if(number) {const ext=(config.extensions||[]).find(e=>String(e.number)===number);out.extension=number;out.extensionName=ext?.name||number;out.department=ext?.department||'';if(out.type==='inbound')out.destination=number;}
        out.answeredAt=new Date(connected.time).toISOString();
        const completed=events.find(e=>e.queue===connected.queue && /^COMPLETE/.test(e.event));
        if(completed) out.billsec=Number(completed.data[1])||0;
        out.waitsec=Math.max(0,Math.round((connected.time-Date.parse(out.startedAt))/1000));
      }
    } else if(terminal || (out.type==='inbound' && out.status==='answered' && !out.destinationChannel)) {
      out.status='no_answer';out.statusLabel='Não atendida';out.answeredAt='';out.billsec=0;out.waitsec=out.duration;
      out.outcomeReason=terminal?.event==='ABANDON'?'Cliente desligou enquanto aguardava atendimento':terminal?.event==='EXITEMPTY'?'Fila sem atendentes disponíveis':terminal?'Tempo de espera esgotado, sem atendimento':'Cliente encerrou antes de falar com um atendente';
      if(lastQueue)out.queue=lastQueue.queue;
      out.extension='';out.extensionName='';out.department='';out.destination=out.queue ? `Fila ${out.queue}` : out.originalDestination;
    } else if(out.status!=='answered' && group.some(l=>String(l.hangupcause)==='21' || l.status==='rejected')) {
      out.status='rejected';out.statusLabel='Rejeitada';out.outcomeReason='Chamada recusada pelo destino';
    }
    const owner=(config.queues||[]).find(q=>q.fallbackType==='queues' && `overflow-${q.id}`===out.queue);
    if(owner) {out.overflowQueue=out.queue;out.queue=owner.id;}
    out.originalDisposition=call.disposition;
    out.disposition=({answered:'ANSWERED',no_answer:'NO ANSWER',busy:'BUSY',failed:'FAILED',canceled:'CANCELED',rejected:'REJECTED'})[out.status] || call.disposition;
    origin.tag(out,evidence,attempts.get(evidence.attemptId));
    return out;
  });
}
module.exports={queueEvents,readQueueEvents,reconcile,isMissed};
