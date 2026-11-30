// A queue membership belongs to an existing extension, not a future reuse of its number.
function reconcileExtensionMemberships(previous, incoming) {
  const oldNumbers = new Set((previous.extensions || []).map(e => String(e.number)));
  const nextNumbers = new Set((incoming.extensions || []).map(e => String(e.number)));
  const removed = new Set([...oldNumbers].filter(n => !nextNumbers.has(n)));
  const added = new Set([...nextNumbers].filter(n => !oldNumbers.has(n)));
  const result = { ...incoming };
  for (const section of ['queues', 'ringGroups']) {
    if (!Array.isArray(incoming[section])) continue;
    const oldGroups = new Map((previous[section] || []).map(g => [String(g.id), g]));
    result[section] = incoming[section].map(group => {
      const oldMembers = new Set((oldGroups.get(String(group.id))?.members || []).map(String));
      return { ...group, members: (group.members || []).filter(number =>
        !removed.has(String(number)) && !(added.has(String(number)) && oldMembers.has(String(number)))) };
    });
  }
  return result;
}
module.exports = { reconcileExtensionMemberships };
