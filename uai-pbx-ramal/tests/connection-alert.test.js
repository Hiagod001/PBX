const test = require('node:test');
const assert = require('node:assert/strict');
const {create} = require('../src/connection-alert');

function fixture() {
  let pending = new Map(), counter = 0;
  const f = {events:[], busy:false, visible:null};
  f.alert = create({
    render: data => f.visible=data,
    notify: kind => f.events.push(kind),
    busy: () => f.busy,
    setTimer(fn,ms) { pending.set(++counter,{fn,ms}); return counter; },
    clearTimer: id => pending.delete(id)
  });
  f.tick = delay => {
    const entry = [...pending.entries()][0];
    assert.equal(entry[1].ms,delay);
    pending.delete(entry[0]); entry[1].fn();
  };
  f.pending = pending;
  return f;
}
test("login sem telefonia alerta mesmo com tentativas repetidas",()=>{
  const f=fixture();
  f.alert.status("connecting","709");
  f.alert.status("connecting","709");
  assert.equal(f.pending.size,1);
  f.tick(12000);
  assert.equal(f.visible.number,"709");
  f.tick(60000);
  assert.deepEqual(f.events,["offline","offline"]);
  f.alert.acknowledge();
  assert.ok(f.visible);
  assert.equal(f.pending.size,0);
  f.alert.status("online","709");
  assert.equal(f.visible,null);
});
test("queda breve e saída voluntária não disparam alertas",()=>{
  const f=fixture();
  f.alert.status("online","709"); f.alert.status("offline","709");
  f.alert.status("online","709"); f.alert.status("connecting","709");
  f.alert.status("offline",null);
  assert.deepEqual(f.events,[]);
  assert.equal(f.pending.size,0);
});
test("recusa é imediata e reconexão encerra lembretes",()=>{
  const f=fixture();
  f.alert.status("connecting","709");
  f.alert.alert("rejected","709"); f.alert.alert("rejected","709");
  assert.deepEqual(f.events,["rejected"]);
  f.alert.status("online","709");
  assert.equal(f.pending.size,0);
  f.alert.status("offline","709"); f.tick(4000);
  assert.deepEqual(f.events,["rejected",null,"offline"]);
});
test("alerta visual sem som durante chamada",()=>{
  const f=fixture(); f.busy=true;
  f.alert.status("online","709"); f.alert.status("offline","709"); f.tick(4000);
  assert.ok(f.visible); assert.deepEqual(f.events,[]);
  f.busy=false; f.tick(60000);
  assert.deepEqual(f.events,["offline"]);
});
test("acesso recusado e sessão expirada são sinalizados",()=>{
  for (const kind of ["login","expired","unavailable"]) {
    const f=fixture();
    f.alert.alert(kind,"709");
    assert.deepEqual(f.events,[kind]);
    f.alert.status("offline",null);
    assert.equal(f.visible,null);
  }
});
