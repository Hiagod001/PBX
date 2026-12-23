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
  for (let second=0;second<65;second++) f.tick(1000);
  assert.deepEqual(f.events,["offline"]);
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
  f.busy=false; f.tick(1000);
  assert.deepEqual(f.events,["offline"]);
  f.busy=true; f.tick(1000);
  f.busy=false; f.tick(1000);
  assert.deepEqual(f.events,["offline",null,"offline"]);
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
test("fone selecionado repete o aviso até silenciar ou recuperar",async()=>{
  const vm=require("node:vm");
  const fs=require("node:fs");
  const {create}=require("../src/connection-alert");
  let audio;
  const button={};
  const banner={hidden:true, querySelector:()=>({})};
  const context={
    document:{querySelector:id=>id==="#connectionBanner"?banner:button,querySelectorAll:()=>[]},
    state:{},window:{pbxAPI:{stopTone:async()=>{},connectionAlert(){},assetUrl:async()=>"tone.wav"}},
    localStorage:{getItem:()=>"headset"},Audio:class{
      constructor(){audio=this;}
      async setSinkId(id){this.id=id;}
      play(){this.playing=true;}
      pause(){this.playing=false;}
    },sipLog(){},clearInterval,clearTimeout,ConnectionAlert:{create},Date
  };
  const alert=vm.runInNewContext(fs.readFileSync(require.resolve("../src/alert-ui.js"),"utf8")+"\nconnectionAlert",context);
  try {
    for (const action of ["silence","online"]) {
      alert.alert("rejected","777");
      await new Promise(resolve=>setImmediate(resolve));
      assert.equal(audio.id,"headset");
      assert.equal(audio.loop,true);
      assert.equal(audio.playing,true);
      if(action==="silence")button.onclick();
      else alert.status("online","777");
      assert.equal(audio.playing,false);
      assert.equal(banner.hidden,action==="online");
      alert.status("online","777");
    }
  } finally {alert.status("online","777");}
});
