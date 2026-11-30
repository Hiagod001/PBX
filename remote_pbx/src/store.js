const fs = require("fs-extra");
const path = require("path");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const db = require("./db");
const trunkPolicy = require("../public/trunk-policy");
const { snapshotCache } = require("./snapshot-cache");

const rootDir = path.join(__dirname, "..");
const dataDir = path.join(rootDir, "data");
const generatedDir = path.join(rootDir, "generated", "asterisk");
const ivrAudioDir = path.join(dataDir, "ivr-audio");
const configPath = path.join(dataDir, "config.json");
const usersPath = path.join(dataDir, "users.json");
const presenceHistoryPath = path.join(dataDir, "extension-presence.json");
const auditLogPath = path.join(dataDir, "recording-audit.json");

function mergeOutboundRules(config) {
  const providedRules = config.outboundRules || {};
  return Object.fromEntries(
    Object.entries(defaultConfig.outboundRules).map(([ruleName, ruleConfig]) => [
      ruleName,
      {
        ...ruleConfig,
        ...(providedRules[ruleName] || {}),
        patterns: [...new Set([...(ruleConfig.patterns || []), ...(((providedRules[ruleName] || {}).patterns || []))])]
      }
    ])
  );
}

function normalizeTrunkId(value, fallback = "trunk-operadora") {
  const clean = String(value || "").trim().replace(/[^a-zA-Z0-9_.-]/g, "-").replace(/-+/g, "-");
  return clean || fallback;
}

function normalizeTrunk(item = {}, index = 0) {
  const id = normalizeTrunkId(item.id || item.endpoint || (index === 0 ? "trunk-operadora" : `trunk-${index + 1}`), index === 0 ? "trunk-operadora" : `trunk-${index + 1}`);
  return {
    ...defaultConfig.trunk,
    ...item,
    id,
    name: String(item.name || item.label || (index === 0 ? "Operadora principal" : `Operadora ${index + 1}`)).trim(),
    port: Number(item.port) || 5060,
    transport: ["udp", "tcp", "tls"].includes(item.transport) ? item.transport : "udp",
    codecs: Array.isArray(item.codecs) ? item.codecs : String(item.codecs || "alaw,ulaw").split(",").map((codec) => codec.trim()).filter(Boolean),
    simultaneousCalls: Number(item.simultaneousCalls) || 4,
    inboundDestinationType: item.inboundDestinationType || "",
    inboundDestination: item.inboundDestination || "",
    usage: trunkPolicy.usage(item),
    authMode: trunkPolicy.authMode(item),
    active: item.active !== false
  };
}

function normalizeTrunks(config = {}) {
  const base = Array.isArray(config.trunks) && config.trunks.length ? config.trunks : [{ ...(config.trunk || {}), id: "trunk-operadora", name: "Operadora principal" }];
  const trunks = base.map((item, index) => normalizeTrunk(item, index));
  if (config.trunk && Object.keys(config.trunk).length) {
    const legacyId = normalizeTrunkId(config.trunk.id || config.outbound?.defaultTrunk || "trunk-operadora");
    const legacyIndex = trunks.findIndex((trunk) => trunk.id === legacyId);
    const current = legacyIndex >= 0 ? trunks[legacyIndex] : null;
    const main = normalizeTrunk({ ...config.trunk, id: legacyId, name: config.trunk.name || current?.name || "Operadora principal" }, Math.max(legacyIndex, 0));
    if (legacyIndex >= 0) trunks[legacyIndex] = { ...current, ...main };
    else trunks.unshift(main);
  }
  const defaultId = normalizeTrunkId(config.outbound?.defaultTrunk || config.trunk?.id || "trunk-operadora");
  return trunks
    .map((trunk, index) => ({ trunk, index }))
    .sort((left, right) => {
      if (left.trunk.id === defaultId) return -1;
      if (right.trunk.id === defaultId) return 1;
      return left.index - right.index;
    })
    .map(({ trunk }) => trunk);
}

