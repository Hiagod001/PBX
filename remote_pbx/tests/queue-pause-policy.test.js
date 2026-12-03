const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extensionPauseLimit, validOverrides } = require("../src/queue-pause-policy");

test("each reason uses the strictest applicable queue, including inherited defaults", () => {
  const defaults = { Cafezinho: 15, "Almoço": 30 };
  const queues = [
    { members: ["701", "702"], pauseLimits: { Cafezinho: 20, "Almoço": 0 } },
    { members: ["702", 703], pauseLimits: { Cafezinho: 8 } },
    { members: ["704"] }
  ];
  const limit = (number, reason) => extensionPauseLimit(queues, number, reason, defaults);
  assert.equal(limit("701", "Cafezinho"), 20);
  assert.equal(limit("702", "Cafezinho"), 8);
  assert.equal(limit("703", "Cafezinho"), 8);
  assert.equal(limit("704", "Cafezinho"), 15);
  assert.equal(limit("705", "Cafezinho"), 15);
  assert.equal(limit("701", "Almoço"), 0);
  assert.equal(limit("702", "Almoço"), 30);
  assert.equal(limit("702", "Treinamento"), 0);
});

test("queue overrides allow inheritance, unlimited and whole minutes up to one day", () => {
  for (const limits of [{}, { Cafezinho: 0 }, { "Atendimento presencial": 1440 }]) assert.ok(validOverrides(limits));
  for (const limits of [null, [], { Outro: 1 }, { Cafezinho: 1.5 }, { Cafezinho: "5" }, { Cafezinho: -1 }, { Cafezinho: 1441 }]) {
    assert.ok(!validOverrides(limits));
  }
});

test('Banheiro is accepted and uses its own per-queue limit', () => {
  assert.ok(validOverrides({ Banheiro: 10 }));
  assert.equal(extensionPauseLimit([{ members: ['777'], pauseLimits: { Banheiro: 10 } }], '777', 'Banheiro', { Cafezinho: 15 }), 10);
  assert.equal(extensionPauseLimit([], '777', 'Banheiro', { Cafezinho: 15 }), 0);
});
