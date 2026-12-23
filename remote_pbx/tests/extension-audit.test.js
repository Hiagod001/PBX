const test=require("node:test");
const assert=require("node:assert/strict");
const {history,addAuth}=require("../src/extension-audit");
test("autenticações SIP agrupadas por dia, sem duplicar logins ou incluir troncos",()=>{
  const days=new Map();
  for(const [day,num,kind] of [[17,"709"],[18,"web-709"],[18,"709"],[19,"trunk-2"],[19,"709","ChallengeSent"],[20,"710"]]){
    addAuth(days,`SecurityEvent="${kind||"SuccessfulAuth"}",EventTV="2026-12-${day}T11:00:01.111-0300",AccountID="${num}"`);
  }
  assert.equal(days.size,2);
  assert.equal(days.get("2026-12-18:709").count,2);
});
test("filtro exato, período de Brasília, página e projeção segura",async()=>{
 const r=await history({user:"709",dateStart:"2026-12-19",dateEnd:"2026-12-20",kind:"login",page:2,pageSize:10},{
   query:async(sql,args)=>{
     assert.deepEqual(args,["709","2026-12-19T00:00:00-03:00","2026-12-21T03:00:00.000Z","login",10,10]);
     return {rows:[{num:"709",kind:"login",total:"23",payload:"private"}]};
   }
 });
 assert.equal(r.meta.pages,3);
 assert.equal(r.meta.page,2);
 assert.ok(!("payload" in r.events[0]));
});
test("limita ao dia 18 e exclui validações de senha",async()=>{
 await history({dateStart:"2026-01-01"},{query:async(sql,args)=>{
   assert.equal(args[1],"2026-12-18T00:00:00-03:00");
   assert.match(sql,/<> 'verify'/);
   return {rows:[]};
 }});
});
