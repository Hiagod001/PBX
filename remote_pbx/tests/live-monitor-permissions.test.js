const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { _test } = require("../server");

const source = fs.readFileSync(require.resolve("../server"), "utf8");
const frontend = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
const config = { extensions: [{ number: "201" }, { number: "202" }], queues: [] };
const user = (permissions = {}, role = "supervisor") => ({
  username: "supervisor",
  role,
  allowedExtensions: ["201"],
  departments: [],
  permissions: { menus: { status: true, audios: false }, ...permissions }
});

function harness(account) {
  const routes = {}, commands = [], audits = [];
  const context = {
    ..._test,
    app: {
      get: (url, ...handlers) => { routes[url] = handlers; },
      post: (url, ...handlers) => { routes[url] = handlers; }
    },
    requireAuth: (_req, _res, next) => next(),
    getConfig: async () => config,
    monitorSipSettings: () => ({ user: "test-monitor" }),
    readPbxStatus: async () => ({ activeChannels: [{ channel: "PJSIP/web-202-000000ab" }] }),
    runAsteriskControl: async (...args) => { commands.push(args); return "OK"; },
    writeSystemAuditEvent: async (...args) => audits.push(args),
    asteriskCommandFailed: () => false,
    monitorSpyOwner: null,
    process: { env: {} }
  };
  vm.runInNewContext(source.slice(source.indexOf('app.get("/api/monitor/sip"'), source.indexOf("async function applyAsteriskConfig(")), context);
  vm.runInNewContext(source.slice(source.indexOf('app.post("/api/pbx/monitor/action"'), source.indexOf('app.get("/api/pbx/recordings/:uniqueid/exists"')), context);
  return {
    commands, audits,
    async run(url, body = {}) {
      const req = { session: { user: account }, sessionID: "test-session", body };
      const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = JSON.parse(JSON.stringify(value)); return this; } };
      const handlers = [...routes[url]];
      const next = () => handlers.shift()?.(req, res, next);
      await next();
      return res;
    }
  };
}

test("intervention alone authorizes live SIP and all modes beyond the legacy scope", async () => {
  const account = user({ interveneCalls: true });
  assert.equal(_test.userReportScope({ session: { user: account } }, config).canListen, false);
  const h = harness(account);
  const sip = await h.run("/api/monitor/sip");
  assert.equal(sip.statusCode, 200);
  assert.deepEqual(sip.body.allowedModes, ["listen", "whisper", "barge"]);
  for (const mode of ["listen", "whisper", "barge"]) {
    const result = await h.run("/api/pbx/monitor/action", { action: "spy-browser", mode, target: "202", contact: "browser123" });
    assert.equal(result.statusCode, 200, JSON.stringify(result.body));
    assert.equal(h.commands.at(-1)[2].mode, mode);
    assert.equal(h.commands.at(-1)[2].targetEndpoint, "web-202-000000ab");
    assert.equal(h.audits.at(-1)[2].target, "202");
  }
  assert.equal((await h.run("/api/pbx/monitor/action", { action: "hangup-monitor-spy" })).statusCode, 200);
  assert.equal((await h.run("/api/pbx/monitor/action", { action: "spy", target: "202", listener: "201" })).statusCode, 200);
});

test("monitor access without a live grant is rejected before issuing commands", async () => {
  for (const account of [user(), user({ interveneCalls: "true" }), user({ interveneCalls: true, menus: { status: false } })]) {
    const h = harness(account);
    assert.equal((await h.run("/api/monitor/sip")).statusCode, 403);
    for (const action of ["spy", "spy-browser", "hangup-monitor-spy"]) {
      assert.equal((await h.run("/api/pbx/monitor/action", { action, target: "202", listener: "201", contact: "browser123" })).statusCode, 403);
    }
    assert.equal(h.commands.length, 0);
  }
});

test("legacy listen-only access keeps its scope and does not grant whisper or barge", async () => {
  const account = user({ menus: { status: true, audios: true } });
  const h = harness(account);
  assert.deepEqual((await h.run("/api/monitor/sip")).body.allowedModes, ["listen"]);
  assert.equal((await h.run("/api/pbx/monitor/action", { action: "spy-browser", target: "202" })).statusCode, 403);
  for (const mode of ["whisper", "barge"]) {
    assert.equal((await h.run("/api/pbx/monitor/action", { action: "spy-browser", target: "201", mode })).statusCode, 403);
  }
  assert.equal(h.commands.length, 0);
  const admin = harness(user({}, "admin"));
  assert.deepEqual((await admin.run("/api/monitor/sip")).body.allowedModes, ["listen", "whisper", "barge"]);
});

test("browser offers only the modes authorized by user grants and the server", () => {
  const context = {
    state: { user: user({ interveneCalls: true }), monitorSpy: {} },
    canAccessTab: tab => _test.hasMenuAccess({ session: { user: context.state.user } }, tab)
  };
  vm.runInNewContext(frontend.slice(frontend.indexOf("function allowedMonitorSpyModes("), frontend.indexOf("function attachRemoteAudio(")), context);
  const modes = () => Array.from(context.allowedMonitorSpyModes());
  assert.deepEqual(modes(), ["listen", "whisper", "barge"]);
  context.state.user = user();
  assert.deepEqual(modes(), []);
  context.state.user = user({ menus: { status: true, audios: true } });
  assert.deepEqual(modes(), ["listen"]);
  context.state.user = user({ interveneCalls: true });
  context.state.monitorSpy.allowedModes = ["listen"];
  assert.deepEqual(modes(), ["listen"]);
});
