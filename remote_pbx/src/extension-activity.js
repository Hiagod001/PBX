function inactiveNumbers(config) {
  return new Set((config.extensions || []).filter(extension => extension.active === false).map(extension => String(extension.number)));
}

// Configuration stays intact so reactivation restores memberships and routing.
function operationalConfig(config, inactive = inactiveNumbers(config)) {
  if (!inactive.size) return config;
  const availableGroups = groups => (groups || []).map(group => ({
    ...group, members: (group.members || []).filter(member => !inactive.has(String(member)))
  }));
  return {
    ...config, extensions: config.extensions.filter(extension => extension.active !== false),
    queues: availableGroups(config.queues), ringGroups: availableGroups(config.ringGroups)
  };
}

module.exports = { inactiveNumbers, operationalConfig };
