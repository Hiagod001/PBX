const { isIP } = require("node:net");
const safeIdPattern = /^[a-zA-Z0-9_.-]+$/;
const extensionPattern = /^\d{2,8}$/;
const trunkPolicy = require("../public/trunk-policy");
const { validOverrides } = require("./queue-pause-policy");

function invalidCharacters(value) {
  return /[;\r\n\0]/.test(String(value || ""));
}

function validSipNetwork(value) {
  if (typeof value !== "string" || value.includes("%")) return false;
  const parts = value.split("/");
  const family = isIP(parts[0]);
  if (!family || parts.length > 2) return false;
  return parts.length === 1 || (/^(0|[1-9]\d{0,2})$/.test(parts[1]) && Number(parts[1]) <= (family === 4 ? 32 : 128));
}

function validRecordingPath(value) {
  const recordingPath = String(value || "").trim();
  if (!recordingPath || recordingPath.length > 240) return false;
  if (!/^\/[a-zA-Z0-9_./-]+$/.test(recordingPath)) return false;
  return !recordingPath.split("/").includes("..");
}

function validateConfig(config) {
  require("./roster").validateRoster(config?.roster);
  const issues = [];
  const add = (message) => issues.push(message);
  const unique = (values, label) => {
    const seen = new Set();
    values.filter(Boolean).forEach((value) => {
      if (seen.has(value)) add(`${label} duplicado: ${value}`);
      seen.add(value);
    });
  };

  if (!config || typeof config !== "object" || Array.isArray(config)) add("Configuracao invalida");

  const networks = config?.security?.allowedSipNetworks;
  if (networks !== undefined && (!Array.isArray(networks) || !networks.every(validSipNetwork))) {
    add("Em Redes SIP permitidas, informe IPs ou redes válidos, separados por vírgula. Exemplo: 192.168.1.10, 10.0.0.0/24.");
  }

  const extensions = Array.isArray(config?.extensions) ? config.extensions : [];
  const extensionNumbers = extensions.map((extension) => String(extension.number || "").trim());
  unique(extensionNumbers, "Ramal");
  extensions.forEach((extension, index) => {
    const number = extensionNumbers[index];
    if (!extensionPattern.test(number)) add(`Numero de ramal invalido na posicao ${index + 1}`);
    if (invalidCharacters(extension.name)) add(`Nome invalido no ramal ${number || index + 1}`);
    if (invalidCharacters(extension.secret) || String(extension.secret || "").length > 160) add(`Senha SIP invalida no ramal ${number || index + 1}`);
  });

  const trunks = Array.isArray(config?.trunks) && config.trunks.length ? config.trunks : config?.trunk ? [config.trunk] : [];
  const trunkIds = trunks.map((trunk, index) => String(trunk.id || (index === 0 ? "trunk-operadora" : "")).trim());
  unique(trunkIds, "Identificador de tronco");
  trunks.forEach((trunk, index) => {
    const id = trunkIds[index];
    if (!safeIdPattern.test(id)) add(`Identificador de tronco invalido: ${id || index + 1}`);
    if (!["both", "inbound", "outbound"].includes(trunkPolicy.usage(trunk))) add(`Uso do tronco ${id} inválido. Escolha entrada, saída ou ambos.`);
    if (!["registration", "ip"].includes(trunkPolicy.authMode(trunk))) add(`Autenticação do tronco ${id} inválida. Escolha usuário e senha ou endereço IP.`);
    if (invalidCharacters(trunk.sipServer) || invalidCharacters(trunk.sipUser) || invalidCharacters(trunk.sipPassword)) add(`Dados SIP invalidos no tronco ${id}`);
    const port = Number(trunk.port || 5060);
    if (!Number.isInteger(port) || port < 1 || port > 65535) add(`Porta invalida no tronco ${id}`);
  });

  const queues = Array.isArray(config?.queues) ? config.queues : [];
  const queueIds = queues.map((queue) => String(queue.id || "").trim());
  unique(queueIds, "Identificador de fila");
  queues.forEach((queue, index) => {
    const id = queueIds[index];
    if (queue.pauseLimits !== undefined && !validOverrides(queue.pauseLimits)) {
      add(`Limites de pausa da fila ${id}: informe minutos inteiros entre 0 e 1440 para os motivos disponíveis.`);
    }
    if (!safeIdPattern.test(id)) add(`Identificador de fila invalido: ${id || index + 1}`);
    (queue.members || []).forEach((member) => {
      if (!extensionPattern.test(String(member || ""))) add(`Membro invalido na fila ${id}`);
    });
  });

  const menus = [config?.ivr, ...((config?.ivr?.menus || []))].filter(Boolean);
  const menuIds = menus.map((menu, index) => String(index === 0 ? menu.id || "main" : menu.id || "").trim());
  unique(menuIds.map((id) => id.toLowerCase()), "Identificador de URA");
  const conditions = menus.flatMap((menu) => menu.timeConditions || []);
  unique(conditions.map((c) => String(c.id || "").toLowerCase()), "Identificador de horário");
  const byCondition = new Map(conditions.map((c) => [c.id, c]));
  const targets = {
    extension: new Set([...extensionNumbers, "700"]), ivr: new Set(menuIds), queue: new Set(queueIds),
    ringGroup: new Set((config?.ringGroups || []).map((g) => g.id)), trunk: new Set(trunkIds),
    timeCondition: new Set(byCondition.keys())
  };
  function checkTarget(type, value, location) {
    if (!value || type === "none" || type === "voicemail") return;
    if (!targets[type || "extension"]?.has(String(value))) add(`${location}: destino não encontrado (${value}).`);
  }
  const visiting = new Set(), checked = new Set();
  function visitCondition(id) {
    if (visiting.has(id)) { add(`O horário ${id} forma um ciclo sem atendimento. Escolha outro destino.`); return; }
    if (checked.has(id) || !byCondition.has(id)) return;
    visiting.add(id);
    const c = byCondition.get(id);
    for (const b of ["in", "out"]) {
      checkTarget(c[b+"DestinationType"], c[b+"Destination"], `Horário ${c.name || id}`);
      if (c[b+"DestinationType"] === "timeCondition") visitCondition(c[b+"Destination"]);
    }
    visiting.delete(id);
    checked.add(id);
  }
  for (const id of byCondition.keys()) visitCondition(id);
  menus.forEach((menu, index) => {
    const id = menuIds[index];
    if (!safeIdPattern.test(id)) add(`Identificador de URA invalido: ${id || index + 1}`);
    const digits = (menu.options || []).map((option) => String(option.digit || "").trim()).filter(Boolean);
    unique(digits, `Opcao da URA ${id}`);
    for (const opt of menu.options || []) checkTarget(opt.destinationType, opt.destination, `URA ${id}, tecla ${opt.digit}`);
    digits.forEach((digit) => {
      if (!/^[0-9#*]$/.test(digit)) add(`Opcao invalida na URA ${id}: ${digit}`);
    });
    (menu.timeConditions || []).forEach((condition) => {
      if (!safeIdPattern.test(String(condition.id || ""))) add(`Identificador de horario invalido na URA ${id}`);
      for (const window of condition.windows || []) {
        const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
        if (!validTime.test(window.start) || !validTime.test(window.end)) {
          add(`Informe o início e o fim de cada período em ${condition.name || condition.id}.`);
        }
      }
    });
  });

  const finalDestinations = [...queues, ...(config?.ringGroups || [])];
  finalDestinations.forEach((item) => {
    if (item.fallbackType === "queue" && !queueIds.includes(String(item.fallback))) add(`Fila de destino final nao encontrada: ${item.fallback}`);
    if (item.fallbackType && !["none", "queue", "queues", "extension"].includes(item.fallbackType)) add(`Tipo de destino final invalido: ${item.fallbackType}`);
    if(item.fallbackType === "queues") {
      if(!queues.includes(item) || !Array.isArray(item.overflowQueues) || !item.overflowQueues.length) add("Selecione ao menos uma fila para o transbordo simultâneo.");
      else {
        unique(item.overflowQueues, "Fila de transbordo");
        for(const id of item.overflowQueues) if(id===item.id || !queueIds.includes(id)) add(`Destino de transbordo inválido na fila ${item.name || item.id}.`);
      }
      if(queueIds.includes(`overflow-${item.id}`)) add("O código interno de transbordo já está em uso por outra fila.");
      if(!Number.isInteger(Number(item.overflowMaxWait || 300)) || Number(item.overflowMaxWait || 300)<1 || Number(item.overflowMaxWait || 300)>86400) add("A espera do transbordo deve estar entre 1 e 86400 segundos.");
    }
  });
  queues.forEach((queue) => {
    const visited = new Set();
    let current = queue;
    while (current?.fallbackType === "queue") {
      if (visited.has(current.id)) {
        add(`Ciclo no destino final da fila ${queue.id}. Escolha outra fila ou Nenhum.`);
        break;
      }
      visited.add(current.id);
      current = queues.find((item) => item.id === current.fallback);
    }
  });

  const routes = Array.isArray(config?.inboundRoutes) ? config.inboundRoutes : [];
  unique(routes.map((route) => route.id), "Identificador de rota de entrada");
  const routeMatches = [];
  routes.forEach((route) => {
    if (!safeIdPattern.test(String(route.id || ""))) add("Identificador de rota de entrada invalido");
    if (route.trunkId && !trunkIds.includes(route.trunkId)) add(`Tronco da rota ${route.name || route.id} nao encontrado`);
    const routeTrunk = trunks.find((trunk, index) => trunkIds[index] === (route.trunkId || trunkIds[0]));
    if (route.active !== false && routeTrunk && !trunkPolicy.allows(routeTrunk, "inbound")) add(`O tronco da rota ${route.name || route.id} está configurado somente para saída.`);
    if (!/^\+?\d{1,32}$/.test(String(route.did || "")) && route.did) add(`DID invalido na rota ${route.name || route.id}. Use apenas o numero recebido.`);
    if (route.active !== false) routeMatches.push(`${route.trunkId || trunkIds[0]}:${route.did || "*"}`);
  });
  unique(routeMatches, "Numero de entrada no mesmo tronco");

  if (!validRecordingPath(config?.recording?.path)) {
    add("Caminho de gravacao invalido. Use um caminho absoluto sem espacos, delimitadores ou segmentos '..'.");
  }

  if (issues.length) {
    const error = new Error(issues.slice(0, 8).join("; "));
    error.status = 400;
    error.issues = issues;
    throw error;
  }
  return config;
}

module.exports = { validateConfig };
