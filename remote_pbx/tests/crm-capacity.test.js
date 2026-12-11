const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("fixed queue dialing follows the round limit and adaptive dialing follows free agents", async () => {
  const code = fs.readFileSync(path.join(__dirname,"../server.js"),"utf8");
  const busy = new Set(["777"]);
  const crmDialer = {availabilityFresh: () => true, busyExtensions: () => busy};
  const members = ["777","778"];
  const readPbxStatus = async () => ({
    extensions: members.map(number => ({number, captureReady:true})),
    queues: [{id:"support", agents:members.map(number => ({number, registered:true, status:"available"}))}]
  });
  const capacity = vm.runInNewContext("(() => {" + code.slice(code.indexOf("async function dialerCapacity("),
    code.indexOf("async function tickDialerCampaigns(")).trim() + "; return dialerCapacity; })()",
    {readPbxStatus,crmDialer,answerFlow:require('../public/dialer-answer-flow'),...require('../src/dialer-capacity')});
  const config = {queues:[{id:"support",members}]};
  const campaign = {destinationType:"extension",destination:"777",maxConcurrent:5,numbers:[]};
  assert.equal(await capacity(config,campaign,[]),0);
  campaign.destinationType="queue";
  campaign.destination="support";
  assert.equal(await capacity(config,campaign,[]),5);
  campaign.perAgent=0;
  campaign.numbers=[{status:"queued"},{status:"queued"}];
  assert.equal(await capacity(config,campaign,[campaign]),3);
  campaign.numbers=Array.from({length:5},()=>({status:"queued"}));
  assert.equal(await capacity(config,campaign,[campaign]),0);
  campaign.numbers=[];
  busy.add("778");
  assert.equal(await capacity(config,campaign,[]),5);
  busy.delete("778");
  assert.equal(await capacity(config,campaign,[]),5);
  campaign.perAgent=2;
  assert.equal(await capacity(config,campaign,[]),2);
  assert.equal(await capacity(config,campaign,[{...campaign,numbers:[{status:"queued"}]}]),1);
  busy.add("778");
  assert.equal(await capacity(config,campaign,[]),0);
  busy.clear();
  assert.equal(await capacity(config,campaign,[]),4);
  crmDialer.availabilityFresh=()=>false;
  assert.equal(await capacity(config,campaign,[]),0);
  campaign.perAgent=0;
  assert.equal(await capacity(config,campaign,[]),5);
});
