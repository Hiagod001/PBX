const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const source=fs.readFileSync(require.resolve('../server'),'utf8');
test('audio-free draft is saved but cannot be started; invalid audio is still rejected',async()=>{
 const routes={},data=[];const c={answerFlow:require('../public/dialer-answer-flow'),app:{post:(p,...h)=>routes[p]=h.at(-1)},requireAuth(){},requireAdmin(){},getConfig:async()=>({}),listIvrAudios:async()=>[{playback:'custom/valid'}],safeDialerText:v=>v,normalizeDialerCampaign:b=>({...b,id:'draft',status:'draft',transport:'sip',trunkIds:['main'],numbers:[{number:'34991708282'}]}),dialerDestinationExists:()=>true,publicDialerCampaign:x=>x,dialerAuditSnapshot:x=>x,writeSystemAuditEvent:async()=>{},readDialerCampaigns:async()=>data,updateDialerCampaigns:async f=>{const next=await f(data);data.splice(0,data.length,...next)},dialerTrunkHealth:async()=>({main:'registered'})};
 vm.runInNewContext(source.slice(source.indexOf('app.post("/api/dialer/campaigns",'),source.indexOf('app.post("/api/dialer/campaigns/:id/pause"')),c);
 const res={json(){},status(){return this}};
 await routes['/api/dialer/campaigns']({body:{name:'Draft',audio:''}},res);assert.equal(data[0].status,'draft');assert.equal(data[0].audio,'');
 await assert.rejects(routes['/api/dialer/campaigns/:id/start']({params:{id:'draft'}},res),/Audio/);assert.equal(data[0].status,'draft');
 await assert.rejects(routes['/api/dialer/campaigns']({body:{audio:'missing'}},res),/audio valido/);assert.equal(data.length,1);
});