const defaultConfig = {
  company: {
    name: "PBX Empresarial",
    timezone: "America/Sao_Paulo"
  },
  trunk: {
    mainNumber: "",
    sipUser: "",
    sipPassword: "",
    sipServer: "",
    port: 5060,
    transport: "udp",
    codecs: ["alaw", "ulaw"],
    simultaneousCalls: 4
  },
  trunks: [],
  extensions: [
    {
      number: "201",
      name: "Recepcao",
      department: "Recepcao",
      secret: "Rcp-201-8f47A2",
      voicemail: true,
      recordCalls: true,
      permissions: ["local", "mobile"],
      blockExtension: false,
      bridgeMode: false,
      temporary: false,
      monthlyQuotaValue: 0,
      monthlyQuotaMinutes: 0,
      timeoutLimit: 0,
      extensionType: "Padrao",
      dialGroup: "PADRAO",
      pickupGroup: "-",
      costCenter: "Padrao"
    },
    {
      number: "202",
      name: "Financeiro",
      department: "Financeiro",
      secret: "Fin-202-4b92C7",
      voicemail: true,
      recordCalls: true,
      permissions: ["local", "mobile", "ddd"],
      blockExtension: false,
      bridgeMode: false,
      temporary: false,
      monthlyQuotaValue: 0,
      monthlyQuotaMinutes: 0,
      timeoutLimit: 0,
      extensionType: "Padrao",
      dialGroup: "PADRAO",
      pickupGroup: "-",
      costCenter: "Padrao"
    },
    {
      number: "203",
      name: "Comercial",
      department: "Comercial",
      secret: "Com-203-5d61E9",
      voicemail: true,
      recordCalls: true,
      permissions: ["local", "mobile", "ddd"],
      blockExtension: false,
      bridgeMode: false,
      temporary: false,
      monthlyQuotaValue: 0,
      monthlyQuotaMinutes: 0,
      timeoutLimit: 0,
      extensionType: "Padrao",
      dialGroup: "PADRAO",
      pickupGroup: "-",
      costCenter: "Padrao"
    },
    {
      number: "204",
      name: "Suporte",
      department: "Suporte",
      secret: "Sup-204-3c58F1",
      voicemail: true,
      recordCalls: true,
      permissions: ["local", "mobile", "ddd"],
      blockExtension: false,
      bridgeMode: false,
      temporary: false,
      monthlyQuotaValue: 0,
      monthlyQuotaMinutes: 0,
      timeoutLimit: 0,
      extensionType: "Padrao",
      dialGroup: "PADRAO",
      pickupGroup: "-",
      costCenter: "Padrao"
    },
    {
      number: "205",
      name: "Diretoria",
      department: "Diretoria",
      secret: "Dir-205-9a73H6",
      voicemail: true,
      recordCalls: true,
      permissions: ["local", "mobile", "ddd", "international", "special"],
      blockExtension: false,
      bridgeMode: false,
      temporary: false,
      monthlyQuotaValue: 0,
      monthlyQuotaMinutes: 0,
      timeoutLimit: 0,
      extensionType: "Padrao",
      dialGroup: "PADRAO",
      pickupGroup: "-",
      costCenter: "Padrao"
    }
  ],
  inboundRoutes: [
    {
      id: "main",
      name: "Entrada principal",
      did: "",
      destinationType: "extension",
      destination: "700"
    }
  ],
  ivr: {
    id: "main",
    name: "URA principal",
    active: true,
    greeting: "custom/ura-principal",
    greetingDescription: "Bem-vindo. Digite 1 para Comercial, 2 para Financeiro, 3 para Suporte ou 0 para Recepcao.",
    invalidAudio: "",
    timeoutAudio: "",
    timeoutSeconds: 20,
    allowDirectDial: false,
    menuRepeat: 3,
    timeoutDestination: "201",
    invalidDestination: "201",
    menus: [],
    looseOptions: [],
    timeConditions: [],
    hiddenTargetCards: [],
    flowLayout: {},
    options: [
      { digit: "1", label: "Comercial", description: "Encaminha para o Comercial.", announcement: "", destinationType: "extension", destination: "203" },
      { digit: "2", label: "Financeiro", description: "Encaminha para o Financeiro.", announcement: "", destinationType: "extension", destination: "202" },
      { digit: "3", label: "Suporte", description: "Encaminha para a fila do Suporte.", announcement: "", destinationType: "queue", destination: "support" },
      { digit: "0", label: "Recepcao", description: "Encaminha para a Recepcao.", announcement: "", destinationType: "ringGroup", destination: "reception" }
    ]
  },
  ringGroups: [
    {
      id: "reception",
      name: "Grupo Recepcao",
      strategy: "ringall",
      members: ["201"],
      timeout: 25,
      fallback: "201"
    }
  ],
  queues: [
    {
      id: "support",
      number: "600",
      name: "Fila Suporte",
      strategy: "ringall",
      members: ["204"],
      timeout: 20,
      maxWait: 300,
      fallback: "201"
    }
  ],
  outboundRules: {
    local: {
      label: "Local",
      patterns: ["_XXXXXXX", "_XXXXXXXX"]
    },
    mobile: {
      label: "Celular",
      patterns: ["_9XXXXXXXX", "_09XXXXXXXX"]
    },
    ddd: {
      label: "DDD",
      patterns: [
        "_[1-9][1-9]XXXXXXXX",
        "_[1-9][1-9]XXXXXXXXX",
        "_[1-9][1-9]9XXXXXXXX",
        "_55[1-9][1-9]XXXXXXXX",
        "_55[1-9][1-9]XXXXXXXXX",
        "_0[1-9][1-9]XXXXXXXX",
        "_0[1-9][1-9]XXXXXXXXX",
        "_0[1-9][1-9]9XXXXXXXX",
        "_055[1-9][1-9]XXXXXXXX",
        "_055[1-9][1-9]XXXXXXXXX"
      ]
    },
    international: {
      label: "Internacional",
      patterns: ["_00X."]
    },
    special: {
      label: "Especiais",
      patterns: ["_0800X.", "_0300X.", "_0500X."]
    }
  },
  outbound: {
    defaultTrunk: "trunk-operadora",
    dialPrefix: "",
    stripDigits: 0,
    areaCode: "",
    prependAreaCodeToLocal: true,
    nationalPrefix: "0",
    emergencyEnabled: true,
    emergencyNumbers: ["190", "192", "193"],
    notes: "Selecione o tronco padrao e salve/aplique para as saidas usarem esse tronco."
  },
  businessHours: {
    enabled: true,
    timezone: "America/Sao_Paulo",
    weekdays: ["mon", "tue", "wed", "thu", "fri"],
    start: "08:00",
    end: "18:00",
    afterHoursDestinationType: "extension",
    afterHoursDestination: "700"
  },
  recording: {
    enabled: true,
    format: "wav",
    path: "/var/spool/asterisk/monitor"
  },
  voicemail: {
    enabled: false,
    emailDomain: "empresa.local",
    defaultPin: "123456"
  },
  security: {
    requireStrongPasswords: true,
    blockInternationalByDefault: true,
    fail2banEnabled: true,
    firewallEnabled: true,
    tlsEnabled: false,
    srtpEnabled: false,
    publicAddress: "",
    allowedSipNetworks: ["192.168.0.0/16", "10.0.0.0/8"],
    localNetworks: ["192.168.0.0/16", "10.0.0.0/8"],
    rtpPortStart: 10000,
    rtpPortEnd: 20000
  }
};

