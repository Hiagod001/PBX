const fs=require('node:fs/promises'),path=require('node:path');
const pattern=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function callFile(job, channel) {
 if(!pattern.test(job.id)||!/^\d{2,8}$/.test(job.extension)||!/^\d{10,11}$/.test(job.phone))throw Error('Solicitação de chamada inválida.');
 if (channel && !/^AudioSocket\/(?:\d{1,3}\.){3}\d{1,3}:\d{1,5}\/[a-f0-9-]{36}\/c\(slin\)$/.test(channel)) throw Error('Ponte de áudio inválida.');
 const destination = channel
   ? ['Application: Dial', 'Data: ' + channel + ',15']
   : [`Context: from-ready-${job.extension}`, `Extension: ${job.phone}`, 'Priority: 1'];
 return [`Channel: Local/${job.extension}@crm-callback/n`,'MaxRetries: 0','RetryTime: 60','WaitTime: 25',`CallerID: Campanhas <${job.extension}>`,...destination,`Account: crm-${job.id}`,`Setvar: __UAI_CRM_REQUEST=${job.id}`,'Archive: yes',''].join('\n');
}
function start({request,dispatch}) {
 let lastWarning=0;
 async function tick(){
  try {
   const {jobs}=await request('manual/claim',{});
   for(const job of jobs||[]) {
    let result;
    try{await dispatch(job);result={id:job.id,ok:true,message:`Atenda no ramal ${job.extension}. Em seguida, ligaremos para o cliente.`};}
    catch(e){result={id:job.id,ok:false,message:e.userMessage||'Não foi possível iniciar a chamada. Confira o ramal e tente novamente.'};}
    // Delivery acknowledgement may be retried by the user after checking the phone;
    // never originate twice when the HTTP acknowledgement is lost.
    await request('manual/result',result).catch(e=>console.error('[crm-manual] Confirmação pendente:',e.message));
   }
  }catch(e){if(Date.now()-lastWarning>60000){lastWarning=Date.now();console.error('[crm-manual] Consulta pendente:',e.message);}}
  finally{setTimeout(tick,2000).unref();}
 }void tick();
}
async function writeCall(job,root,channel){const file=path.join(root,`crm-${job.id}.call`);await fs.mkdir(root,{recursive:true});await fs.writeFile(file,callFile(job,channel),{flag:'wx',mode:0o640});return file;}
module.exports={callFile,writeCall,start};
