const { inactiveNumbers, operationalConfig } = require("./extension-activity");
const fs = require("fs-extra");
const path = require("path");
const { isIP } = require("node:net");
const { generatedDir } = require("./store");
const { validateConfig } = require("./validation");
const { monitorSipPassword } = require("./runtime-secrets");
const trunkPolicy = require("../public/trunk-policy");

const WEB_SIP_REGISTER_EXPIRES_SECONDS = 8 * 60 * 60;

function clean(value) {
  return String(value || "").replace(/[;\r\n]/g, "").trim();
}

function section(name, body) {
  return [`[${name}]`, ...body.filter(Boolean), ""].join("\n");
}

function destinationDialplan(type, destination) {
  if (!destination || type === "none" || type === "voicemail") return "Hangup()";
  if (type === "extension" && clean(destination) === "700") return "Goto(internal,700,1)";
  if (type === "queue") return `Gosub(queue-${clean(destination)},s,1)`;
  if (type === "ringGroup") return `Gosub(ringgroup-${clean(destination)},s,1)`;
  if (type === "ivr") return `Goto(ivr-${clean(destination)},s,1)`;
  if (type === "trunk") return `Goto(inbound-route-trunk-${clean(destination)},s,1)`;
  if (type === "timeCondition") return `Goto(time-condition-${clean(destination)},s,1)`;
  return `Goto(internal,${clean(destination)},1)`;
}

function ivrDestinationDialplan(type, destination) {
  if (type === "extension" && clean(destination) === "700") return "Goto(internal,700,1)";
  if (type === "extension") return `ExecIf($[!\${DB_EXISTS(UAI_DESK/${clean(destination)})} & !\${DB_EXISTS(UAI_WRAP/${clean(destination)})}]?Dial(${extensionContactExpression(destination)},60,tT))`;
  return destinationDialplan(type, destination);
}

function permissionsByExtension(config) {
  return config.extensions.reduce((acc, ext) => {
    acc[ext.number] = ext.permissions || [];
    return acc;
  }, {});
}

function selectedOutboundTrunk(config) {
  const trunks = configuredTrunks(config);
  return clean(trunkPolicy.outboundTrunk({ ...config, trunks })?.id || "");
}

function trunkId(trunk, index = 0) {
  return clean(trunk.id || (index === 0 ? "trunk-operadora" : `trunk-${index + 1}`)) || "trunk-operadora";
}

function configuredTrunks(config) {
  const trunks = Array.isArray(config.trunks) && config.trunks.length ? config.trunks : [{ ...(config.trunk || {}), id: "trunk-operadora", name: "Operadora principal" }];
  return trunks.map((trunk, index) => ({
    ...(config.trunk || {}),
    ...trunk,
    id: trunkId(trunk, index),
    port: Number(trunk.port) || Number(config.trunk?.port) || 5060,
    transport: ["udp", "tcp", "tls"].includes(trunk.transport) ? trunk.transport : (["udp", "tcp", "tls"].includes(config.trunk?.transport) ? config.trunk.transport : "udp"),
    codecs: Array.isArray(trunk.codecs) && trunk.codecs.length ? trunk.codecs : config.trunk?.codecs || ["alaw", "ulaw"],
    simultaneousCalls: Number(trunk.simultaneousCalls) || Number(config.trunk?.simultaneousCalls) || 4,
    usage: trunkPolicy.usage(trunk),
    authMode: trunkPolicy.authMode(trunk),
    active: trunk.active !== false
  }));
}

function localAreaCode(config) {
  const configured = clean(config.outbound?.areaCode || "");
  if (configured) return configured;
  const mainNumber = clean(config.trunk?.mainNumber || "");
  const match = mainNumber.match(/^(\d{2})/);
  return match ? match[1] : "";
}

function browserEndpoint(number) {
  return `web-${clean(number)}`;
}

function monitorEndpoint() {
  return clean(process.env.PBX_MONITOR_SIP_USER || "monitor-admin");
}

function extensionContactExpression(number) {
  const target = clean(number);
  return `\${PJSIP_DIAL_CONTACTS(${target})}&\${PJSIP_DIAL_CONTACTS(${browserEndpoint(target)})}`;
}

function queueDialNumber(queue, index = 0) {
  return clean(queue.number || queue.extension || (600 + index));
}

// A native queue withdrawal returns on the original caller channel. If the
// chosen agent does not answer, resume the same queue with its original options.
function appendCapturableQueue(lines, queue, label, whatsapp = false) {
  lines.push(` same => n(${label}),Set(QUEUE_WITHDRAW_INFO=)`);
  lines.push(` same => n,Queue(${clean(queue.id)},tT,,,${queueMaxWait(queue)}${whatsapp ? ",,,wa-agent-connected" : ""})`);
  lines.push(` same => n,GotoIf($["\${QUEUESTATUS}"!="WITHDRAW"]?${label}done)`);
  lines.push(` same => n,ExecIf($[\${DIALPLAN_EXISTS(pbx-capture-target,\${FILTER(0-9,\${QUEUE_WITHDRAW_INFO})},1)}]?Gosub(pbx-capture-target,\${FILTER(0-9,\${QUEUE_WITHDRAW_INFO})},1(${whatsapp ? "U(wa-agent-connected)" : ""})))`);
  lines.push(` same => n,Goto(${label})`);
  lines.push(` same => n(${label}done),NoOp(Queue completed)`);
}

function queueMaxWait(queue) {
  return Math.min(Math.max(Number(queue.maxWait) || 300, 1), 86400);
}

function finalDestinationDialplan(item) {
  return destinationDialplan(item.fallbackType || (item.fallback ? "extension" : "none"), item.fallback);
}

function renderInboundDispatch(lines, config, context, id, fallbackContext) {
  const firstTrunkId = trunkId(configuredTrunks(config)[0]);
  const routes = (config.inboundRoutes || []).filter((route) => route.active !== false && (route.trunkId || firstTrunkId) === id);
  const defaultRoute = routes.find((route) => !clean(route.did));
  const fallback = defaultRoute && !(defaultRoute.id === "main" && !defaultRoute.trunkId) ? `inbound-route-${clean(defaultRoute.id)}` : fallbackContext;
  lines.push("", `[${context}]`);
  routes.filter((route) => clean(route.did)).forEach((route) => {
    const target = route.id === "main" && !route.trunkId ? fallbackContext : `inbound-route-${clean(route.id)}`;
    lines.push(`exten => ${clean(route.did)},1,Set(__INBOUND_DID=\${EXTEN})`);
    lines.push(` same => n,Goto(${target},s,1)`);
  });
  ["s", "_X!", "_+X!"].forEach((pattern) => {
    lines.push(`exten => ${pattern},1,Set(__INBOUND_DID=\${EXTEN})`);
    lines.push(` same => n,Goto(${fallback},s,1)`);
  });
}

const roster = require('./roster');

