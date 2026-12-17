(function (root) {
  function validDay(day) {
    return /^20\d\d-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day))
      && new Date(day).toISOString().slice(0, 10) === day;
  }

  function validShift(ranges) {
    let last = -1;
    return Array.isArray(ranges) && ranges.length >= 1 && ranges.length <= 2 &&
      ranges.every(range => {
        if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) return false;
        const [start, end] = range;
        if (start <= last || start >= end || end > 1440) return false;
        last = end;
        return true;
      });
  }

  function merge(ranges) {
    const result = [];
    for (const [start, end] of [...ranges].sort((a,b) => a[0] - b[0])) {
      const last = result.at(-1);
      if (last && last[1] >= start) last[1] = Math.max(last[1], end);
      else result.push([start,end]);
    }
    return result;
  }

  function gaps(ranges) {
    const result = [];
    let cursor = 0;
    for (const [start,end] of merge(ranges)) {
      if (start > cursor) result.push([cursor,start]);
      cursor = end;
    }
    if (cursor < 1440) result.push([cursor,1440]);
    return result;
  }

  function time(minutes) {
    return [Math.floor(minutes / 60), minutes % 60].map(n => String(n).padStart(2,'0')).join(':');
  }

  function coverage(day, members) {
    return merge(members.flatMap(number => day[number] || []));
  }

  function calendarPeople(config, roster, group) {
    const queues = group ? [group] : config.queues.filter(q => roster.queues.includes(q.id));
    const members = new Set(queues.flatMap(q => q.members.map(String)));
    const scheduled = new Set(Object.values(roster.days).flatMap(day => Object.keys(day)));
    return config.extensions.filter(e => e.active !== false && !roster.onCallOnly?.includes(e.number)
      && (members.has(e.number) || (!group && scheduled.has(e.number))))
      .map(e => ({...e, inQueue:members.has(e.number)}))
      .sort((a,b) => a.name.localeCompare(b.name,'pt-BR'));
  }

  const api = {validDay, validShift, merge, gaps, time, coverage, calendarPeople};
  if (typeof module !== 'undefined') module.exports = api;
  else root.RosterCore = api;
})(globalThis);
