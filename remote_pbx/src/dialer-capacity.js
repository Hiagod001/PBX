function fixedQueueDialing(campaign) {
  return campaign.destinationType === "queue" && campaign.transport !== "whatsapp" && !Number(campaign.perAgent);
}

function remainingAttempts(campaign) {
  const active = campaign.numbers.filter(lead => lead.status === "queued").length;
  return Math.max(0, Number(campaign.maxConcurrent || 1) - active);
}

function chooseDialerQueue(config, campaign, campaigns, status, held) {
  const remaining = remainingAttempts(campaign);
  if (fixedQueueDialing(campaign)) {
    if (!remaining) return { slots: 0, reason: "round" };
    return { slots: remaining, destination: campaign.destination };
  }
  if (!remaining) return { slots: 0, reason: "capacity" };
  const free = new Set(status.extensions.filter(ext => ext.captureReady && !held.has(ext.number)).map(ext => ext.number));
  const destinations = [campaign.destination];
  if (campaign.transport !== "whatsapp" && campaign.destinationType === "queue" && campaign.fallbackQueue) destinations.push(campaign.fallbackQueue);
  let reason = "agent";
  for (const destination of destinations) {
    const queue = status.queues.find(q => q.id === destination);
    const members = campaign.destinationType === "extension" ? [destination] :
      (queue?.agents || []).filter(a => a.registered && a.status === "available").map(a => a.number);
    const ready = new Set(members.filter(n => free.has(n)));
    if (!ready.size) continue;
    let reserved = 0;
    for (const other of campaigns) {
      if (other.answerMode==="audio_end") continue;
      for (const lead of other.numbers) {
        if (lead.status !== "queued" || lead.agentExtension) continue;
        const target = lead.dispatchDestination || other.destination;
        const group = other.destinationType === "extension" ? [target] : config.queues.find(q => q.id === target)?.members || [];
        if (group.some(n => ready.has(n))) reserved++;
      }
    }
    const slots = Math.min(remaining, Math.ceil(ready.size * (campaign.perAgent || 1)) - reserved);
    if (slots > 0) return { slots, destination };
    reason = "capacity";
  }
  return { slots: 0, reason };
}

module.exports = { chooseDialerQueue, fixedQueueDialing };