function renderIvrContext(lines, config, menu, contextId) {
  const ivrResponseTimeout = Math.min(Math.max(Number(menu.timeoutSeconds ?? config.ivr.timeoutSeconds) || 20, 5), 60);
  const ivrMaxAttempts = Math.min(Math.max(Number(menu.menuRepeat ?? config.ivr.menuRepeat) || 3, 1), 10);
  const timeoutAudio = menu.timeoutAudio === undefined ? config.ivr.timeoutAudio : menu.timeoutAudio;
  const invalidAudio = menu.invalidAudio === undefined ? config.ivr.invalidAudio : menu.invalidAudio;
  const contextName = `ivr-${clean(contextId || "main")}`;
  const cdrMenuId = clean(contextId || "main");

  lines.push("", `[${contextName}]`);
  lines.push(`exten => s,1,NoOp(URA ${clean(menu.name || contextId || "main")})`);
  if (menu.active === false) {
    lines.push(" same => n,NoOp(URA inativa)");
    lines.push(" same => n,Hangup()");
    return;
  }
  lines.push(" same => n,Answer()");
  if (roster.enabled(config)) lines.push(" same => n,Set(UAI_FROM_IVR=1)");
  lines.push(" same => n,Set(IVR_ATTEMPT=0)");
  lines.push(` same => n,Set(IVR_MAX_ATTEMPTS=${ivrMaxAttempts})`);
  lines.push(` same => n,Set(TIMEOUT(response)=${ivrResponseTimeout})`);
  lines.push(" same => n,Set(TIMEOUT(digit)=5)");
  lines.push(" same => n(prompt),Set(IVR_ATTEMPT=$[${IVR_ATTEMPT}+1])");
  lines.push(" same => n,NoOp(URA tentativa ${IVR_ATTEMPT}/${IVR_MAX_ATTEMPTS})");
  lines.push(" same => n,GotoIf($[${IVR_ATTEMPT}>${IVR_MAX_ATTEMPTS}]?maxattempts,1)");
  lines.push(" same => n,Wait(1)");
  if (clean(menu.greeting)) {
    lines.push(` same => n,NoOp(Reproduzindo audio interativo da URA: ${clean(menu.greeting)})`);
    lines.push(` same => n,Background(${clean(menu.greeting)})`);
    lines.push(" same => n,NoOp(Status do audio da URA: ${BACKGROUNDSTATUS})");
    lines.push(' same => n,GotoIf($["${BACKGROUNDSTATUS}"!="SUCCESS"]?audio-failed,1)');
  }
  lines.push(` same => n,WaitExten(${ivrResponseTimeout})`);
  lines.push(" same => n,Goto(t,1)");
  lines.push("exten => audio-failed,1,NoOp(Audio da URA nao foi reproduzido)");
  lines.push(` same => n,WaitExten(${ivrResponseTimeout})`);
  lines.push(" same => n,Goto(t,1)");
  if (menu.allowDirectDial ?? config.ivr.allowDirectDial) {
    for (const number of new Set(["700", ...config.extensions.map((ext) => clean(ext.number))])) {
      lines.push(`exten => ${number},1,Goto(internal,${number},1)`);
    }
  }
  (menu.options || []).filter((option) => clean(option.digit) && clean(option.destination)).forEach((option) => {
    lines.push(`exten => ${clean(option.digit)},1,NoOp(URA ${clean(option.label)})`);
    lines.push(` same => n,Set(CDR(userfield)=ivr:${cdrMenuId}:${clean(option.digit)})`);
    if (clean(option.announcement)) {
      lines.push(` same => n,Playback(${clean(option.announcement)})`);
    }
    lines.push(` same => n,${ivrDestinationDialplan(option.destinationType, option.destination)}`);
    lines.push(" same => n,NoOp(Status do destino da URA: ${DIALSTATUS})");
    lines.push(" same => n,Hangup()");
  });
  lines.push("exten => t,1,NoOp(URA timeout)");
  lines.push(` same => n,Set(CDR(userfield)=ivr:${cdrMenuId}:timeout)`);
  if (clean(timeoutAudio)) {
    lines.push(` same => n,Playback(${clean(timeoutAudio)})`);
  }
  lines.push(` same => n,Goto(${contextName},s,prompt)`);
  lines.push("exten => i,1,NoOp(URA invalida)");
  lines.push(` same => n,Set(CDR(userfield)=ivr:${cdrMenuId}:invalid)`);
  if (clean(invalidAudio)) {
    lines.push(` same => n,Playback(${clean(invalidAudio)})`);
  }
  lines.push(` same => n,Goto(${contextName},s,prompt)`);
  lines.push("exten => maxattempts,1,NoOp(URA encerrada apos tentativas sem opcao valida)");
  lines.push(` same => n,Set(CDR(userfield)=ivr:${cdrMenuId}:maxattempts)`);
  lines.push(" same => n,Hangup()");
}

function renderTimeConditionContext(lines, condition, config) {
  const id = clean(condition.id);
  if (!id) return;
  const windows = Array.isArray(condition.windows) && condition.windows.length
    ? condition.windows
    : [{ start: condition.start || "08:00", end: condition.end || "18:00", weekdays: condition.weekdays || "mon-fri" }];
  const inType = clean(condition.inDestinationType || "extension");
  const inDestination = clean(condition.inDestination || "");
  const outType = clean(condition.outDestinationType || "extension");
  const outDestination = clean(condition.outDestination || "");

  lines.push("", `[time-condition-${id}]`);
  lines.push(`exten => s,1,NoOp(Condicao de horario ${clean(condition.name || id)})`);
  windows.forEach((window) => {
    const start = clean(window.start || "08:00");
    const end = clean(window.end || "18:00");
    const weekdays = clean(window.weekdays || "mon-fri") || "mon-fri";
    lines.push(` same => n,GotoIfTime(${start}-${end},${weekdays},*,*?s,open)`);
  });
  lines.push(" same => n,Goto(s,closed)");
  lines.push(" same => n(open),NoOp(Dentro do horario configurado)");
  if (inType === "queue" && outType === "queue" && inDestination === config.roster?.onCallQueue) {
    roster.preferScheduledQueue(lines, config, outDestination);
  }
  lines.push(` same => n,${destinationDialplan(inType, inDestination)}`);
  lines.push(" same => n,Hangup()");
  lines.push(" same => n(closed),NoOp(Fora do horario configurado)");
  lines.push(` same => n,${destinationDialplan(outType, outDestination)}`);
  lines.push(" same => n,Hangup()");
}

function inboundDestinationForTrunk(config, trunk, index = 0) {
  const primaryRoute = Array.isArray(config.inboundRoutes) ? config.inboundRoutes[0] : null;
  const destinationType = clean(trunk.inboundDestinationType || (index === 0 ? primaryRoute?.destinationType : "") || "ivr");
  const destination = clean(trunk.inboundDestination || (index === 0 ? primaryRoute?.destination : "") || "main");
  const did = clean(trunk.inboundDid || trunk.mainNumber || (index === 0 ? primaryRoute?.did : "") || "s");
  return { destinationType, destination, did };
}

function renderInboundDestinationContext(lines, config, contextId, routeName, trunkName, did, destinationType, destination) {
  const safeContextId = clean(contextId || "main");
  lines.push("", `[inbound-route-${safeContextId}]`);
  lines.push(`exten => s,1,NoOp(${clean(routeName || `Entrada ${safeContextId}`)})`);
  lines.push(" same => n,Set(CDR(direction)=inbound)");
  lines.push(` same => n,Set(CDR(did)=${clean(did || "s")})`);
  lines.push(' same => n,ExecIf($["${INBOUND_DID}"!="" & "${INBOUND_DID}"!="s"]?Set(CDR(did)=${INBOUND_DID}))');
  lines.push(` same => n,Set(CDR(trunk)=${clean(trunkName || "trunk-operadora")})`);
  lines.push(" same => n,Gosub(record-call,s,1(${CALLERID(num)},${CDR(did)}))");
  if (config.businessHours.enabled) {
    lines.push(` same => n,GotoIfTime(${config.businessHours.start}-${config.businessHours.end},${config.businessHours.weekdays.join("&")},*,*?in-hours)`);
    lines.push(` same => n,${destinationDialplan(config.businessHours.afterHoursDestinationType, config.businessHours.afterHoursDestination)}`);
    lines.push(" same => n,Hangup()");
    lines.push(` same => n(in-hours),${destinationDialplan(destinationType, destination)}`);
  } else {
    lines.push(` same => n,${destinationDialplan(destinationType, destination)}`);
  }
  lines.push(" same => n,Hangup()");
}

function renderDialerOverflow(lines, queues) {
  lines.push("", "[dialer-overflow]");
  for (const queue of queues) {
    const id = clean(queue.id);
    lines.push(`exten => ${id},1,NoOp(Entrada do discador na fila ${id})`);
    lines.push(` same => n,GotoIf($[\${QUEUE_MEMBER(${id},ready)}<=\${QUEUE_WAITING_COUNT(${id})}]?overflow)`);
    for (const member of queue.members || []) {
      const number = clean(member);
      const devices = `\${DEVICE_STATE(PJSIP/${number})}/\${DEVICE_STATE(PJSIP/${browserEndpoint(number)})}`;
      const offline = "(UNAVAILABLE|UNKNOWN|INVALID)";
      const canRing = `\${REGEX("^(NOT_INUSE/(NOT_INUSE|${offline})|${offline}/NOT_INUSE)$" ${devices})}`;
      const eligible = `${canRing} & !\${DB_EXISTS(UAI_DESK/${number})} & !\${DB_EXISTS(UAI_WRAP/${number})} & !\${QUEUE_MEMBER(${id},paused,Local/${number}@queue-member/n)}`;
      lines.push(` same => n,GotoIf($[${eligible}]?primary)`);
    }
    lines.push(" same => n,Goto(overflow)");
    lines.push(` same => n(primary),Set(CDR(queue)=${id})`);
    appendCapturableQueue(lines, queue, "primaryWait");
    lines.push(' same => n,GotoIf($["${QUEUESTATUS}"="CONTINUE"]?done)');
    lines.push(" same => n(overflow),Gosub(queue-${DIALER_OVERFLOW},s,1)");
    lines.push(" same => n(done),Return()");
  }
}