let storeInitialization = null;
function ensureStore() {
  if (!storeInitialization) {
    storeInitialization = initializeStore().catch((error) => {
      storeInitialization = null;
      throw error;
    });
  }
  return storeInitialization;
}

async function initializeStore() {
  await fs.ensureDir(dataDir);
  await fs.ensureDir(generatedDir);
  await fs.ensureDir(ivrAudioDir);

  if (!(await fs.pathExists(configPath))) {
    const initialConfig = JSON.parse(JSON.stringify(defaultConfig));
    initialConfig.extensions = initialConfig.extensions.map((extension) => ({
      ...extension,
      secret: `Ext-${extension.number}-${crypto.randomBytes(8).toString("hex")}`
    }));
    await fs.writeJson(configPath, initialConfig, { spaces: 2 });
  }

  if (!(await fs.pathExists(usersPath))) {
    const initialPassword = String(process.env.PBX_INITIAL_ADMIN_PASSWORD || "");
    if (!initialPassword) {
      throw new Error("Defina PBX_INITIAL_ADMIN_PASSWORD para criar o primeiro administrador.");
    }
    const passwordHash = await bcrypt.hash(initialPassword, 12);
    await fs.writeJson(
      usersPath,
      {
        users: [
          {
            username: "admin",
            passwordHash,
            mustChangePassword: true,
            createdAt: new Date().toISOString()
          }
        ]
      },
      { spaces: 2 }
    );
  }

  if (await db.ensureDatabase()) {
    const [databaseConfig, databaseUsers] = await Promise.all([
      db.getConfig(),
      db.getUsers()
    ]);
    if (!databaseConfig) await db.saveConfig(await readConfigJson());
    if (!databaseUsers) await db.saveUsers(await readUsersJson());
  }
}

