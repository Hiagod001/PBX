const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");

for (const tab of ["reports", "audios"]) {
  test(`${tab} reuses only a successful, fresh page in the same session`, async () => {
    const view = { filters: {}, meta: {} };
    const state = { pbxReports: view, recordingLibrary: view, user: {}, activeTab: tab };
    const pending = [];
    let now = 10000;
    let renders = 0;
    const filters = extra => new URLSearchParams({ ...view.filters, ...extra });
    const render = () => renders++;
    const ctx = { state, Date: { now: () => now }, pendingTabRender: new Set(),
      pages: { [tab]: { setAttribute() {} } }, recordingFilterParams: filters, reportFilterParams: filters,
      renderReports: render, renderAudios: render, iconRefresh() {},
      api: url => new Promise((resolve, reject) => pending.push({ url, resolve, reject })) };
    vm.runInNewContext(source.slice(source.indexOf("function loadCallPage("), source.indexOf("function collectUsersFromDom(")), ctx);
    const load = tab === "reports" ? ctx.loadReports : ctx.loadRecordingLibrary;
    const first = load({}, true);
    const again = load({}, true);
    assert.equal(pending.length, 1);
    assert.equal(renders, 0);
    state.activeTab = "audit";
    pending[0].resolve({ data: [1] });
    await Promise.all([first, again]);
    assert.equal(renders, 0);
    assert.ok(ctx.pendingTabRender.has(tab));
    state.activeTab = tab;
    await load({}, true);
    assert.equal(pending.length, 1);

    const manual = load();
    pending[1].resolve({ data: [2] });
    await manual;
    view.filters.queue = "85";
    const filtered = load({}, true);
    assert.match(pending[2].url, /queue=85/);
    pending[2].resolve({ data: [3] });
    await filtered;
    now += 15001;
    const expired = load({}, true);
    state.user = {};
    const switched = load({}, true);
    pending[4].reject(new Error("temporary"));
    await assert.rejects(switched, /temporary/);
    pending[3].resolve({ data: ["old session"] });
    await expired;
    assert.ok(!view.calls.includes("old session"));
    const retry = load({}, true);
    pending[5].resolve({ data: [4] });
    await retry;
    assert.deepEqual(view.calls, [4]);
  });
}

test("overview fetches daily totals and rows once and ignores an older date's response", async () => {
  const state = { overview: {}, user: {} };
  const pending = [];
  const ctx = { state, URLSearchParams, pages: { overview: {} }, renderOverview() {}, restoreSurfaceDraft() {}, iconRefresh() {},
    api: url => new Promise(resolve => pending.push({ url, resolve })) };
  vm.runInNewContext(source.slice(source.indexOf("async function loadOverviewData("), source.indexOf("function collectOverviewFiltersFromDom(")), ctx);
  const older = ctx.loadOverviewData("2026-12-09");
  const newer = ctx.loadOverviewData("2026-12-10");
  assert.equal(pending.length, 2);
  assert.match(pending[1].url, /dateStart=2026-12-10.*summary=1/);
  pending[1].resolve({ data: ["new"], dashboard: { total: 250 } });
  await newer;
  pending[0].resolve({ data: ["old"], dashboard: { total: 1 } });
  await older;
  assert.deepEqual(state.overview.calls, ["new"]);
  assert.equal(state.overview.dashboard.total, 250);
});
