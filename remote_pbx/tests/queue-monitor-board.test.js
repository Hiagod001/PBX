const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const app = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
const board = fs.readFileSync(require.resolve("../public/queue-monitor.js"), "utf8");
function setup(user, grants = {}) {
  const queues = [
    { id: "support", name: "Suporte", agents: [{ number: "201", statusTone: "busy", channel: "PJSIP/201-cc" }, { number: "202", statusTone: "available" }] },
    { id: "sales", name: "Comercial", agents: [{ number: "201", statusTone: "busy" }, { number: "203", statusTone: "paused", pauseExpired: true }] }
  ];
  const calls = [{ queue: "support", channel: "PJSIP/trunk-abc", callerId: "1234", position: 1 }];
  const state = { user, config: { queues }, monitorCompact: { fields: {}, statuses: {}, hiddenQueues: [] },
    pbxStatus: { checkedAt: new Date().toISOString(), extensions: [
      { number: "201", registered: true, department: "N1" }, { number: "202", registered: true },
      { number: "203", registered: true, paused: true, pauseExpired: true }, { number: "204", paused: true }
    ], ...grants } };
  const ctx = vm.createContext({ state, canAccessTab: key => user.role === "admin" || !!user.permissions?.menus?.[key],
    document: { addEventListener() {} }, escapeHtml: x => String(x).replaceAll("&","&amp;").replaceAll('"',"&quot;").replaceAll("<","&lt;"),
    formatSeconds: String, performance: { now: () => 0 }, queues, calls });
  for (const [start, end] of [["function allowedMonitorSpyModes(", "function attachRemoteAudio("],
    ["function monitorStatusTone(", "function updateMonitorPauseCountdowns("], ["const queueBoardStates", "const monitorSettings ="],
    ["function queueSearchKey(", "function filterMonitorChoices("], ["function renderWaitingCalls(", "const agentPauseDialog ="]]) {
    vm.runInContext(app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start))), ctx);
  }
  vm.runInContext(board, ctx);
  return { state, render: () => vm.runInContext('QueueMonitor.render(queues, calls, {}, "", "Registered")', ctx) };
}
test("queue monitor renders each extension once and sends native channel, queue and pause identifiers", () => {
  const h = setup({ role: "admin" }, { pauseTargets: ["202"], resumeTargets: { "203": "pause-actual", "204": "no-queue" }, captureQueues: ["support"] });
  const html = h.render();
  assert.equal((html.match(/aria-label="Ramal 201"/g) || []).length, 1);
  assert.match(html, /Ramal 201 · Suporte · Comercial/);
  assert.match(html, /data-monitor-spy="201"/);
  assert.match(html, /data-transfer-waiting="PJSIP\/trunk-abc" data-queue="support"/);
  assert.match(html, /data-pause-agent="202"\s+data-pause-id=""/);
  assert.match(html, /data-pause-agent="203"\s+data-pause-id="pause-actual"/);
  assert.match(html, /data-pause-agent="204" data-pause-id="no-queue"/);
  assert.match(html, /qm-expired/);
  h.state.monitorCompact.hiddenQueues = ["support"];
  assert.doesNotMatch(h.render(), /data-transfer-waiting=|aria-label="Ramal 202"/);
});
test("viewer has no intervention controls and legacy listen-only scope is respected", () => {
  const user = { role: "supervisor", permissions: { menus: { status: true } }, allowedExtensions: ["202"] };
  const h = setup(user);
  const denied = /data-monitor-spy=|data-transfer-waiting=|data-pause-agent=/;
  assert.doesNotMatch(h.render(), denied);
  user.permissions.menus.audios = true;
  assert.doesNotMatch(h.render(), denied);
  user.departments = ["N1"];
  assert.match(h.render(), /data-monitor-spy="201"/);
  user.departments = [];
  user.permissions.interveneCalls = true;
  assert.match(h.render(), /data-monitor-spy="201"/);
  assert.doesNotMatch(h.render(), /data-transfer-waiting=|data-pause-agent=/);
});
