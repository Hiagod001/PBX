"use strict";
const fs = require("node:fs");
const { filters } = require("./audit-query");
const since = "2026-12-18";
const SQL = `
WITH changes AS (
 SELECT extension_number AS num, event_at AS at, registered,
   lag(registered) OVER (PARTITION BY extension_number ORDER BY event_at,id) AS previous
 FROM pbx_presence_events
 WHERE ($1::text='' OR extension_number=$1) AND event_at < $3
), events AS (
 SELECT at,num,CASE WHEN registered THEN 'online' ELSE 'offline' END AS kind, '' AS ip
 FROM changes WHERE registered IS DISTINCT FROM previous AND at >= $2
 UNION ALL
 SELECT accessed_at, CASE WHEN payload->>'outcome'='success' THEN username
      ELSE coalesce(nullif(payload#>>'{after,input,extension}',''),payload->>'claimedUser') END,
 CASE WHEN payload->>'outcome'<>'success' THEN 'failed'
      WHEN payload->>'route'='/api/extensions/logout' THEN 'logout'
      ELSE 'login' END,ip_address::text
 FROM pbx_recording_audit
 WHERE accessed_at >= $2 AND accessed_at < $3
 AND payload->>'route' IN ('/api/extensions/login','/api/extensions/logout')
 AND coalesce(payload#>>'{after,input,intent}','') <> 'verify'
 AND (payload->>'route'='/api/extensions/login' OR payload->>'outcome'='success')
)
SELECT at,trim(num) AS num,kind,ip,count(*) OVER() AS total FROM events
WHERE ($1='' OR trim(num)=$1) AND ($4::text='' OR kind=$4)
ORDER BY at DESC, num,kind,ip LIMIT $5 OFFSET $6
`;

// SuccessfulAuth may also be a renewal. Keep one daily summary, separate
// from contact transitions. Consume only complete lines and never return raw logs.
let snapshot, reading;
function addAuth(days,line) {
  if (!line.includes('SecurityEvent="SuccessfulAuth"')) return;
  const num = line.match(/AccountID="(?:web-)?(\d{2,8})"/)?.[1];
  const at = line.match(/EventTV="([^"]+)"/)?.[1];
  if (!num || !at || !Number.isFinite(Date.parse(at))) return;
  const day = new Date(Date.parse(at)-10800000).toISOString().slice(0,10);
  if (day < since) return;
  const key = day + ":" + num;
  const entry = days.get(key) || {day,num,at,last:at,kind:"sip",count:0};
  entry.count++;
  entry.last = at;
  days.set(key,entry);
}
async function refresh() {
  const file = process.env.ASTERISK_SECURITY_LOG || "/var/log/asterisk/security.log";
  const stat = await fs.promises.stat(file);
  const old = snapshot?.ino === stat.ino && snapshot.offset <= stat.size ? snapshot : null;
  const start = old?.offset || 0;
  if (old && start === stat.size) return old.days;
  const days = new Map(Array.from(old?.days || [], ([k,v])=>[k,{...v}]));
  let rest = old?.rest || "";
  if (stat.size > start) {
    for await (const part of fs.createReadStream(file,{start,end:stat.size-1,encoding:"latin1"})) {
      const lines = (rest + part).split("\n");
      rest = lines.pop().slice(-16384);
      for (const line of lines) addAuth(days,line);
    }
  }
  snapshot = {days,rest,offset:stat.size,ino:stat.ino};
  return days;
}
async function history(input, db = require("./db")) {
  const f = filters(input);
  const start = f.dateStart && f.dateStart > since ? f.dateStart : since;
  const end = f.dateEnd || "9999-12-30";
  const user = f.user.trim();
  const kind = ["login","logout","online","offline","failed","sip"].includes(input.kind) ? input.kind : "";
  const events = [];
  let warning = "";
  if (kind === "sip") {
    reading ||= refresh().finally(()=>{reading=null;});
    const days = await reading;
    for (const row of days.values()) {
      if ((!user || row.num === user) && row.day >= start && row.day <= end) events.push(row);
    }
    events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at) || a.num.localeCompare(b.num));
    warning = "Primeira e última autenticação SIP por dia no arquivo disponível. Inclui renovações. A ausência de evento não comprova que o ramal ficou desligado.";
  } else {
    const from = start+"T00:00:00-03:00";
    const until = new Date(Date.parse(end+"T00:00:00-03:00")+86400000).toISOString();
    const result = await db.query(SQL,[user,from,until,kind,f.pageSize,(f.page-1)*f.pageSize]);
    if (!result) throw new Error("Histórico indisponível");
    if (!result.rows.length && f.page > 1) return history({...input,page:1},db);
    const total = Number(result.rows[0]?.total || 0);
    return {events:result.rows.map(({at,num,kind,ip})=>({at,num,kind,ip})),
      meta:{total,page:f.page,pages:Math.max(1,Math.ceil(total/f.pageSize))}};
  }
  const pages = Math.max(1,Math.ceil(events.length/f.pageSize));
  const page = Math.min(f.page,pages);
  return {events:events.slice((page-1)*f.pageSize,page*f.pageSize),meta:{total:events.length,page,pages,warning}};
}
module.exports = { history, addAuth };
