const crypto = require('node:crypto');
const protectedKey = key => /(password|secret|token|authorization|cookie|defaultpin|credential|senha)/i.test(key);
function sanitize(value, key = '') {
  if (protectedKey(key)) return '[redacted]';
  if (Array.isArray(value)) return value.map(item => sanitize(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,sanitize(v,k)]));
  return value;
}
function protectedChanges(before, after, place = '') {
  const rows=[];
  function walk(a,b,p) {
    if (JSON.stringify(a)===JSON.stringify(b)) return;
    if (Array.isArray(a)||Array.isArray(b)) {
      const left=Array.isArray(a)?a:[],right=Array.isArray(b)?b:[];
      const identity=['username','number','id'].find(k=>[...left,...right].length&&[...left,...right].every(x=>x&&typeof x==='object'&&x[k]!==undefined));
      if(identity) {
        const old=new Map(left.map(x=>[String(x[identity]),x])),next=new Map(right.map(x=>[String(x[identity]),x]));
        for(const id of new Set([...old.keys(),...next.keys()])) walk(old.get(id),next.get(id),`${p} / ${id}`);
      } else for(let i=0;i<Math.max(left.length,right.length);i++) walk(left[i],right[i],`${p} / ${i+1}`);
      return;
    }
    if (!a||typeof a!=='object') a={}; if(!b||typeof b!=='object') b={};
    for(const k of new Set([...Object.keys(a),...Object.keys(b)])) {
      if(protectedKey(k)) {if(JSON.stringify(a[k])!==JSON.stringify(b[k])) rows.push({field:`Credencial: ${p} / ${k}`,before:a[k]?'Valor protegido':'Não definida',after:b[k]?'Credencial alterada':'Removida'});}
      else if(typeof a[k]==='object'||typeof b[k]==='object') walk(a[k],b[k],`${p} / ${k}`);
    }
  }
  walk(before,after,place);return rows;
}
function pauseReleaseDetails(record, releasedAt) {
  if(!record?.paused) return null;
  const now=Date.parse(releasedAt),start=Date.parse(record.startedAt),deadline=Date.parse(record.deadline);
  return {pauseId:record.pauseId,reason:record.reason,startedAt:record.startedAt,deadline:record.deadline,releasedAt,
    pauseDurationSeconds:Number.isFinite(start)?Math.max(0,Math.floor((now-start)/1000)):null,
    pauseLimitSeconds:Number.isFinite(start)&&Number.isFinite(deadline)?Math.max(0,Math.round((deadline-start)/1000)):null,
    overdueSeconds:Number.isFinite(deadline)?Math.max(0,Math.floor((now-deadline)/1000)):0};
}
const actionNames={
 '/api/login':'Entrar no painel','/api/logout':'Sair do painel','/api/change-password':'Alterar a própria senha',
 '/api/extensions/login':'Entrar no ramal','/api/extensions/logout':'Sair do ramal','/api/extensions/call':'Fazer ligação',
 '/api/extensions/transfer':'Transferir ligação','/api/extensions/protocol':'Gerar protocolo da ligação',
 '/api/extensions/action':'Comando do ramal','/api/apply':'Aplicar configurações','/api/ivr-audios':'Enviar áudio da URA',
 '/api/agenda/refresh':'Atualizar agenda','/api/audit/activity':'Interação na interface'
};
const pending=new Set();
function createRequestAudit({write,actor,onError=console.error}) {
 return (req,res,next)=>{
  if(!req.path.startsWith('/api/') || req.path==='/api/audit/activity') return next();
  const mutation=['POST','PUT','PATCH','DELETE'].includes(req.method);
  const sensitiveRead=/\/export\/|\/recordings\/[^/]+\/(play|download)$|\/ivr-audios\/file\/|\/generated\//.test(req.path);
  const initialActor=actor(req), started=Date.now();
  req.auditRequestId=crypto.randomUUID();
  let result;
  const original=res.json;
  res.json=function(body){result=body;return original.call(this,body)};
  let completed=false;
  const record=()=>{
   if(completed)return;completed=true;
   const failed=res.statusCode>=400||!res.writableFinished;
   if(!mutation&&!sensitiveRead&&!(failed&&res.statusCode===403)) return;
   if(req.auditWritten&&!failed)return;
   const currentActor=actor(req),who=currentActor.user?currentActor:initialActor;
   const claimed=String(req.body?.username||req.body?.extension||'').slice(0,100);
   const route=req.route?.path||req.path;
   const operation=actionNames[route] || (route.includes('/retry')?'Criar nova tentativa da campanha':`${req.method==='GET'?'Consultar':'Executar ação em'} ${route}`);
   const event={...who,eventId:crypto.randomUUID(),requestId:req.auditRequestId,at:new Date().toISOString(),action:'request-action',label:operation,
    summary:operation,outcome:failed?(res.statusCode===403?'denied':'failed'):'success',httpStatus:res.statusCode,method:req.method,route,
    durationMs:Date.now()-started,claimedUser:who.user?'':claimed,sourceKind:'server',
    after:sanitize({params:req.params||{},input:req.body||{},filters:sensitiveRead?req.query:undefined,
      ...(req.file?{file:req.file.filename,fileSize:req.file.size}:{}),
      ...(result?.error?{error:res.statusCode<500?String(result.error).slice(0,300):'Falha interna'}:{})})};
   const task=Promise.resolve().then(()=>write(event)).catch(error=>onError('[audit] Falha ao persistir evento',error.message));
   pending.add(task);task.finally(()=>pending.delete(task));
  };
  res.once('finish',record);res.once('close',record);next();
 };
}
async function flushRequestAudit(){await Promise.allSettled([...pending]);}
module.exports={sanitize,protectedChanges,pauseReleaseDetails,createRequestAudit,flushRequestAudit};