function renderDialerContext(lines, config) {
  lines.push("", "[dialer-interactive]");
  lines.push("exten => s,1,NoOp(Discador campanha ${DIALER_CAMPAIGN_ID} para ${DIALER_TARGET})");
  lines.push(" same => n,Answer()");
  lines.push(" same => n,Set(CDR(direction)=dialer)");
  lines.push(" same => n,Set(CDR(campaign)=${DIALER_CAMPAIGN_ID})");
  lines.push(" same => n,Set(CDR(trunk)=${TRUNK_ENDPOINT})");
  lines.push(" same => n,Set(CDR(accountcode)=${DIALER_ATTEMPT_ID})");
  lines.push(" same => n,Set(CDR(userfield)=dialer:${DIALER_ATTEMPT_ID}:answered:${DIALER_TARGET})");
  lines.push(" same => n,Set(TIMEOUT(response)=${DIALER_TIMEOUT})");
  lines.push(" same => n,Background(${DIALER_AUDIO})");
  lines.push(" same => n,WaitExten(${DIALER_TIMEOUT})");
  lines.push(" same => n,Hangup()");
  lines.push("exten => _X,1,NoOp(Discador recebeu tecla ${EXTEN})");
  lines.push(" same => n,GotoIf($[\"${EXTEN}\"=\"${DIALER_DIGIT}\"]?accepted,1)");
  lines.push(" same => n,Hangup()");
  lines.push("exten => accepted,1,NoOp(Discador aceito ${DIALER_CAMPAIGN_ID} ${DIALER_TARGET})");
  lines.push(" same => n,Set(CDR(userfield)=dialer:${DIALER_ATTEMPT_ID}:accepted:${DIALER_TARGET})");
  lines.push(" same => n,Set(CALLERID(num)=${DIALER_TARGET})");
  lines.push(" same => n,Set(CALLERID(name)=${DIALER_TARGET})");
  lines.push(" same => n,Gosub(record-call,s,1(${DIALER_TARGET},${DIALER_DESTINATION}))");
  lines.push(" same => n,UserEvent(DialerAccept,Campaign:${DIALER_CAMPAIGN_ID},Number:${DIALER_TARGET},Digit:${DIALER_DIGIT})");
  lines.push(" same => n,GotoIf($[\"${DIALER_DEST_TYPE}\"=\"queue\"]?queue)");
  lines.push(" same => n,GotoIf($[\"${DIALER_DEST_TYPE}\"=\"extension\"]?extension)");
  lines.push(" same => n,Hangup()");
  lines.push(' same => n(queue),GotoIf($["${DIALER_OVERFLOW}"!="" & "${DIALER_OVERFLOW}"!="${DIALER_DESTINATION}" & ${DIALPLAN_EXISTS(queue-${DIALER_OVERFLOW},s,1)}]?withOverflow)');
  lines.push(" same => n,Gosub(queue-${DIALER_DESTINATION},s,1)");
  lines.push(" same => n,Hangup()");
  lines.push(" same => n(withOverflow),Gosub(dialer-overflow,${DIALER_DESTINATION},1)");
  lines.push(" same => n,Hangup()");
  lines.push(" same => n(extension),ExecIf($[${DB_EXISTS(UAI_DESK/${DIALER_DESTINATION})} | ${DB_EXISTS(UAI_WRAP/${DIALER_DESTINATION})}]?Hangup(17))");
  lines.push(" same => n,Dial(${PJSIP_DIAL_CONTACTS(${DIALER_DESTINATION})}&${PJSIP_DIAL_CONTACTS(web-${DIALER_DESTINATION})},60,tTU(pbx-agent-connected))");
  lines.push(" same => n,Hangup()");
  lines.push("exten => i,1,Hangup()");
  lines.push("exten => t,1,Hangup()");
  renderDialerOverflow(lines, config.queues);
  // This context is reached only by the trusted WhatsApp originate helper after
  // recipient acceptance. No announcement, DTMF or fallback to another queue.
  lines.push("", "[dialer-whatsapp]");
  lines.push("exten => s,1,NoOp(WhatsApp ${WA_CAMPAIGN_ID} para ${WA_TARGET})");
  lines.push(" same => n,Set(CDR(direction)=outbound)");
  lines.push(" same => n,Set(CDR(campaign)=${WA_CAMPAIGN_ID})");
  lines.push(" same => n,Set(CDR(trunk)=WhatsApp)");
  lines.push(" same => n,Set(CDR(accountcode)=${WA_ATTEMPT_ID})");
  lines.push(" same => n,Set(CDR(userfield)=dialer:${WA_ATTEMPT_ID}:answered:${WA_TARGET}:whatsapp)");
  lines.push(" same => n,Gosub(record-call,s,1(${WA_TARGET},${WA_DESTINATION}))");
  lines.push(' same => n,GotoIf($["${WA_DEST_TYPE}"="extension"]?extension)');
  (config.queues || []).forEach((queue, index) => {
    lines.push(` same => n,GotoIf($["\${WA_DEST_TYPE}"="queue" & "\${WA_DESTINATION}"="${clean(queue.id)}"]?waq${index})`);
  });
  lines.push(" same => n,Hangup(21)");
  lines.push(" same => n(extension),ExecIf($[${DB_EXISTS(UAI_DESK/${WA_DESTINATION})} | ${DB_EXISTS(UAI_WRAP/${WA_DESTINATION})}]?Hangup(17))");
  lines.push(" same => n,Dial(${PJSIP_DIAL_CONTACTS(${WA_DESTINATION})}&${PJSIP_DIAL_CONTACTS(web-${WA_DESTINATION})},60,tTU(wa-agent-connected))");
  lines.push(" same => n,Hangup()");
  (config.queues || []).forEach((queue, index) => {
    lines.push(` same => n(waq${index}),Set(CDR(queue)=${clean(queue.id)})`);
    appendCapturableQueue(lines, queue, `waWait${index}`, true);
    const overflow = require('./queue-overflow').overflowQueue(queue, config);
    if (overflow) appendCapturableQueue(lines, overflow, `waOverflow${index}`, true);
    lines.push(" same => n,Hangup()");
  });
  lines.push("", "[pbx-agent-connected]");
  lines.push("exten => s,1,NoOp(Atendimento do Discador)");
  lines.push(' same => n,GotoIf($["${UAI_ATTEMPT}"=""]?done)');
  lines.push(" same => n,Set(AGENT_DEVICE=${CHANNEL(endpoint)})");
  lines.push(" same => n,Set(AGENT_EXT=${FILTER(0-9,${AGENT_DEVICE})})");
  lines.push(' same => n,GotoIf($["${AGENT_EXT}"=""]?done)');
  lines.push(' same => n,GotoIf($[${DB_EXISTS(UAI_DESK/${AGENT_EXT})} | ${DB_EXISTS(UAI_WRAP/${AGENT_EXT})}]?occupied)');
  lines.push(" same => n,Set(AGENT_RECORD=${EPOCH}|${AGENT_EXT}|${UAI_MAILING}|${UAI_LEAD}|${UAI_PHONE})");
  lines.push(' same => n,ExecIf($["${UAI_MAILING}"!="" & "${UAI_LEAD}"!=""]?Set(DB(UAI_WRAP/${AGENT_EXT})=${UAI_ATTEMPT}))');
  lines.push(" same => n,Set(DB(UAI_CONNECT/${UAI_ATTEMPT})=${AGENT_RECORD})");
  lines.push(" same => n,Set(CHANNEL(hangup_handler_push)=pbx-agent-ended,s,1(${UAI_ATTEMPT},${AGENT_RECORD}))");
  lines.push(" same => n(done),Return()");
  lines.push(" same => n(occupied),Set(GOSUB_RESULT=BUSY)");
  lines.push(" same => n,Return()");
  lines.push("", "[pbx-agent-ended]");
  lines.push("exten => s,1,Set(DB(UAI_END/${ARG1})=${ARG2}|${EPOCH})");
  lines.push(" same => n,Return()");
  lines.push("", "[wa-agent-connected]");
  lines.push("exten => s,1,NoOp(Atendente conectado ao WhatsApp ${WA_ATTEMPT_ID})");
  lines.push(" same => n,Set(CDR(accountcode)=${WA_ATTEMPT_ID})");
  lines.push(" same => n,Set(CDR(trunk)=WhatsApp)");
  lines.push(" same => n,Set(CDR(direction)=outbound)");
  lines.push(" same => n,Set(CDR(userfield)=dialer:${WA_ATTEMPT_ID}:accepted:${WA_TARGET}:whatsapp)");
  lines.push(' same => n,ExecIf($["${CHANNEL(channeltype)}"="PJSIP"]?Gosub(pbx-agent-connected,s,1))');
  lines.push(" same => n,Return()");
}

