'use strict';
const fs = require('node:fs/promises'), path = require('node:path');

// Persisted archive index is optional. The report never scans the spool.
// For new calls the lead keeps the IDs of previous attempts (at most five).
async function loadArchiveIndex(file) {
  try {
    const {version, attempts} = JSON.parse(await fs.readFile(file,'utf8'));
    if (version!==1 || !Array.isArray(attempts)) throw Error('Índice de campanhas inválido.');
    return new Map(attempts.map(([id, campaign, kind, destination])=>[id,{campaign,kind,destination}]));
  } catch(e) { if(e.code==='ENOENT')return new Map(); throw e; }
}
function parseArchive(id,text) {
  if(!/^dlr-[a-f0-9]{24}$/.test(id))return null;
  const lines=text.split(/\r?\n/);
  if (!lines.includes('Account: '+id)) return null;
  const get=k=>lines.find(l=>l.startsWith('Setvar: '+k+'='))?.slice(9+k.length) || '';
  const c=get('DIALER_CAMPAIGN_ID'),kind=get('DIALER_DEST_TYPE'),dest=get('DIALER_DESTINATION');
  return /^[\w.-]{1,50}$/.test(c) && ['queue','extension'].includes(kind) && /^[\w.-]{1,40}$/.test(dest) ? [id,c,kind,dest] : null;
}
async function buildIndex(dir, out) {
  const rows=[];
  for await(const entry of await fs.opendir(dir)) {
    if (!entry.isFile() || !/^dlr-[a-f0-9]{24}\.call$/.test(entry.name))continue;
    let content;
    try {content=await fs.readFile(path.join(dir,entry.name),'utf8');} catch(e){if(e.code==='ENOENT')continue;throw e;}
    const row=parseArchive(entry.name.slice(0,-5),content);
    if(row)rows.push(row);
  }
  const temp=out+'.'+process.pid+'.tmp';await fs.writeFile(temp,JSON.stringify({version:1,attempts:rows}),{mode:0o600,flag:'wx'});
  await fs.rename(temp,out);return rows.length;
}
module.exports={loadArchiveIndex,parseArchive,buildIndex};
if (require.main===module) buildIndex(process.env.ASTERISK_DIALER_ARCHIVE_DIR||'/var/spool/asterisk/outgoing_done',
  path.join(__dirname,'../data/report-dialer-index.json')).then(n=>console.log(n+' tentativas indexadas.')).catch(e=>{console.error(e.message);process.exitCode=1;});
