const test=require("node:test"), assert=require("node:assert/strict"), vm=require("node:vm"), fs=require("node:fs");
const {normalizeDialerCampaign}=require("../server")._test;
const answerFlow=require("../public/dialer-answer-flow");
const base={id:"round-test", name:"Round", transport:"whatsapp",answerMode:"audio_end",audio:"custom/test",trunkIds:["whatsapp-553400000000"],numbers:["3400000001","3400000002"]};
test("round setting survives normalizing a paused campaign; invalid or fractional values are rejected",()=>{
  const original=normalizeDialerCampaign(base);
  original.status="paused";
  const saved=normalizeDialerCampaign({maxConcurrent:"5"},original);
  assert.equal(saved.status,"paused"); assert.equal(saved.maxConcurrent,5);
  assert.equal(normalizeDialerCampaign({},saved).maxConcurrent,5);
  for(const maxConcurrent of [0,6,1.5,"bad"]) assert.throws(()=>normalizeDialerCampaign({maxConcurrent},saved),/1 a 5/);
  assert.equal(normalizeDialerCampaign({...base,transport:"sip",maxConcurrent:10}).maxConcurrent,10);
});
test("saving the round on a paused campaign keeps live attempts intact and refuses unrelated edits",async()=>{
  const original=normalizeDialerCampaign(base);
  original.status="paused";Object.assign(original.numbers[0],{status:"queued",attempts:1,waCallId:"outstanding",waDispatchState:"sent"});
  let rows=[original], handler, audits=0;
  const ctx={app:{post:(_path,...args)=>handler=args.at(-1)},requireAuth(){},requireAdmin(){},getConfig:async()=>({}),listIvrAudios:async()=>[],safeDialerText:v=>v,normalizeDialerCampaign,answerFlow,readDialerCampaigns:async()=>rows, updateDialerCampaigns:async f=>{rows=await f(rows)},writeSystemAuditEvent:async()=>{audits++},dialerAuditSnapshot:x=>x,publicDialerCampaign:x=>x};
  const code=fs.readFileSync(require.resolve("../server"),"utf8");
  vm.runInNewContext(code.slice(code.indexOf('app.post("/api/dialer/campaigns",'),code.indexOf('app.post("/api/dialer/campaigns/:id/start"')),ctx);
  const save=body=>handler({body:{id:original.id,...body}},{json(){}});
  await save({maxConcurrent:"4"});assert.equal(rows[0].maxConcurrent,4);assert.equal(rows[0].numbers,original.numbers);assert.equal(rows[0].status,"paused");
  await assert.rejects(save({maxConcurrent:"2",name:"Changed"}),/outros campos/);
  assert.equal(audits,1);assert.equal(rows[0].maxConcurrent,4);
});