async function readConfigJson() {
  const config = await fs.readJson(configPath);
  return normalizeConfig(config);
}

function normalizeConfig(config) {
  const extensionTemplate = defaultConfig.extensions[0];
  const trunks = normalizeTrunks(config);
  const defaultTrunk = trunkPolicy.outboundTrunk({ ...config, trunks })?.id || "";
  return {
    ...defaultConfig,
    ...config,
    trunk: { ...defaultConfig.trunk, ...(trunks[0] || {}), ...(config.trunk || {}) },
    trunks,
    outbound: { ...defaultConfig.outbound, ...(config.outbound || {}), defaultTrunk },
    ivr: { ...defaultConfig.ivr, ...(config.ivr || {}) },
    recording: { ...defaultConfig.recording, ...(config.recording || {}) },
    businessHours: { ...defaultConfig.businessHours, ...(config.businessHours || {}) },
    voicemail: { ...defaultConfig.voicemail, ...(config.voicemail || {}), enabled: false },
    security: { ...defaultConfig.security, ...(config.security || {}) },
    outboundRules: mergeOutboundRules(config),
    extensions: (config.extensions || defaultConfig.extensions).map((extension) => ({
      ...extensionTemplate,
      ...extension,
      voicemail: false
    }))
  };
}

async function loadConfig() {
  await ensureStore();
  const databaseConfig = await db.getConfig();
  if (databaseConfig) return normalizeConfig(databaseConfig);
  return readConfigJson();
}

const configCache = snapshotCache(loadConfig, { ttlMs: Math.max(0, Number(process.env.PBX_CONFIG_CACHE_MS || 1000)) });

async function getConfig() {
  return configCache.read();
}

async function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeJson(temporaryPath, value, { spaces: 2 });
  await fs.move(temporaryPath, filePath, { overwrite: true });
}

async function saveConfig(config, previous = null) {
  await ensureStore();
  const merged = normalizeConfig(config);
  const databaseEnabled = await db.ensureDatabase();
  if (databaseEnabled) {
    await db.saveConfig(merged, previous ? normalizeConfig(previous) : null);
    configCache.invalidate();
  }
  try {
    await writeJsonAtomic(configPath, merged);
  } catch (error) {
    if (!databaseEnabled) throw error;
    console.warn(`[store] Configuracao salva no PostgreSQL, mas o espelho JSON falhou: ${error.message}`);
  }
  configCache.invalidate();
  return merged;
}

async function readUsersJson() {
  return fs.readJson(usersPath);
}

async function getUsers() {
  await ensureStore();
  const databaseUsers = await db.getUsers();
  return databaseUsers || readUsersJson();
}

