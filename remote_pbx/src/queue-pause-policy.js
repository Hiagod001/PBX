const pauseReasons = new Set(["Cafezinho", "Banheiro", "Almoço", "Treinamento", "Atendimento presencial"]);

function validOverrides(limits) {
  return limits && typeof limits === "object" && !Array.isArray(limits) &&
    Object.entries(limits).every(([reason, minutes]) =>
      pauseReasons.has(reason) && Number.isInteger(minutes) && minutes >= 0 && minutes <= 1440);
}

function extensionPauseLimit(queues, number, reason, defaults) {
  const fallback = defaults[reason] || 0;
  const memberships = queues.filter(queue => queue.members?.some(member => String(member) === String(number)));
  if (!memberships.length) return fallback;
  const limits = memberships.map(queue => queue.pauseLimits?.[reason] ?? fallback).filter(minutes => minutes > 0);
  return limits.length ? Math.min(...limits) : 0;
}

module.exports = { pauseReasons, validOverrides, extensionPauseLimit };
