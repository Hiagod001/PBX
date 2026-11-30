const groupSql = `CASE WHEN action IN ('listen','download') THEN 'recordings' WHEN action LIKE 'monitor-%' THEN 'monitoring' WHEN action LIKE '%config%' OR action LIKE '%users%' OR action LIKE '%ivr-audio%' OR action LIKE 'dialer-%' OR action='pause-limits' THEN 'configuration' ELSE 'other' END`;
function filters(input={}) {
 const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&!isNaN(Date.parse(v))?v:'';
 return {page:Math.min(1000000,Math.max(1,Math.floor(Number(input.page)||1))),pageSize:Math.min(100,Math.max(10,Math.floor(Number(input.pageSize)||20))),
 user:String(input.user||'').slice(0,120),q:String(input.q||'').slice(0,200),group:['recordings','monitoring','configuration','other'].includes(input.group)?input.group:'',dateStart:day(input.dateStart),dateEnd:day(input.dateEnd)};
}
function where(f) {
 const params=[],conditions=["action <> 'ui-activity'", "NOT (action = 'request-action' AND COALESCE(payload->>'route','') = '/api/audit/activity')"];const add=(sql,v)=>{params.push(v);conditions.push(sql.replace('?',`$${params.length}`));};
 if(f.user)add('username = ?',f.user);
 if(f.group)add(`(${groupSql}) = ?`,f.group);
 if(f.dateStart)add("accessed_at >= (?::date::timestamp AT TIME ZONE 'America/Sao_Paulo')",f.dateStart);
 if(f.dateEnd)add("accessed_at < ((?::date + 1)::timestamp AT TIME ZONE 'America/Sao_Paulo')",f.dateEnd);
 if(f.q)add("strpos(lower(payload::text || ' ' || username || ' ' || action || ' ' || uniqueid), lower(?)) > 0",f.q);
 return {sql:conditions.length?' WHERE '+conditions.join(' AND '):'',params};
}
function group(e){const a=e.action||'';return ['listen','download'].includes(a)?'recordings':a.startsWith('monitor-')?'monitoring':/config|users|ivr-audio/.test(a)||a.startsWith('dialer-')||a==='pause-limits'?'configuration':'other';}
function matches(e,f) {
 if(e.action==='ui-activity'||(e.action==='request-action'&&e.route==='/api/audit/activity'))return false;
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(e.accessedAt||e.at||0));
 return (!f.user||e.user===f.user)&&(!f.group||group(e)===f.group)&&(!f.dateStart||day>=f.dateStart)&&(!f.dateEnd||day<=f.dateEnd)&&(!f.q||JSON.stringify(e).toLowerCase().includes(f.q.toLowerCase()));
}
module.exports={filters,where,matches};
