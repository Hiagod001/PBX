const test=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const trail=require('../src/audit-trail'),query=require('../src/audit-query'),presentation=require('../public/audit-presentation');
const actor=req=>({user:req.session?.user?.username||'',role:req.session?.user?.role||'',ip:'127.0.0.1'});
async function request({method='POST',path='/api/new-feature',body={},status=200,session={user:{username:'gestor',role:'user'}},written=false,logout=false}={}) {
 const events=[],req={method,path,body,session,params:{id:'abc'},query:{},route:{path}},res=Object.assign(new EventEmitter(),{statusCode:status,writableFinished:true,json(body){return body;}});
 trail.createRequestAudit({write:async e=>events.push(e),actor})(req,res,()=>{});
 if(logout)delete req.session;if(written)req.auditWritten=true;
 res.json(status>=400?{error:'Sem permissão'}:{ok:true});res.emit('finish');res.emit('close');await trail.flushRequestAudit();return events;
}
test('every mutating method is covered, failed and denied actions remain distinguishable',async()=>{
 for(const method of ['POST','PUT','PATCH','DELETE']){const [e]=await request({method});assert.equal(e.user,'gestor');assert.equal(e.outcome,'success');assert.equal(e.method,method);}
 assert.equal((await request({status:403}))[0].outcome,'denied');assert.equal((await request({status:500}))[0].outcome,'failed');
 assert.equal((await request({written:true})).length,0);assert.equal((await request({written:true,status:500})).length,1);
 assert.equal((await request({logout:true}))[0].user,'gestor');assert.equal((await request({method:'GET',path:'/api/pbx-status'})).length,0);
 assert.equal((await request({method:'GET',path:'/api/pbx/reports/export/pdf'})).length,1);
});
test('login attempts are not attributed to a verified identity; all credential values are masked',async()=>{
 const body={username:'claimed',password:'Secret123',nested:{sipPassword:'secret',cookie:'session',token:'token',number:'201'}};
 const [e]=await request({path:'/api/login',status:401,session:{},body});assert.equal(e.user,'');assert.equal(e.claimedUser,'claimed');
 const json=JSON.stringify(e);for(const secret of ['Secret123','session','"token":"token"','"sipPassword":"secret"'])assert(!json.includes(secret));assert.equal(e.after.input.nested.number,'201');
});
test('expired release records the effective limit, total pause and precise overdue seconds',()=>{
 const d=trail.pauseReleaseDetails({paused:true,pauseId:'p1',reason:'Cafezinho',startedAt:'2026-11-30T12:00:00Z',deadline:'2026-11-30T12:15:00Z'},'2026-11-30T12:18:12Z');
 assert.equal(d.pauseLimitSeconds,900);assert.equal(d.pauseDurationSeconds,1092);assert.equal(d.overdueSeconds,192);
 const shown=presentation.describe({action:'monitor-resume-agent',target:'777',after:{...d,expiredPauseReleased:true}});
 assert.match(shown.summary,/3 min 12 s/);assert.match(shown.summary,/777/);
});
test('credential changes and single punctuation or layout changes remain visible without revealing secrets',()=>{
 const before={users:[{username:'a',passwordHash:'old'}]},after={users:[{username:'a',passwordHash:'new'}]};
 const changes=trail.protectedChanges(before,after);assert.equal(changes.length,1);assert(!JSON.stringify(changes).includes('"old"'));assert(!JSON.stringify(changes).includes('"new"'));
 assert.equal(presentation.describe({before:{description:'Olá'},after:{description:'Olá,'}}).rows.length,1);
 assert.equal(presentation.describe({before:{flowLayout:{x:1}},after:{flowLayout:{x:2}}}).rows[0].after,'2');
});
test('audit filters are parameterized and pagination is bounded',()=>{
 const f=query.filters({q:"x' OR true--",user:'a',page:3,pageSize:100000,dateStart:'2026-11-30'}),w=query.where(f);
 assert.equal(f.pageSize,100);assert(!w.sql.includes(f.q));assert(w.params.includes(f.q));assert.match(w.sql,/America\/Sao_Paulo/);
 assert(query.matches({user:'a',action:'listen',at:'2026-11-30T03:30:00Z'},{user:'a',group:'recordings',dateStart:'2026-11-30',dateEnd:'2026-11-30'}));
});

test('menu navigation, clicks and draft edits are ignored even from old browser tabs',async()=>{
 const events=await request({path:'/api/audit/activity',body:{entries:[{kind:'navigation',label:'Segurança',page:'/security'}]}});
 assert.deepEqual(events,[]);
 const f=query.filters({});
 assert.equal(query.matches({action:'ui-activity',at:new Date().toISOString()},f),false);
 assert.equal(query.matches({action:'request-action',route:'/api/audit/activity',at:new Date().toISOString()},f),false);
 assert.match(query.where(f).sql,/action <> 'ui-activity'/);
 for(const action of ['config-update','users-update','monitor-pause-agent','monitor-resume-agent','listen','download','dialer-campaign-create','ivr-audio-delete']) {
  assert.equal(query.matches({action,at:new Date().toISOString()},f),true,action);
 }
 for(const path of ['/api/config/apply','/api/extensions/action','/api/ivr-audios','/api/dialer/campaigns']) assert.equal((await request({path})).length,1,path);
});
