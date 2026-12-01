const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
function harness(api) {
  const control = {disabled:false};
  const c = {api, state:{users:[{username:'admin'},{username:'remove'}]},
    pages:{users:{querySelectorAll:()=>[control],setAttribute(){},removeAttribute(){}}},
    collectUsersFromDom:()=>c.state.users,renderUsers(){},iconRefresh(){},setMessage(){}};
  vm.createContext(c);
  vm.runInContext(source.slice(source.indexOf('let usersRequestVersion ='),source.indexOf('let auditRequestVersion=')),c);
  return {...c,control};
}
test('deletion waits for persistence and rejects duplicate saves while pending',async()=>{
  let resolve,calls=0;
  const h=harness(async(_url,options)=>{calls++;assert(!JSON.parse(options.body).users.some(u=>u.username==='remove'));return new Promise(r=>resolve=r)});
  const request=h.saveUsers([{username:'admin'}]);
  assert.equal(h.state.users.length,2);assert.equal(h.control.disabled,true);
  await h.saveUsers([{username:'admin'}]);assert.equal(calls,1);
  resolve({users:[{username:'admin'}]});await request;
  assert.equal(h.state.users.length,1);assert.equal(h.control.disabled,false);
});
test('failed persistence keeps the account and restores controls',async()=>{
  const h=harness(async()=>{throw new Error('Save failed')});
  await assert.rejects(h.saveUsers([{username:'admin'}]),/Save failed/);
  assert.equal(h.state.users.length,2);assert.equal(h.control.disabled,false);
});
test('a list request started before deletion cannot resurrect the account',async()=>{
  let resolve;
  const h=harness(async(_url,options)=>options?{users:[{username:'admin'}]}:new Promise(r=>resolve=r));
  const old=h.loadUsers();await h.saveUsers([{username:'admin'}]);
  resolve({users:[{username:'admin'},{username:'remove'}]});await old;
  assert.equal(h.state.users.length,1);
});
