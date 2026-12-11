const { test } = require("node:test");
const assert = require("node:assert/strict");
const { defaultConfig } = require("../src/store");
const { renderPjsip, renderQueues, renderExtensions } = require("../src/asterisk");
const { transferTargets } = require("../src/transfer-targets");
const { operationalConfig } = require("../src/extension-activity");
const { _test: report } = require("../server");

test("an inactive extension keeps its queue configuration and can be restored", () => {
  const config = structuredClone(defaultConfig);
  const agent = config.extensions[0];
  agent.active = false;
  config.queues[0].members = [agent.number];
  config.ringGroups[0].members = [agent.number];
  const runtime = operationalConfig(config);
  assert.equal(runtime.extensions.some(e => e.number === agent.number), false);
  assert.deepEqual(runtime.queues[0].members, []);
  assert.deepEqual(runtime.ringGroups[0].members, []);
  assert.deepEqual(config.queues[0].members, [agent.number]);
  assert.ok(!renderPjsip(config).includes("[web-" + agent.number + "]"));
  assert.ok(!renderQueues(config).includes("Local/" + agent.number + "@queue-member"));
  assert.ok(renderExtensions(config).includes("exten => " + agent.number + ",1,Hangup(20)"));
  const targets = transferTargets(config, {extensions:[{number:agent.number,captureReady:true}]}, "9999");
  assert.ok(!targets.extensions.some(e => e.number === agent.number));
  assert.ok(!targets.queues.length);
  agent.active = true;
  assert.ok(renderPjsip(config).includes("[web-" + agent.number + "]"));
  assert.ok(renderQueues(config).includes("Local/" + agent.number + "@queue-member"));
});

test("queue drilldown and queue counts agree even across repeated visits and overflow", () => {
  const calls = [{queue:"85",queueHistory:["15","overflow-85","85","15"],overflowQueue:"overflow-85",status:"answered",type:"inbound"},
    {status:"no_answer",type:"inbound"}];
  for (const group of report.reportQueueSummary(calls)) {
    assert.equal(group.total, 1);
    assert.equal(report.applyReportFilters(calls,report.parseReportFilters({queue:group.key})).length, group.total);
  }
  assert.deepEqual(report.reportQueueSummary(calls).map(group => group.key).sort(),["15","85","__unknown__"].sort());
  const config = {extensions:[{number:"10"},{number:"11",active:false},{number:"12"}],queues:[{id:"A",members:["10","11"]}]};
  assert.deepEqual(report.configForStaffReport(config,{all:true},{extensionState:"active",queue:"A"}).extensions.map(e=>e.number), ["10"]);
  assert.deepEqual(report.configForStaffReport(config,{all:true},{extensionState:"all",queue:"A"}).extensions.map(e=>e.number), ["10","11"]);
});
