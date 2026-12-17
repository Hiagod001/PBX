const {validDay, validShift} = require('../public/roster-core');

function validateRoster(roster) {
  if (!roster || !Object.keys(roster).length) return;
  const {days, queues, audio} = roster;
  const invalid = message => { throw Object.assign(new Error(message), {status:400, expose:true}); };
  if (roster.onCallOnly && !Array.isArray(roster.onCallOnly)) invalid('Revise os ramais de plantão.');
  if (typeof audio !== 'string' || !/^custom\/[a-zA-Z0-9_-]+$/.test(audio)) invalid('Selecione o áudio de fora de horário.');
  if (!Array.isArray(queues) || queues.some(id => typeof id !== 'string' || !/^[\w-]+$/.test(id))) invalid('Revise as filas da escala.');
  if (queues.includes(roster.onCallQueue)) invalid('O plantão segue os horários da URA.');
  if (!days || typeof days !== 'object' || Array.isArray(days) || Object.keys(days).length > 730) invalid('Revise o período de até 730 dias.');
  for (const [date, shifts] of Object.entries(days)) {
    if (!validDay(date) || !shifts || typeof shifts !== 'object' || Array.isArray(shifts)) invalid('Dia inválido na escala.');
    for (const [number, ranges] of Object.entries(shifts)) {
      if (roster.onCallOnly?.includes(number)) invalid('Este ramal é exclusivo do plantão.');
      if (!/^\d{1,12}$/.test(number) || !validShift(ranges)) invalid('Revise o horário do ramal ' + number + ' em ' + date);
    }
  }
}

function enabled(config) {
  return Boolean(config.roster?.queues?.length && Object.keys(config.roster.days || {}).length);
}

// An unpublished date leaves the existing dialplan in control. A published empty day closes the queues.
function appendCalendar(lines, config) {
  if (!enabled(config)) return;
  const {roster} = config;
  validateRoster(roster);
  lines.push('', '[uai-calendar]',
    'exten => s,1,Set(UAI_DAY=${STRFTIME(,America/Sao_Paulo,%Y%m%d)})',
    ' same => n,Set(UAI_DUTY=)',
    ' same => n,GotoIf($[${DIALPLAN_EXISTS(uai-calendar,${UAI_DAY},1)}=0]?done)',
    ' same => n,Set(UAI_HM=${STRFTIME(,America/Sao_Paulo,%H%M)})',
    ' same => n,Goto(${UAI_DAY},1)',
    ' same => n(done),Return()');
  const hhmm = m => Math.floor(m / 60) * 100 + m % 60;
  const profiles = new Map();
  for (const date of Object.keys(roster.days).sort()) {
    const shifts = roster.days[date];
    const key = JSON.stringify(shifts);
    const day = date.replaceAll('-', '');
    if (profiles.has(key)) {
      lines.push('exten => ' + day + ',1,Goto(' + profiles.get(key) + ',1)');
      continue;
    }
    profiles.set(key,day);
    lines.push('exten => ' + day + ',1,Set(UAI_DUTY=-)');
    const groups = new Map();
    for (const [number, ranges] of Object.entries(shifts)) {
      for (const [start,end] of ranges) {
        const condition = '${UAI_HM}>=' + hhmm(start) + ' & ${UAI_HM}<' + hhmm(end);
        groups.set(condition, (groups.get(condition) || '') + number + '-');
      }
    }
    for (const [condition, numbers] of groups) {
      lines.push(' same => n,ExecIf($[' + condition + ']?Set(UAI_DUTY=${UAI_DUTY}' + numbers + '))');
    }
    lines.push(' same => n,Return()');
  }
}

function dutyMatch(queue) {
  const members = queue.members.map(String).filter(n => /^\d+$/.test(n));
  return members.length ? '${REGEX("-(' + members.join('|') + ')-" ${UAI_DUTY})}' : '0';
}

// Only the on-call branch needs a second decision. Unpublished dates keep the original route.
function preferScheduledQueue(lines, config, destination) {
  if (!enabled(config) || !config.roster.queues.includes(destination)) return;
  const queue = config.queues.find(q => String(q.id) === destination);
  if (!queue) return;
  lines.push(' same => n,GotoIf($["${UAI_FROM_IVR}"!="1"]?onCall)',
    ' same => n,Gosub(uai-calendar,s,1)',
    ' same => n,GotoIf($["${UAI_DUTY}"=""]?onCall)',
    ' same => n,GotoIf($[' + dutyMatch(queue) + ']?s,closed)',
    ' same => n(onCall),NoOp(Plantao)');
}

function appendQueueGate(lines, config, queue) {
  if (enabled(config) && String(queue.id) === config.roster.onCallQueue) {
    lines.push(' same => n,ExecIf($["${UAI_FROM_IVR}"="1"]?Set(__UAI_CHECK_SHIFT=oncall))');
    return;
  }
  if (!enabled(config) || !config.roster.queues.includes(String(queue.id))) return;
  lines.push(' same => n,GotoIf($["${UAI_FROM_IVR}"!="1"]?scheduleDone)',
    ' same => n,Gosub(uai-calendar,s,1)',
    ' same => n,GotoIf($["${UAI_DUTY}"=""]?scheduleDone)');
  lines.push(' same => n,GotoIf($[' + dutyMatch(queue) + ']?scheduled)');
  lines.push(' same => n,Playback(' + config.roster.audio + ')',
    ' same => n,Hangup()',
    ' same => n(scheduled),Set(__UAI_CHECK_SHIFT=1)',
    ' same => n(scheduleDone),NoOp(Escala verificada)');
}

function appendMemberGate(lines, config) {
  if (!enabled(config)) return;
  lines.push(' same => n,GotoIf($["${UAI_CHECK_SHIFT}"=""]?shiftDone)');
  for (const number of config.roster.onCallOnly || []) {
    if (/^\d{1,12}$/.test(String(number))) {
      lines.push(' same => n,GotoIf($["${UAI_CHECK_SHIFT}"="oncall" & "${EXTEN}"="' + number + '"]?shiftDone)');
    }
  }
  lines.push(
    ' same => n,Gosub(uai-calendar,s,1)',
    ' same => n,GotoIf($["${UAI_DUTY}"=""]?shiftDone)',
    ' same => n,ExecIf($[${REGEX("-${EXTEN}-" ${UAI_DUTY})}=0]?Hangup(21))',
    ' same => n(shiftDone),Set(__UAI_CHECK_SHIFT=)');
}

module.exports = {validateRoster, enabled, appendCalendar, preferScheduledQueue, appendQueueGate, appendMemberGate};
