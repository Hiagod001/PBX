const {test}=require("node:test");
const assert=require("node:assert/strict");
const {transferTargets}=require("../src/transfer-targets");
test("transfer list excludes own extension and queues with only busy, paused or CRM agents",()=>{
  const config={extensions:["701","702","703","704"].map(number=>({number,name:number})),queues:[
    {id:"support",members:["701","702","702"],number:"11"},
    {id:"busy",members:["703"]},{id:"own",members:["701"]},{id:"offline",members:["704"]}
  ]};
  const status={extensions:[
    {number:"701",captureReady:true,registered:true},
    {number:"702",captureReady:true,registered:true},
    {number:"703",captureReady:false,registered:true},
    {number:"704",captureReady:false,registered:false}
  ]};
  const list=transferTargets(config,status,"701");
  assert.deepEqual(list.queues,[{number:"11",name:"support",availableCount:1}]);
  assert.equal(list.extensions.length,3);
  assert.equal(list.extensions[0].available,true);
  assert.equal(list.extensions[1].available,false);
  assert.equal(list.extensions[2].status,"Offline");
  assert.equal(transferTargets(config,{extensions:[]},"701").queues.length,0);
});