function localOutboundPrefix(config) {
  const nationalPrefix = clean(config.outbound?.nationalPrefix || "");
  const areaCode = localAreaCode(config);
  return `${nationalPrefix}${areaCode}`;
}

function nationalPrefix(config) {
  return clean(config.outbound?.nationalPrefix || "");
}

function outboundDialTarget(config) {
  const prefix = clean(config.outbound?.dialPrefix || "");
  const stripDigits = Number(config.outbound?.stripDigits) || 0;
  if (stripDigits > 0) return `${prefix}\${EXTEN:${stripDigits}}`;
  return `${prefix}\${EXTEN}`;
}

function outboundDialTargetForRule(config, rule, pattern) {
  if (clean(config.outbound?.dialPrefix || "") || Number(config.outbound?.stripDigits)) {
    return outboundDialTarget(config);
  }

  const areaCode = localAreaCode(config);
  if (rule === "local" && areaCode && config.outbound?.prependAreaCodeToLocal !== false) {
    return `${localOutboundPrefix(config)}\${EXTEN}`;
  }

  if (rule === "mobile") {
    if (pattern === "_9XXXXXXXX" && areaCode && config.outbound?.prependAreaCodeToLocal !== false) {
      return `${localOutboundPrefix(config)}\${EXTEN}`;
    }
    if (pattern === "_09XXXXXXXX" && areaCode && config.outbound?.prependAreaCodeToLocal !== false) {
      return `${localOutboundPrefix(config)}\${EXTEN:1}`;
    }
  }

  if (rule === "ddd" && pattern.startsWith("_0")) {
    if (pattern.startsWith("_055")) return `\${EXTEN:3}`;
    return "\${EXTEN}";
  }

  if (rule === "ddd" && pattern.startsWith("_55")) {
    return `\${EXTEN:2}`;
  }

  if (rule === "ddd" && nationalPrefix(config)) {
    return `${nationalPrefix(config)}\${EXTEN}`;
  }

  return "\${EXTEN}";
}

function outboundCallerIdStep(config) {
  const selected = configuredTrunks(config).find(trunk => trunk.id === selectedOutboundTrunk(config));
  const callerId = clean(selected?.mainNumber || "");
  if (!callerId) return "";
  return ` same => n,Set(CALLERID(num)=${callerId})`;
}

function outboundNumberTarget(config, number) {
  const digits = String(number || "").replace(/\D/g, "");
  let rule = "";
  let pattern = "";
  if (/^055\d{10,11}$/.test(digits)) {
    rule = "ddd";
    pattern = "_055";
  } else if (/^55\d{10,11}$/.test(digits)) {
    rule = "ddd";
    pattern = "_55";
  } else if (/^0[1-9][1-9]\d{8,9}$/.test(digits)) {
    rule = "ddd";
    pattern = "_0";
  } else if (/^[1-9][1-9]\d{8,9}$/.test(digits)) {
    rule = "ddd";
  } else if (/^09\d{8}$/.test(digits) || /^9\d{8}$/.test(digits)) {
    rule = "mobile";
    pattern = digits.startsWith("0") ? "_09XXXXXXXX" : "_9XXXXXXXX";
  } else if (/^\d{7,8}$/.test(digits)) {
    rule = "local";
  }
  // Reuse the same transformation as the generated outbound dialplan.
  return outboundDialTargetForRule(config, rule, pattern).replace(/\$\{EXTEN(?::(\d+))?\}/g, (_match, offset) => digits.slice(Number(offset) || 0));
}

