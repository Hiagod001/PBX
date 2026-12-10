function transferTargets(config, status, ownNumber) {
  config = require("./extension-activity").operationalConfig(config);
  const byNumber = new Map((status.extensions || []).map(e => [String(e.number), e]));
  const ready = number => String(number) !== String(ownNumber) && byNumber.get(String(number))?.captureReady === true;
  const queues = (config.queues || []).map((queue, index) => ({
    number: String(queue.number || queue.extension || 600 + index),
    name: queue.name || queue.id,
    availableCount: [...new Set((queue.members || []).map(String))].filter(ready).length
  })).filter(queue => queue.availableCount > 0);
  const extensions = (config.extensions || []).filter(e => String(e.number) !== String(ownNumber)).map(e => ({
    number: String(e.number), name: e.name || e.number, available: ready(e.number),
    status: ready(e.number) ? "Disponível" : byNumber.get(String(e.number))?.registered ? "Indisponível" : "Offline"
  }));
  return { queues, extensions };
}
module.exports = { transferTargets };
