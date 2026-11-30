const {test}=require('node:test');
const assert=require('node:assert/strict');
const {describe}=require('../public/audit-presentation');
function event(field,before,after){return {action:'config-update',changes:[{field,before,after}]};}
test('queue change identifies the correct queue and only the changed member',()=>{
 const before=[{id:'12',name:'Comercial',number:'12',members:['701','863']},{id:'11',name:'Suporte',members:['777']}];
 const after=structuredClone(before);after[0].members=['701'];
 const d=describe(event('queues',before,after));assert.equal(d.rows.length,1);
 assert.equal(d.rows[0].location,'Filas → Comercial (12)');assert.equal(d.rows[0].field,'Atendentes removidos');
 assert.equal(d.rows[0].before,'Ramal 863');assert(!JSON.stringify(d).includes('777'));
});
test('matches resources by identity rather than array index and translates settings',()=>{
 const a=[{id:'11',name:'Suporte',strategy:'ringall',timeout:20},{id:'12',name:'Comercial',timeout:20}];
 const b=[a[1],{...a[0],strategy:'rrmemory',timeout:30}];const d=describe(event('queues',a,b));
 assert.equal(d.rows.length,2);assert.equal(d.rows[0].after,'Rodízio com memória');assert.equal(d.rows[1].after,'30 segundos');
});
test('new and deleted registrations have names; no unchanged arrays or credentials are dumped',()=>{
 const e={number:'863',name:'Jesse',secret:'never-show'};
 const added=describe(event('extensions',[],[e]));assert.equal(added.rows[0].location,'Ramais → Ramal 863 — Jesse');
 assert.equal(added.rows[0].after,'Criado');assert(!JSON.stringify(added).includes('never-show'));
 assert.equal(describe(event('extensions',[e],[])).rows[0].after,'Excluído');
 const secret=describe(event('extensions',[e],[{...e,secret:'another-secret'}]));assert.equal(secret.rows[0].after,'Valor protegido');
});
test('nested user permissions use menu labels and yes/no instead of JSON',()=>{
 const a=[{username:'jesse',permissions:{menus:{trunk:false,status:false}}}];
 const b=[{username:'jesse',permissions:{menus:{trunk:true,status:true}}}];
 const d=describe({action:'users-update',changes:[{field:'users',before:a,after:b}]});
 assert.equal(d.rows[0].field,'Troncos');assert.equal(d.rows[0].before,'Não');assert.equal(d.rows[0].after,'Sim');
 assert.equal(d.rows[1].field,'Monitor de Filas');
});
test('legacy snapshots work and more than eight actual changes remain available',()=>{
 const d=describe({action:'config-update',before:{queues:[{id:'11',name:'Suporte',timeout:20}]},after:{queues:[{id:'11',name:'Suporte',timeout:40}]}});
 assert.equal(d.rows[0].after,'40 segundos');
 assert.equal(describe(event('extensions',[],Array.from({length:12},(_,n)=>({number:String(700+n),name:'Teste'})))).rows.length,12);
});
test('membership ordering and protected-value events are handled without mutation',()=>{
 const e=event('queues',[{id:'11',members:['701','702']}],[{id:'11',members:['702','701']}]);
 const original=JSON.stringify(e);assert.match(describe(e).rows[0].field,/ordem/);assert.equal(JSON.stringify(e),original);
 assert.equal(describe({action:'config-update',changes:[{field:'secret',before:'abc',after:'def'}]}).rows[0].after,'Valor protegido');
});
