const test = require("node:test");
const assert = require("node:assert/strict");
const { _test: report } = require("../server");

const calls = [
  {status:"answered", type:"inbound", duration:60, billsec:20, waitsec:40, queue:"85", queueHistory:["15","85"]},
  {status:"rejected", type:"inbound", duration:10, billsec:0, waitsec:10, queue:"150"},
  {status:"no_answer", type:"outbound", duration:80, billsec:0, waitsec:80}
].map(call => ({...call, startedAt:"2026-12-10T01:00:00.000Z"}));

test("report counters agree with their drilldowns and talk time only includes answered calls", () => {
  const summary = report.buildDashboard(calls);
  for (const key of ["answered","missed","rejected"]) {
    assert.equal(summary[key], report.applyReportFilters(calls, report.parseReportFilters({status:key})).length);
  }
  assert.equal(summary.averageTalkTime, 20);
  assert.equal(summary.averageAnswerTime, 40);
  assert.equal(report.buildDashboard([]).averageTalkTime, null);
});

test("queue search follows actual queue passages without matching a longer queue code", () => {
  assert.deepEqual(report.applyReportFilters(calls, report.parseReportFilters({queue:"15"})), [calls[0]]);
});

test("daily chart uses the PBX calendar day across UTC midnight", () => {
  const previous = process.env.TZ;
  try {
    process.env.TZ = "America/Sao_Paulo";
    assert.equal(report.buildChartData(calls).byDay[0].label, "2026-12-09");
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});

test("pause time is clipped to the reporting period and honors extension scope", async () => {
  const fs = require("node:fs");
  const vm = require("node:vm");
  const source = fs.readFileSync(require.resolve("../server"), "utf8");
  const start = source.indexOf("function reportPeriodBounds(");
  const end = source.indexOf("function sortReportCalls(", start);
  const context = {
    Date, localDateKey: () => "2026-12-10", parseFlexibleDate: value => new Date(value),
    secondsToHuman: String, readExtensionPauses: async () => ({}),
    readExtensionPauseHistory: async () => ({ events: ["701", "702"].map(extension => ({
      extension, startedAt: "2026-12-09T23:50:00", endedAt: "2026-12-10T00:05:00",
      durationSeconds: 900, reason: "Café"
    })) })
  };
  vm.runInNewContext(source.slice(start, end), context);
  const result = await context.pauseSummaryForFilters({ extensions: [{number:"701"}] },
    {dateStart:"2026-12-10", dateEnd:"2026-12-10"});
  assert.equal(result.events.length, 1);
  assert.equal(result.summary[0].totalSeconds, 300);
  assert.equal(result.summary[0].extension, "701");
});