function renderPjsip(config) {
  config = operationalConfig(config);
  const transportProtocol = ["udp", "tcp", "tls"].includes(config.trunk.transport) ? config.trunk.transport : "udp";
  const system = section("system", [
    "type=system",
    "threadpool_initial_size=16",
    "threadpool_auto_increment=5",
    "threadpool_idle_timeout=120",
    "threadpool_max_size=64"
  ]);
  const transport = section(`transport-${transportProtocol}`, [
    "type=transport",
    `protocol=${transportProtocol}`,
    `bind=0.0.0.0:${Number(config.trunk.port) || 5060}`,
    config.security.publicAddress ? `external_media_address=${clean(config.security.publicAddress)}` : "",
    config.security.publicAddress ? `external_signaling_address=${clean(config.security.publicAddress)}` : "",
    ...(config.security.localNetworks || []).map((network) => `local_net=${clean(network)}`),
    transportProtocol === "tls" ? "cert_file=/etc/asterisk/keys/asterisk.pem" : "",
    transportProtocol === "tls" ? "priv_key_file=/etc/asterisk/keys/asterisk.key" : ""
  ]);
  const browserTransports = section("transport-ws", [
    "type=transport",
    "protocol=ws",
    "bind=0.0.0.0:8088"
  ]);

  const extensions = config.extensions
    .map((ext) => {
      const codecs = "ulaw,alaw,g722,gsm";
      const webEndpoint = browserEndpoint(ext.number);
      return [
        section(ext.number, [
          "type=endpoint",
          `context=from-${clean(ext.number)}`,
          "disallow=all",
          `allow=${codecs}`,
          `auth=auth-${clean(ext.number)}`,
          `aors=${clean(ext.number)}`,
          "identify_by=auth_username,username",
          "direct_media=no",
          "force_rport=yes",
          "rewrite_contact=yes",
          "rtp_symmetric=yes",
          "media_use_received_transport=yes",
          "rtp_keepalive=30",
          "dtmf_mode=rfc4733",
          "device_state_busy_at=1",
          "100rel=no",
          "timers=no",
          config.security.srtpEnabled ? "media_encryption=sdes" : ""
        ]),
        section(`auth-${ext.number}`, [
          "type=auth",
          "auth_type=userpass",
          `username=${clean(ext.number)}`,
          `password=${clean(ext.secret)}`
        ]),
        section(ext.number, [
          "type=aor",
          "max_contacts=1",
          "remove_existing=yes",
          "remove_unavailable=yes",
          "qualify_frequency=25",
          "qualify_timeout=3.0",
          "support_path=yes"
        ]),
        section(webEndpoint, [
          "type=endpoint",
          `context=from-${clean(ext.number)}`,
          `callerid=${clean(ext.name || ext.number)} <${clean(ext.number)}>`,
          "disallow=all",
          "allow=ulaw,alaw",
          `auth=auth-${webEndpoint}`,
          `aors=${webEndpoint}`,
          "identify_by=username",
          "direct_media=no",
          "force_rport=yes",
          "rewrite_contact=yes",
          "rtp_symmetric=yes",
          "media_use_received_transport=yes",
          "rtp_keepalive=30",
          "dtmf_mode=rfc4733",
          "device_state_busy_at=1",
          "100rel=no",
          "timers=no",
          "webrtc=yes",
          "ice_support=yes",
          "use_avpf=yes",
          "dtls_auto_generate_cert=yes",
          "media_encryption=dtls"
        ]),
        section(`auth-${webEndpoint}`, [
          "type=auth",
          "auth_type=userpass",
          `username=${webEndpoint}`,
          `password=${clean(ext.secret)}`
        ]),
        section(webEndpoint, [
          "type=aor",
          "max_contacts=1",
          "remove_existing=yes",
          "remove_unavailable=no",
          `default_expiration=${WEB_SIP_REGISTER_EXPIRES_SECONDS}`,
          `maximum_expiration=${WEB_SIP_REGISTER_EXPIRES_SECONDS}`,
          "qualify_frequency=0",
          "support_path=yes"
        ])
      ].join("\n");
    })
    .join("\n");

  const monitor = section(monitorEndpoint(), [
    "type=endpoint",
    "context=internal",
    `callerid=Monitor PBX <${monitorEndpoint()}>`,
    "disallow=all",
    "allow=ulaw,alaw",
    `auth=auth-${monitorEndpoint()}`,
    `aors=${monitorEndpoint()}`,
    "identify_by=username",
    "direct_media=no",
    "force_rport=yes",
    "rewrite_contact=yes",
    "rtp_symmetric=yes",
    "media_use_received_transport=yes",
    "rtp_keepalive=30",
    "dtmf_mode=rfc4733",
    "100rel=no",
    "timers=no",
    "webrtc=yes",
    "ice_support=yes",
    "use_avpf=yes",
    "dtls_auto_generate_cert=yes",
    "media_encryption=dtls"
  ]) + section(`auth-${monitorEndpoint()}`, [
    "type=auth",
    "auth_type=userpass",
    `username=${monitorEndpoint()}`,
    `password=${clean(monitorSipPassword())}`
  ]) + section(monitorEndpoint(), [
    "type=aor",
    "max_contacts=2",
    "remove_existing=yes",
    "remove_unavailable=yes",
    `default_expiration=${WEB_SIP_REGISTER_EXPIRES_SECONDS}`,
    `maximum_expiration=${WEB_SIP_REGISTER_EXPIRES_SECONDS}`,
    "qualify_frequency=0",
    "support_path=yes"
  ]);

  const trunk = configuredTrunks(config)
    .filter((item) => item.active !== false && item.sipServer)
    .map((item, index) => {
      const id = trunkId(item, index);
      const registered = trunkPolicy.authMode(item) === "registration";
      return [
        section(id, [
          "type=endpoint",
          `context=${trunkPolicy.allows(item, "inbound") ? `inbound-trunk-${id}` : "inbound-blocked"}`,
          "disallow=all",
          `allow=${(item.codecs || ["alaw", "ulaw"]).join(",")}`,
          registered ? `outbound_auth=${id}-auth` : "",
          registered ? "" : "identify_by=ip",
          `aors=${id}-aor`,
          registered ? "from_user=" + clean(item.sipUser) : "",
          "from_domain=" + clean(item.sipServer),
          "direct_media=no",
          "force_rport=yes",
          "rewrite_contact=yes",
          "rtp_symmetric=yes",
          "media_use_received_transport=yes",
          "rtp_keepalive=30",
          "dtmf_mode=auto",
          "timers=no",
          config.security.srtpEnabled ? "media_encryption=sdes" : ""
        ]),
        registered ? section(`${id}-auth`, [
          "type=auth",
          "auth_type=userpass",
          `username=${clean(item.sipUser)}`,
          `password=${clean(item.sipPassword)}`
        ]) : "",
        section(`${id}-aor`, [
          "type=aor",
          `contact=sip:${clean(item.sipServer)}:${Number(item.port) || 5060}`,
          `max_contacts=${Number(item.simultaneousCalls) || 4}`,
          registered ? "" : "qualify_frequency=30"
        ]),
        section(`${id}-identify`, [
          "type=identify",
          `endpoint=${id}`,
          `match=${clean(item.sipServer)}`
        ]),
        registered ? section(`${id}-registration`, [
          "type=registration",
          `transport=transport-${transportProtocol}`,
          `outbound_auth=${id}-auth`,
          `server_uri=sip:${clean(item.sipServer)}:${Number(item.port) || 5060}`,
          `client_uri=sip:${clean(item.sipUser)}@${clean(item.sipServer)}`,
          "retry_interval=60",
          "expiration=3600"
        ]) : ""
      ].join("\n");
    })
    .join("\n") || "; Configure o tronco no painel para habilitar registro SIP.\n";

  return [
    "; Gerado pelo PBX SIP Admin. Edite pelo painel para preservar consistencia.",
    "[global]",
    "type=global",
    "user_agent=PBX-SIP-Admin",
    "",
    system,
    transport,
    browserTransports,
    extensions,
    monitor,
    trunk
  ].join("\n");
}

