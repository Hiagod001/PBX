const { test } = require("node:test");
const assert = require("node:assert/strict");
const report = require("../server")._test;

test("multiple queues count a call once, including repeated visits, other filters and no-queue groups", () => {
  const calls = [{queue:"85",queueHistory:["15","85","15"],status:"answered"},
    {queue:"15",status:"busy"}, {queue:"20"}, {noQueueKey:"other"}];
  const filter = (queue, status) => report.applyReportFilters(calls,report.parseReportFilters({queue,status}));
  assert.deepEqual(filter("15,85,15"), calls.slice(0,2));
  assert.deepEqual(filter(["85","15"],"answered"), [calls[0]]);
  assert.deepEqual(filter("85,__none__"), [calls[0],calls[3]]);
  assert.deepEqual(filter("__any__"), calls.slice(0,3));
  assert.deepEqual(filter(""),calls);
  assert.deepEqual(filter("missing"),[]);
});

test("staff union preserves active-only filter and does not repeat shared members", () => {
  const config = {extensions:["1","2","3","4","5"].map(number => ({number,active:number !== "4"})),
    queues:[{id:"A",members:["1","2"]},{id:"B",members:["2","3","4"]}]};
  const numbers = queue => report.configForStaffReport(config,{all:true},{extensionState:"active",queue}).extensions.map(e => e.number);
  assert.deepEqual(numbers("A,B"), ["1","2","3"]);
  assert.deepEqual(numbers("A,__none__"), ["1","2","5"]);
});

test("indexed recording matches preserve original priority, embedded IDs, date matches and legacy IDs", () => {
  const files = ["20261218-1120-777.wav","x91790000000.4.wav","legacy.wav"].map(name=>({name,path:"/"+name,extension:".wav"}));
  const find = call => report.attachRecordingState(call,files).recordingPath;
  assert.equal(find({startedAt:"2026-12-18 11:20:00",extension:"777",uniqueId:"1790000000.4"}),files[0].path);
  assert.equal(find({uniqueId:"1790000000.4"}),files[1].path);
  assert.equal(find({uniqueId:"legacy"}),files[2].path);
  assert.equal(find({recordingFile:"/old/legacy.wav"}),files[2].path);
  assert.equal(find({uniqueId:"1790000000.7"}),"");
});

test("sorting the read-only page preserves snapshot order and stable ties", () => {
  const calls = ["2026-12-01","2026-12-02","2026-12-02"].map((startedAt,i)=>Object.freeze({startedAt,i}));
  assert.deepEqual(report.sortReportCalls(Object.freeze(calls)).map(c=>c.i), [1,2,0]);
});