async function saveUsers(users) {
  await ensureStore();
  const databaseEnabled = await db.ensureDatabase();
  if (databaseEnabled) await db.saveUsers(users);
  try {
    await writeJsonAtomic(usersPath, users);
  } catch (error) {
    if (!databaseEnabled) throw error;
    console.warn(`[store] Usuarios salvos no PostgreSQL, mas o espelho JSON falhou: ${error.message}`);
  }
}

async function readPresenceHistory() {
  await ensureStore();
  const databaseHistory = await db.readPresenceHistory();
  if (databaseHistory) return databaseHistory;
  if (!(await fs.pathExists(presenceHistoryPath))) return { events: [] };
  return fs.readJson(presenceHistoryPath).catch(() => ({ events: [] }));
}

async function appendPresenceEvents(events = []) {
  const cleanEvents = events.filter(Boolean);
  if (!cleanEvents.length) return;
  await ensureStore();
  if (await db.appendPresenceEvents(cleanEvents)) return;
  const history = await readPresenceHistory();
  history.events = [...(history.events || []), ...cleanEvents].slice(-100000);
  await fs.writeJson(presenceHistoryPath, history, { spaces: 2 });
}

async function readAuditLog() {
  const result=await readAuditPage({pageSize:100});return {events:result.events};
}

let auditFileLock = Promise.resolve();
const auditJournalPath = path.join(dataDir, 'audit-journal.ndjson');
async function writeRecordingAuditEvent(event) {
  const saved={...event,accessedAt:event.accessedAt||new Date().toISOString()};
  try { if(await db.writeRecordingAuditEvent(saved))return; }
  catch(error){console.error('[audit] Banco indisponível; salvando no diário local:',error.message);}
  const operation=auditFileLock.catch(()=>{}).then(async()=>{
    await fs.ensureDir(dataDir);
    await fs.appendFile(auditJournalPath,JSON.stringify(saved)+'\n',{mode:0o600});
  });
  auditFileLock=operation;await operation;
}
async function readAuditPage(input = {}) {
  const {filters,matches}=require('./audit-query');const f=filters(input);
  await auditFileLock;
  const local=[];
  if(await fs.pathExists(auditJournalPath)) {
    const lines=require('node:readline').createInterface({input:require('node:fs').createReadStream(auditJournalPath),crlfDelay:Infinity});
    for await(const line of lines) {if(line.trim()) {try{local.push(JSON.parse(line));}catch{console.error('[audit] Linha inválida no diário local');}}}
  }
  let database,storageWarning='';
  try{database=await db.readAuditPage(f,local.length);}catch{storageWarning='Banco indisponível: mostrando somente os registros locais.';}
  if(!database&&await fs.pathExists(auditLogPath)){const legacy=await fs.readJson(auditLogPath);local.push(...(legacy.events||[]));}
  const matching=local.filter(e=>matches(e,f));
  let events=database?.events||[],total=(database?.total||0)+matching.length;
  if(local.length||!database) events=[...events,...matching].sort((a,b)=>Date.parse(b.accessedAt||b.at)-Date.parse(a.accessedAt||a.at)).slice((f.page-1)*f.pageSize,f.page*f.pageSize);
  return {events,meta:{page:f.page,pageSize:f.pageSize,total,pages:Math.max(1,Math.ceil(total/f.pageSize)),storageWarning}};
}

async function getReportCdrRows(filters = {}) {
  await ensureStore();
  return db.getCdrRows(filters);
}

module.exports = {
  rootDir,
  dataDir,
  generatedDir,
  ivrAudioDir,
  configPath,
  usersPath,
  presenceHistoryPath,
  auditLogPath,
  defaultConfig,
  normalizeConfig,
  ensureStore,
  getConfig,
  saveConfig,
  getUsers,
  saveUsers,
  readPresenceHistory,
  appendPresenceEvents,
  readAuditLog,
  readAuditPage,
  writeRecordingAuditEvent,
  getReportCdrRows
};