function renderExtensions(config) {
  const inactive = inactiveNumbers(config);
  config = operationalConfig(config, inactive);
  const perms = permissionsByExtension(config);
  const lines = [
    "; Gerado pelo PBX SIP Admin.",
    "[globals]",
    `TRUNK_ENDPOINT=${selectedOutboundTrunk(config)}`,
    `TRUNK=PJSIP/${selectedOutboundTrunk(config)}`,
    `LOCAL_AREA_CODE=${localAreaCode(config)}`,
    `OUTBOUND_PREFIX=${clean(config.outbound?.dialPrefix || "")}`,
    `OUTBOUND_STRIP=${Number(config.outbound?.stripDigits) || 0}`,
    `RECORDING_PATH=${clean(config.recording.path)}`,
    "",
    "[internal]",
    "exten => 700,1,NoOp(Teste da URA principal)",
    " same => n,Set(CDR(direction)=internal)",
    " same => n,Gosub(record-call,s,1(${CALLERID(num)},700))",
    " same => n,Goto(ivr-main,s,1)",
    "",
    "exten => _20X,1,NoOp(Chamada interna para ${EXTEN})",
    " same => n,ExecIf($[${DB_EXISTS(UAI_DESK/${EXTEN})} | ${DB_EXISTS(UAI_WRAP/${EXTEN})}]?Hangup(17))",
    " same => n,Set(CDR(direction)=internal)",
    " same => n,Gosub(record-call,s,1(${CALLERID(num)},${EXTEN}))",
    " same => n,Dial(${PJSIP_DIAL_CONTACTS(${EXTEN})}&${PJSIP_DIAL_CONTACTS(web-${EXTEN})},60,tT)",
    " same => n,Hangup()"
  ];

  for (const number of inactive) lines.push(`exten => ${clean(number)},1,Hangup(20)`);

  config.extensions.forEach((ext) => {
    lines.push(`exten => ${clean(ext.number)},1,NoOp(Chamada direta para ${clean(ext.number)})`);
    lines.push(" same => n,ExecIf($[${DB_EXISTS(UAI_DESK/${EXTEN})} | ${DB_EXISTS(UAI_WRAP/${EXTEN})}]?Hangup(17))");
    lines.push(" same => n,Set(CDR(direction)=internal)");
    lines.push(` same => n,Gosub(record-call,s,1(\${CALLERID(num)},${clean(ext.number)}))`);
    lines.push(` same => n,Dial(${extensionContactExpression(ext.number)},60,tT)`);
    lines.push(" same => n,Hangup()");
  });

  config.queues.forEach((queue, index) => {
    const number = queueDialNumber(queue, index);
    if (!number || inactive.has(number) || config.extensions.some((ext) => clean(ext.number) === number)) return;
    lines.push(`exten => ${number},1,NoOp(Chamada para fila ${clean(queue.name || queue.id)})`);
    lines.push(" same => n,Set(CDR(direction)=internal)");
    lines.push(` same => n,Gosub(record-call,s,1(\${CALLERID(num)},${number}))`);
    lines.push(` same => n,Gosub(queue-${clean(queue.id)},s,1)`);
    lines.push(" same => n,Hangup()");
  });

  lines.push("");

  config.extensions.forEach((ext) => {
    lines.push(`[from-${clean(ext.number)}]`);
    lines.push(`exten => ${ext.number},hint,PJSIP/${ext.number}`);
    lines.push("exten => _X!,1,NoOp(Disponibilidade do atendente)");
    const emergency = config.outbound?.emergencyEnabled ? (config.outbound.emergencyNumbers || []).map(clean) : [];
    for (const n of emergency) lines.push(` same => n,GotoIf($["\${EXTEN}"="${n}"]?dispatch)`);
    lines.push(` same => n,ExecIf($[\${DB_EXISTS(UAI_DESK/${clean(ext.number)})} | \${DB_EXISTS(UAI_WRAP/${clean(ext.number)})}]?Hangup(17))`);
    lines.push(` same => n(dispatch),Goto(from-ready-${clean(ext.number)},\${EXTEN},1)`);
    lines.push(`[from-ready-${clean(ext.number)}]`);
    lines.push("include => internal");
    lines.push(`include => outbound-${clean(ext.number)}`);
    lines.push("");
    lines.push(`exten => ${ext.number},hint,PJSIP/${ext.number}`);
    lines.push("");
  });

  config.extensions.forEach((ext) => {
    const extPerms = perms[ext.number] || [];
    lines.push(`[outbound-${clean(ext.number)}]`);
    if (!selectedOutboundTrunk(config)) {
      lines.push("exten => _X!,1,Hangup(21)", "");
      return;
    }
    Object.entries(config.outboundRules).forEach(([rule, data]) => {
      if (!extPerms.includes(rule)) return;
      data.patterns.forEach((pattern) => {
        lines.push(`exten => ${pattern},1,NoOp(Saida ${rule} de ${ext.number} para \${EXTEN})`);
        lines.push(" same => n,Set(CDR(direction)=outbound)");
        lines.push(" same => n,Gosub(record-call,s,1(${CALLERID(num)},${EXTEN}))");
        lines.push(" same => n,Set(CDR(trunk)=${TRUNK_ENDPOINT})");
        const callerIdStep = outboundCallerIdStep(config);
        if (callerIdStep) lines.push(callerIdStep);
        lines.push(` same => n,Dial(PJSIP/${outboundDialTargetForRule(config, rule, pattern)}@\${TRUNK_ENDPOINT},60,tT)`);
        lines.push(" same => n,Set(CDR(dialstatus)=${DIALSTATUS})");
        lines.push(" same => n,Set(CDR(hangupcause)=${HANGUPCAUSE})");
        lines.push(" same => n,NoOp(Saida ${EXTEN} via ${TRUNK_ENDPOINT}: DIALSTATUS=${DIALSTATUS} HANGUPCAUSE=${HANGUPCAUSE})");
        lines.push(" same => n,Hangup()");
      });
    });
    if (config.outbound?.emergencyEnabled) {
      (config.outbound.emergencyNumbers || []).forEach((number) => {
        lines.push(`exten => ${clean(number)},1,NoOp(Emergencia ${clean(number)} de ${ext.number})`);
        lines.push(" same => n,Set(CDR(direction)=outbound)");
        lines.push(" same => n,Gosub(record-call,s,1(${CALLERID(num)},${EXTEN}))");
        lines.push(" same => n,Set(CDR(trunk)=${TRUNK_ENDPOINT})");
        const callerIdStep = outboundCallerIdStep(config);
        if (callerIdStep) lines.push(callerIdStep);
        lines.push(` same => n,Dial(PJSIP/${outboundDialTarget(config)}@\${TRUNK_ENDPOINT},60,tT)`);
        lines.push(" same => n,Set(CDR(dialstatus)=${DIALSTATUS})");
        lines.push(" same => n,Set(CDR(hangupcause)=${HANGUPCAUSE})");
        lines.push(" same => n,NoOp(Emergencia ${EXTEN} via ${TRUNK_ENDPOINT}: DIALSTATUS=${DIALSTATUS} HANGUPCAUSE=${HANGUPCAUSE})");
        lines.push(" same => n,Hangup()");
      });
    }
    lines.push("");
  });

  lines.push("", "[inbound-trunk]");
  const inboundTrunks = configuredTrunks(config).filter(trunk => trunk.active !== false && trunkPolicy.allows(trunk, "inbound"));
  const firstInboundTrunk = inboundTrunks[0] ? trunkId(inboundTrunks[0]) : "";
  ["s", "_X!", "_+X!"].forEach((pattern) => {
    lines.push(`exten => ${pattern},1,Goto(${firstInboundTrunk ? `inbound-trunk-${firstInboundTrunk}` : "inbound-blocked"},\${EXTEN},1)`);
  });
  lines.push("", "[inbound-blocked]");
  ["s", "_X!", "_+X!"].forEach(pattern => lines.push(`exten => ${pattern},1,Hangup(21)`));

  config.inboundRoutes.filter((route) => route.active !== false).forEach((route) => {
    renderInboundDestinationContext(
      lines,
      config,
      route.id,
      route.name,
      route.trunkId || firstInboundTrunk,
      route.did || config.trunk.mainNumber || "s",
      route.destinationType,
      route.destination
    );
  });

  configuredTrunks(config)
    .filter((trunk) => trunk.active !== false && trunkPolicy.allows(trunk, "inbound"))
    .forEach((trunk, index) => {
      const id = trunkId(trunk, index);
      const inbound = inboundDestinationForTrunk(config, trunk, index);
      const contextId = `trunk-${id}`;
      renderInboundDispatch(lines, config, `inbound-trunk-${id}`, id, `inbound-route-${contextId}`);
      renderInboundDestinationContext(
        lines,
        config,
        contextId,
        `Entrada ${trunk.name || id}`,
        id,
        inbound.did,
        inbound.destinationType,
        inbound.destination
      );
    });

  if (!config.inboundRoutes.some((route) => route.id === "main" && route.active !== false)) {
    lines.push("", "[inbound-route-main]");
    lines.push("exten => s,1,Goto(ivr-main,s,1)");
    lines.push(" same => n,Hangup()");
  }

  const ivrMenus = [{ ...config.ivr, id: "main", options: config.ivr.options || [] }, ...(config.ivr.menus || [])];
  renderIvrContext(lines, config, ivrMenus[0], "main");
  ivrMenus.slice(1).forEach((menu) => {
    renderIvrContext(lines, config, menu, menu.id);
  });
  ivrMenus.forEach((menu) => {
    (menu.timeConditions || []).forEach((condition) => {
      renderTimeConditionContext(lines, condition, config);
    });
  });
  renderDialerContext(lines, config);

  lines.push("", "[crm-callback]");
  lines.push('exten => _X!,1,Set(GROUP(crm-callback)=${EXTEN})');
  lines.push(' same => n,GotoIf($[${GROUP_COUNT(${EXTEN}@crm-callback)}>1]?busy)');
  lines.push(' same => n,GotoIf($["${DB(UAI_PAUSED/${EXTEN})}"="1"]?busy)');
  lines.push(' same => n,GotoIf(${REGEX("^(INUSE|BUSY|RINGING|RINGINUSE|ONHOLD)$" ${DEVICE_STATE(PJSIP/${EXTEN})})}?busy)');
  lines.push(' same => n,GotoIf(${REGEX("^(INUSE|BUSY|RINGING|RINGINUSE|ONHOLD)$" ${DEVICE_STATE(PJSIP/web-${EXTEN})})}?busy)');
  lines.push(' same => n,Dial(${PJSIP_DIAL_CONTACTS(${EXTEN})}&${PJSIP_DIAL_CONTACTS(web-${EXTEN})},25,tT)');
  lines.push(' same => n,Hangup()');
  lines.push(' same => n(busy),Hangup(17)');
  lines.push("", "[queue-state]");
  config.extensions.forEach((extension) => {
    const number = clean(extension.number);
    if (number) lines.push(`exten => ${number},hint,PJSIP/${number}&PJSIP/${browserEndpoint(number)}`);
  });

  roster.appendCalendar(lines, config);
  lines.push("", "[queue-member]");
  lines.push("exten => _X!,1,NoOp(Membro de fila ${EXTEN} chamado por ${CALLERID(num)})");
  roster.appendMemberGate(lines, config);
  lines.push(" same => n,ExecIf($[${DB_EXISTS(UAI_DESK/${EXTEN})} | ${DB_EXISTS(UAI_WRAP/${EXTEN})}]?Hangup(17))");
  lines.push(' same => n,GotoIf($["${DB(UAI_PAUSED/${EXTEN})}"="1"]?paused)');
  lines.push(' same => n,GotoIf($["${CALLERID(num)}"="${EXTEN}"]?self)');
  lines.push(' same => n,Set(AGENT_HOOK=${IF($["${UAI_ATTEMPT}"!=""]?U(pbx-agent-connected):)})');
  lines.push(" same => n,Dial(${PJSIP_DIAL_CONTACTS(${EXTEN})}&${PJSIP_DIAL_CONTACTS(web-${EXTEN})},30,tT${AGENT_HOOK})");
  lines.push(" same => n,Hangup()");
  lines.push(" same => n(self),NoOp(Ignorando chamada da fila para o proprio ramal ${EXTEN})");
  lines.push(" same => n,Hangup(21)");
  lines.push(" same => n(paused),NoOp(Ramal pausado)");
  lines.push(" same => n,Hangup(21)");

  config.ringGroups.forEach((group) => {
    const members = group.members.map(member => `\${IF($[\${DB_EXISTS(UAI_DESK/${clean(member)})} | \${DB_EXISTS(UAI_WRAP/${clean(member)})}]?:${extensionContactExpression(member)})}`).join("&");
    const timeout = Math.min(Math.max(Number(group.timeout) || 25, 5), 300);
    lines.push("", `[ringgroup-${clean(group.id)}]`);
    lines.push("exten => s,1,NoOp(" + clean(group.name) + ")");
    if (members) lines.push(` same => n,Dial(${members},${timeout},tT)`);
    lines.push(` same => n,${finalDestinationDialplan(group)}`);
    lines.push(" same => n,Return()");
  });

  config.queues.forEach((queue) => {
    lines.push("", `[queue-${clean(queue.id)}]`);
    lines.push(`exten => s,1,NoOp(Fila ${clean(queue.name || queue.id)})`);
    lines.push(` same => n,Set(CDR(queue)=${clean(queue.id)})`);
    roster.appendQueueGate(lines, config, queue);
    appendCapturableQueue(lines, queue, "captureWait");
    const overflow = require('./queue-overflow').overflowQueue(queue, config);
    if (overflow) {
      appendCapturableQueue(lines, overflow, "overflowWait");
      lines.push(" same => n,Hangup()");
    } else {
      if (roster.enabled(config)) lines.push(" same => n,Set(__UAI_CHECK_SHIFT=)");
      lines.push(` same => n,${finalDestinationDialplan(queue)}`);
    }
    lines.push(" same => n,Return()");
  });

  lines.push("", "[pbx-capture-target]");
  config.extensions.forEach(({ number }) => {
    const target = clean(number);
    lines.push(`exten => ${target},1,Set(GROUP(pbx-capture)=${target})`);
    lines.push(` same => n,GotoIf($[\${GROUP_COUNT(${target}@pbx-capture)}>1]?done)`);
    lines.push(` same => n,GotoIf($[\${DB_EXISTS(UAI_DESK/${target})} | \${DB_EXISTS(UAI_WRAP/${target})}]?done)`);
    for (const id of [target, browserEndpoint(target)]) {
      lines.push(` same => n,GotoIf(\${REGEX("^(INUSE|BUSY|RINGING|RINGINUSE|ONHOLD)$" \${DEVICE_STATE(PJSIP/${id})})}?done)`);
    }
    lines.push(` same => n,Set(CAPTURE_PRIMARY=\${PJSIP_DIAL_CONTACTS(${target})})`);
    lines.push(` same => n,Set(CAPTURE_WEB=\${PJSIP_DIAL_CONTACTS(${browserEndpoint(target)})})`);
    lines.push(' same => n,Set(CAPTURE_CONTACTS=${CAPTURE_PRIMARY}${IF($["${CAPTURE_PRIMARY}"!="" & "${CAPTURE_WEB}"!=""]?&:)}${CAPTURE_WEB})');
    lines.push(' same => n,GotoIf($["${CAPTURE_CONTACTS}"=""]?done)');
    lines.push(' same => n,Set(CAPTURE_HOOK=${ARG1})');
    lines.push(' same => n,ExecIf($["${UAI_ATTEMPT}"!="" & "${ARG1}"=""]?Set(CAPTURE_HOOK=U(pbx-agent-connected)))');
    lines.push(" same => n,Dial(${CAPTURE_CONTACTS},20,tT${CAPTURE_HOOK})");
    lines.push(' same => n,ExecIf($["${DIALSTATUS}"="ANSWER"]?Hangup())');
    lines.push(" same => n(done),Set(GROUP(pbx-capture)=)");
    lines.push(" same => n,Return()");
  });

  lines.push("", "[record-call]");
  lines.push("exten => s,1,NoOp(Gravacao condicional)");
  if (config.recording.enabled) {
    lines.push(' same => n,GotoIf($["${RECORDING_FILE}"!=""]?done)');
    lines.push(` same => n,Set(__RECORDING_FILE=\${STRFTIME(\${EPOCH},,%Y%m%d-%H%M%S)}-\${FILTER(0-9A-Za-z_,\${UNIQUEID})}.${clean(config.recording.format)})`);
    lines.push(" same => n,Set(CDR(recordingfile)=${RECORDING_FILE})");
    // Continuous capture and completion timestamps align supervisor audio across holds.
    lines.push(` same => n,MixMonitor(${clean(config.recording.path)}/\${RECORDING_FILE},,/bin/date +%s%3N > ${clean(config.recording.path)}/\${RECORDING_FILE}.end)`);
  }
  lines.push(" same => n(done),NoOp(Gravacao pronta: ${RECORDING_FILE})");
  lines.push(" same => n,Return()");

  // This context is not included by any phone or trunk context. Only the trusted
  // originate helper supplies a one-use random token and validated parameters.
  lines.push("", "[pbx-supervision]");
  lines.push('exten => _[0-9a-f].,1,GotoIf($[${REGEX("^[0-9a-f]{32}$" ${EXTEN})}=0]?done)');
  lines.push(" same => n,Set(PBX_SPY=${DB_DELETE(UAI_SUPERVISION/${EXTEN})})");
  lines.push(' same => n,GotoIf($["${PBX_SPY}"=""]?done)');
  lines.push(" same => n,Set(CDR(userfield)=pbx-supervision)");
  lines.push(" same => n,Set(PBX_SPY_TARGET=${CUT(PBX_SPY,|,1)})");
  lines.push(" same => n,Set(PBX_SPY_OPTIONS=${CUT(PBX_SPY,|,2)})");
  lines.push(" same => n,Set(PBX_SPY_FILE=${CUT(PBX_SPY,|,3)})");
  if (config.recording.enabled) {
    lines.push(' same => n,GotoIf($["${PBX_SPY_FILE}"="" | "${PBX_SPY_OPTIONS}"="qubES"]?spy)');
    lines.push(` same => n,Set(PBX_SPY_AUDIO=${clean(config.recording.path)}/.supervision/\${PBX_SPY_FILE}.spy-\${FILTER(0-9,\${UNIQUEID})}.wav)`);
    lines.push(" same => n,MixMonitor(,r(${PBX_SPY_AUDIO}),/bin/date +%s%3N > ${PBX_SPY_AUDIO}.end)");
  }
  lines.push(" same => n(spy),ChanSpy(PJSIP/${PBX_SPY_TARGET},${PBX_SPY_OPTIONS})");
  lines.push(" same => n(done),Hangup()");

  lines.push("", "; Permissoes de saida aplicadas por contexto de ramal.");
  config.extensions.forEach((ext) => {
    (ext.permissions || []).forEach((permission) => {
      lines.push(`; ${ext.number}: ${permission}`);
    });
  });

  return require("./dialer-answer-plan").withCampaignAnswerFlows(lines.join("\n") + "\n");
}

function renderQueues(config) {
  config = operationalConfig(config);
  return require('./queue-overflow').allQueues(config)
    .map((queue) =>
      section(queue.id, [
        `musicclass=default`,
        `strategy=${clean(queue.strategy)}`,
        `autofill=yes`,
        `joinempty=yes`,
        `leavewhenempty=no`,
        `ringinuse=no`,
        `timeout=${Number(queue.timeout) || 20}`,
        `retry=3`,
        `maxlen=0`,
        `wrapuptime=5`,
        `memberdelay=0`,
        ...(queue.members || []).map((member) => {
          const number = clean(member);
          return `member => Local/${number}@queue-member/n,1,${number},hint:${number}@queue-state`;
        })
      ])
    )
    .join("\n");
}

function renderVoicemail(config) {
  return "; Caixa postal desativada neste PBX.\n[general]\n[default]\n";
}

function cdrField(name) {
  return `\${CSV_QUOTE(\${CDR(${name})})}`;
}

function renderCdr() {
  return [
    "[general]",
    "enable=yes",
    "unanswered=yes",
    "congestion=yes",
    "batch=no",
    "",
    "[csv]",
    "usegmtime=no",
    "loguniqueid=yes",
    "loguserfield=yes",
    ""
  ].join("\n");
}

function renderCdrCustom() {
  const fields = [
    "clid",
    "src",
    "dst",
    "dcontext",
    "channel",
    "dstchannel",
    "lastapp",
    "lastdata",
    "start",
    "answer",
    "end",
    "duration",
    "billsec",
    "disposition",
    "amaflags",
    "accountcode",
    "uniqueid",
    "linkedid",
    "peeraccount",
    "recordingfile",
    "trunk",
    "did",
    "queue",
    "userfield",
    "sequence",
    "direction",
    "dialstatus",
    "hangupcause"
  ];
  return ["[mappings]", `Master.csv => ${fields.map(cdrField).join(",")}`, ""].join("\n");
}

function renderRtp(config) {
  const permitted = String(process.env.PBX_WEBRTC_ICE_PERMIT || "").split(",").map(value => value.trim()).filter(Boolean);
  for (const network of permitted) {
    const [address, prefix, extra] = network.split("/");
    const family = isIP(address);
    if (!family || extra !== undefined || (prefix !== undefined && (!/^\d+$/.test(prefix) || Number(prefix) > (family === 4 ? 32 : 128)))) throw new Error("Rede de mÃƒÂ­dia ICE invÃƒÂ¡lida.");
  }
  return [
    "[general]", `rtpstart=${Number(config.security.rtpPortStart) || 10000}`, `rtpend=${Number(config.security.rtpPortEnd) || 20000}`,
    ...(permitted.length ? ["ice_deny=0.0.0.0/0", "ice_deny=::/0", ...permitted.map(network => `ice_permit=${network}`)] : []), ""
  ].join("\n");
}

function renderHttp() {
  return [
    "[general]",
    "enabled=yes",
    "bindaddr=0.0.0.0",
    "bindport=8088",
    "tlsenable=yes",
    "tlsbindaddr=0.0.0.0:8089",
    "tlscertfile=/etc/asterisk/keys/asterisk.pem",
    "tlsprivatekey=/etc/asterisk/keys/asterisk.key",
    ""
  ].join("\n");
}

function renderFirewall(config) {
  const port = Number(config.trunk.port) || 5060;
  const panelPort = Number(process.env.PORT) || 3090;
  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "# Revise as redes permitidas antes de rodar em producao.",
    "sudo ufw allow OpenSSH",
    `sudo ufw allow ${panelPort}/tcp`
  ];
  (config.security.allowedSipNetworks || []).forEach((network) => {
    lines.push(`sudo ufw allow from ${clean(network)} to any port ${port} proto ${config.trunk.transport === "tls" ? "tcp" : "udp"}`);
    lines.push(`sudo ufw allow from ${clean(network)} to any port 8088 proto tcp`);
    lines.push(`sudo ufw allow from ${clean(network)} to any port 8089 proto tcp`);
  });
  lines.push(`sudo ufw allow ${config.security.rtpPortStart}:${config.security.rtpPortEnd}/udp`);
  lines.push("sudo ufw enable");
  return lines.join("\n") + "\n";
}

function renderFail2ban() {
  return [
    "[asterisk]",
    "enabled = true",
    "filter = asterisk",
    "backend = polling",
    "action = iptables-allports[name=ASTERISK, protocol=all]",
    "logpath = /var/log/asterisk/messages.log",
    "maxretry = 5",
    "bantime = 3600",
    "findtime = 600",
    ""
  ].join("\n");
}

function renderModules() {
  return [
    "[modules]",
    "autoload=no",
    "; Modulos minimos para PBX PJSIP: reduz ruido e evita drivers legados.",
    "load = app_chanspy.so",
    "load = app_dial.so",
    "load = app_exec.so",
    "load = app_playback.so",
    "load = app_stack.so",
    "load = app_userevent.so",
    "load = app_verbose.so",
    "noload = app_voicemail.so",
    "load = app_queue.so",
    "load = app_mixmonitor.so",
    "load = app_readexten.so",
    "load = app_originate.so",
    "load = bridge_builtin_features.so",
    "load = bridge_builtin_interval_features.so",
    "load = bridge_holding.so",
    "load = bridge_native_rtp.so",
    "load = bridge_simple.so",
    "load = bridge_softmix.so",
    "load = cdr_custom.so",
    "load = chan_bridge_media.so",
    "load = chan_pjsip.so",
    "load = res_audiosocket.so",
    "load = chan_audiosocket.so",
    "load = codec_alaw.so",
    "load = codec_ulaw.so",
    "load = codec_g722.so",
    "load = codec_gsm.so",
    "load = codec_resample.so",
    "load = format_gsm.so",
    "load = format_pcm.so",
    "load = format_sln.so",
    "load = format_wav_gsm.so",
    "load = format_wav.so",
    "load = func_callerid.so",
    "load = func_channel.so",
    "load = func_cdr.so",
    "load = func_cut.so",
    "load = func_db.so",
    "load = func_devstate.so",
    "load = func_dialplan.so",
    "load = func_groupcount.so",
    "load = func_pjsip_endpoint.so",
    "load = func_pjsip_contact.so",
    "load = func_pjsip_aor.so",
    "load = func_sorcery.so",
    "load = func_strings.so",
    "load = func_logic.so",
    "load = res_security_log.so",
    "load = func_timeout.so",
    "load = pbx_config.so",
    "load = pbx_spool.so",
    "load = res_musiconhold.so",
    "load = res_pjproject.so",
    "load = res_pjsip.so",
    "load = res_pjsip_acl.so",
    "load = res_pjsip_authenticator_digest.so",
    "load = res_pjsip_caller_id.so",
    "load = res_pjsip_diversion.so",
    "load = res_pjsip_dtmf_info.so",
    "load = res_pjsip_endpoint_identifier_ip.so",
    "load = res_pjsip_endpoint_identifier_user.so",
    "load = res_pjsip_header_funcs.so",
    "load = res_pjsip_logger.so",
    "load = res_pjsip_messaging.so",
    "load = res_pjsip_mwi.so",
    "load = res_pjsip_nat.so",
    "load = res_pjsip_notify.so",
    "load = res_pjsip_outbound_authenticator_digest.so",
    "load = res_pjsip_outbound_registration.so",
    "load = res_pjsip_path.so",
    "load = res_pjsip_pubsub.so",
    "load = res_pjsip_refer.so",
    "load = res_pjsip_registrar.so",
    "load = res_pjsip_sdp_rtp.so",
    "load = res_pjsip_session.so",
    "load = res_pjsip_t38.so",
    "load = res_pjsip_transport_websocket.so",
    "load = res_crypto.so",
    "load = res_http_websocket.so",
    "load = res_clioriginate.so",
    "load = res_rtp_asterisk.so",
    "load = res_srtp.so",
    "load = res_sorcery_astdb.so",
    "load = res_sorcery_config.so",
    "load = res_sorcery_memory.so",
    "load = res_sorcery_realtime.so",
    "load = res_timing_timerfd.so",
    ""
  ].join("\n");
}

async function generateAsteriskConfigs(config, targetDir = generatedDir) {
  if (process.env.PBX_MIGRATION_TEST === "true") {
    config = structuredClone(config);
    config.trunk = {...config.trunk, active: false};
    config.trunks = (config.trunks || []).map(t => ({...t, active: false}));
    config.security.publicAddress = "";
    config.recording.path = "/var/spool/asterisk/monitor";
  }

  validateConfig(config);
  await fs.ensureDir(targetDir);
  const files = {
    "pjsip.conf": renderPjsip(config),
    "extensions.conf": renderExtensions(config),
    "queues.conf": renderQueues(config),
    "voicemail.conf": renderVoicemail(config),
    "cdr.conf": renderCdr(),
    "cdr_custom.conf": renderCdrCustom(),
    "rtp.conf": renderRtp(config),
    "http.conf": renderHttp(),
    "modules.conf": renderModules(),
    "ufw-pbx.sh": renderFirewall(config),
    "fail2ban-asterisk.local": renderFail2ban()
  };

  await Promise.all(
    Object.entries(files).map(async ([file, content]) => {
      await fs.writeFile(path.join(targetDir, file), content, "utf8");
    })
  );
  await fs.chmod(path.join(targetDir, "ufw-pbx.sh"), 0o755);
  return Object.keys(files).map((file) => path.join(targetDir, file));
}

module.exports = {
  renderRtp,
  outboundNumberTarget,
  generateAsteriskConfigs,
  renderPjsip,
  renderExtensions,
  renderQueues,
  renderModules
};
