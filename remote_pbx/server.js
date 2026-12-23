const { inactiveNumbers, operationalConfig } = require("./src/extension-activity");
const auditTrail = require("./src/audit-trail");
const accessPolicy = require("./public/access-policy");
require("dotenv").config();
require("express-async-errors");

const fs = require("fs-extra");
const path = require("path");
const bcrypt = require("bcryptjs");
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const morgan = require("morgan");
const multer = require("multer");
const { exec, execFile } = require("child_process");
const { promisify } = require("util");
const crypto = require("crypto");
const { staticCacheHeaders, privateApiHeaders } = require("./src/http-cache");
const { buildReportPdf } = require("./src/report-pdf");
const { historyStart, historyFilters, keepHistoryTime } = require("./src/call-history");
const crmDialer = require("./src/crm-dialer");
const idleReport = require("./src/idle-report");
const callOutcomes = require("./src/call-outcomes");
const { whatsappTrunk, matchesWhatsAppTrunk } = require("./src/whatsapp-trunk");
const { WhatsAppDialer, whatsappCallFile, whatsappNumber } = require("./src/whatsapp-dialer");
const trunkPolicy = require("./public/trunk-policy");

const {
  ensureStore,
  getConfig,
  saveConfig,
  getUsers,
  saveUsers,
  generatedDir,
  ivrAudioDir,
  readPresenceHistory: readStoredPresenceHistory,
  appendPresenceEvents: appendStoredPresenceEvents,
  readAuditPage,
  writeRecordingAuditEvent,
  getReportCdrRows
} = require("./src/store");
const { generateAsteriskConfigs, outboundNumberTarget } = require("./src/asterisk");
const { validateConfig } = require("./src/validation");
const { monitorSipPassword } = require("./src/runtime-secrets");

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);
const app = express();
const port = Number(process.env.PORT) || 3090;
const host = process.env.HOST || (process.env.NODE_ENV === "production" ? "127.0.0.1" : "0.0.0.0");
const playbackAudioExtensions = new Set([".wav", ".gsm", ".ulaw", ".alaw", ".sln16", ".mp3"]);
const browserRecordingExtensions = new Set([".wav", ".mp3", ".gsm"]);
const { isSupervisionCall, unifiedRecording } = require("./src/supervision-recording");
const extensionPresence = new Map();
const extensionIdleSince = new Map();
const protocolCounterPath = path.join(__dirname, "data", "call-protocol.json");
const callProtocolsPath = path.join(__dirname, "data", "call-protocols.json");
const extensionPausePath = path.join(__dirname, "data", "extension-pauses.json");
const extensionPauseHistoryPath = path.join(__dirname, "data", "extension-pause-history.json");
const dialerCampaignsPath = path.join(__dirname, "data", "dialer-campaigns.json");
const campaignStore = require("./src/dialer-store").dialerStore(dialerCampaignsPath);
const dialerOutgoingDir = path.join(__dirname, "data", "dialer-outgoing");
const dialerSpoolDir = process.env.ASTERISK_DIALER_SPOOL_DIR || "/var/spool/asterisk/outgoing";
const dialerArchiveDir = process.env.ASTERISK_DIALER_ARCHIVE_DIR || "/var/spool/asterisk/outgoing_done";
const { pauseReasons, extensionPauseLimit } = require("./src/queue-pause-policy");
const spaRoutes = new Set([
  "/", "/resume", "/resumo", "/overview", "/reports", "/relatorios", "/monitor", "/status",
  "/trunk", "/troncos", "/extensions", "/ramais", "/routes", "/rotas", "/routing", "/ura", "/ivr",
  "/agenda", "/dialer", "/discador", "/audios", "/audios-ura", "/queues", "/filas", "/escalas", "/logs", "/security", "/seguranca",
  "/audit", "/auditoria", "/users", "/usuarios"
]);
let protocolCounterLock = Promise.resolve();
let protocolEventLock = Promise.resolve();
let protocolRequestLock = Promise.resolve();
let dialerStoreLock = Promise.resolve();
let cdrImportRunning = false;
let databaseBackupRunning = false;
let logRotationRunning = false;
let configMutationLock = Promise.resolve();
let pbxStatusCache = { revision: "", expiresAt: 0, value: null, pending: null };
let reportCallsCache = { revision: "", expiresAt: 0, value: null, pending: null };
let recordingIndexCache = { key: "", expiresAt: 0, value: null, pending: null };

function withConfigMutationLock(task) {
  const current = configMutationLock.then(task, task);
  configMutationLock = current.catch(() => {});
  return current;
}

function databaseConnectionString() {
  return process.env.PBX_DATABASE_URL || process.env.DATABASE_URL || process.env.PG_CONNECTION_STRING || "";
}

function sessionStore() {
  const conString = databaseConnectionString();
  if (!conString) {
    console.warn("[session] PostgreSQL nao configurado; sessoes serao mantidas somente em memoria.");
    return undefined;
  }
  return new PgSession({
    conString,
    tableName: "pbx_sessions",
    createTableIfMissing: true,
    pruneSessionInterval: 15 * 60
  });
}

function sessionSecret() {
  const configured = String(process.env.SESSION_SECRET || "");
  if (configured.length >= 32) return configured;
  if (process.env.NODE_ENV === "production") throw new Error("SESSION_SECRET precisa ter pelo menos 32 caracteres em producao.");
  console.warn("[session] Use SESSION_SECRET com pelo menos 32 caracteres fora do ambiente local.");
  return configured || "dev-secret-change-me";
}

function requestIsLoopback(req) {
  const address = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
  return address === "127.0.0.1" || address === "::1";
}

function trustedProxySetting() {
  const configured = String(process.env.PBX_TRUST_PROXY || "").trim();
  if (!configured) return false;
  if (configured === "loopback") return "loopback";
  return configured.split(",").map((item) => item.trim()).filter(Boolean);
}

function enforceHttps(req, res, next) {
  const configured = String(process.env.PBX_REQUIRE_HTTPS || "").toLowerCase();
  const required = configured === "true" || (process.env.NODE_ENV === "production" && configured !== "false");
  if (!required || req.secure || requestIsLoopback(req)) return next();
  const publicUrl = String(process.env.PBX_PUBLIC_URL || "").replace(/\/$/, "");
  if ((req.method === "GET" || req.method === "HEAD") && publicUrl.startsWith("https://")) {
    return res.redirect(308, `${publicUrl}${req.originalUrl}`);
  }
  return res.status(426).json({ error: "Use a conexao HTTPS oficial do PBX" });
}

async function runMaintenanceScript(scriptName, timeout) {
  const scriptPath = path.join(__dirname, "scripts", scriptName);
  const { stdout, stderr } = await execFileAsync(process.execPath, [scriptPath], {
    cwd: __dirname,
    timeout,
    maxBuffer: 1024 * 1024
  });
  return `${stdout || ""}${stderr || ""}`.trim();
}

function startMaintenanceJobs() {
  const cdrInterval = Number(process.env.PBX_CDR_IMPORT_INTERVAL_MS || 60000);
  if (cdrInterval > 0) {
    const importCdr = async () => {
      if (cdrImportRunning) return;
      cdrImportRunning = true;
      try {
        const output = await runMaintenanceScript("import-cdr.js", 5 * 60 * 1000);
        if (output && !/: 0 linhas\.?$/i.test(output)) console.log(`[cdr] ${output}`);
      } catch (error) {
        console.error(`[cdr] Falha na importacao incremental: ${error.message}`);
      } finally {
        cdrImportRunning = false;
      }
    };
    setTimeout(importCdr, 5000).unref();
    setInterval(importCdr, Math.max(cdrInterval, 15000)).unref();
  }

  const backupIntervalHours = Number(process.env.PBX_BACKUP_INTERVAL_HOURS || 24);
  if (databaseConnectionString() && Number.isFinite(backupIntervalHours) && backupIntervalHours > 0) {
    const backupDatabase = async () => {
      if (databaseBackupRunning) return;
      databaseBackupRunning = true;
      try {
        const output = await runMaintenanceScript("backup-db.js", 20 * 60 * 1000);
        if (output) console.log(`[backup] ${output}`);
      } catch (error) {
        console.error(`[backup] Falha no backup do PostgreSQL: ${error.message}`);
      } finally {
        databaseBackupRunning = false;
      }
    };
    setTimeout(backupDatabase, 30000).unref();
    setInterval(backupDatabase, Math.max(backupIntervalHours, 1 / 60) * 60 * 60 * 1000).unref();
  }

  const rotateLogs = async () => {
    if (logRotationRunning) return;
    logRotationRunning = true;
    try {
      const output = await runMaintenanceScript("rotate-pbx-logs.js", 10 * 60 * 1000);
      if (output) console.log(`[logs] ${output}`);
    } catch (error) {
      console.error(`[logs] Falha na rotacao dos logs do PBX: ${error.message}`);
    } finally {
      logRotationRunning = false;
    }
  };
  setTimeout(rotateLogs, 60000).unref();
  setInterval(rotateLogs, 6 * 60 * 60 * 1000).unref();
}

function protocolYear(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.TZ || "America/Sao_Paulo",
    year: "numeric"
  }).format(date);
}

let localDateFormatter;
let localDateFormatterZone;
function localDateKey(date = new Date()) {
  const timeZone = process.env.TZ || "America/Sao_Paulo";
  if (!localDateFormatter || localDateFormatterZone !== timeZone) {
    localDateFormatter = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit"
    });
    localDateFormatterZone = timeZone;
  }
  return localDateFormatter.format(date);
}

async function allocateCallProtocol() {
  protocolCounterLock = protocolCounterLock.catch(() => {}).then(async () => {
    const year = protocolYear();
    const current = (await fs.readJson(protocolCounterPath).catch((error) => {
      if (error.code === "ENOENT") return {};
      throw error;
    })) || {};
    const next = Number(current[year] || 0) + 1;
    current[year] = next;
    await fs.ensureDir(path.dirname(protocolCounterPath));
    const temporary = `${protocolCounterPath}.${process.pid}.tmp`;
    await fs.writeJson(temporary, current, { spaces: 2, mode: 0o600 });
    await fs.rename(temporary, protocolCounterPath);
    return `${year}${String(next).padStart(6, "0")}`;
  });
  return protocolCounterLock;
}

async function readCallProtocolEvents() {
  const payload = (await fs.readJson(callProtocolsPath).catch((error) => {
    if (error.code === "ENOENT") return {};
    throw error;
  })) || {};
  const since = await historyStart();
  return Array.isArray(payload.events) ? payload.events.filter((event) => keepHistoryTime(event.createdAt, since)) : [];
}

async function recordCallProtocolEvent(event) {
  protocolEventLock = protocolEventLock.catch(() => {}).then(async () => {
    const current = await readCallProtocolEvents();
    const now = Date.now();
    const cutoff = now - 35 * 24 * 60 * 60 * 1000;
    const events = [
      ...current.filter((item) => (parseFlexibleDate(item.createdAt)?.getTime() || now) >= cutoff),
      {
        protocol: String(event.protocol || ""),
        extension: String(event.extension || "").replace(/[^\d]/g, ""),
        direction: String(event.direction || ""),
        number: String(event.number || "").replace(/[^\d#*]/g, ""),
        requestId: String(event.requestId || ""),
        createdAt: new Date(now).toISOString()
      }
    ].filter((item) => item.protocol).slice(-20000);
    await fs.ensureDir(path.dirname(callProtocolsPath));
    const temporary = `${callProtocolsPath}.${process.pid}.tmp`;
    await fs.writeJson(temporary, { events }, { spaces: 2, mode: 0o600 });
    await fs.rename(temporary, callProtocolsPath);
    return events[events.length - 1];
  });
  return protocolEventLock;
}

function allocateProtocolEvent(input) {
  const operation = protocolRequestLock.catch(() => {}).then(async () => {
    if (input.requestId) {
      const events = await readCallProtocolEvents();
      const existing = events.find(event => event.extension === input.extension && event.requestId === input.requestId);
      if (existing) {
        if (existing.number !== input.number || existing.direction !== input.direction) throw Object.assign(new Error("Identificador de chamada já utilizado."), { status: 409 });
        return existing;
      }
    }
    const protocol = await allocateCallProtocol();
    return recordCallProtocolEvent({ ...input, protocol });
  });
  protocolRequestLock = operation;
  return operation;
}

async function readExtensionPauses() {
  try { return await fs.readJson(extensionPausePath); }
  catch (error) { if (error.code !== "ENOENT") throw error; return {}; }
}

async function readExtensionPauseHistory() {
  const payload = (await fs.readJson(extensionPauseHistoryPath).catch(() => ({ events: [] }))) || {};
  return { events: Array.isArray(payload.events) ? payload.events : [] };
}

async function appendExtensionPauseHistory(event) {
  const history = await readExtensionPauseHistory();
  history.events.push(event);
  history.events = history.events.slice(-50000);
  await fs.ensureDir(path.dirname(extensionPauseHistoryPath));
  await fs.writeJson(extensionPauseHistoryPath, history, { spaces: 2 });
}

function normalizePauseReason(reason) {
  const text = String(reason || "").trim();
  return pauseReasons.has(text) ? text : "Cafezinho";
}

const pauseLimitsFile = path.join(__dirname, "data", "pause-limits.json");
async function readPauseLimits() {
  try { return await fs.readJson(pauseLimitsFile); }
  catch (error) { if (error.code !== "ENOENT") throw error; return {}; }
}
function pauseExpired(record, now = Date.now()) {
  return Boolean(record?.deadline && Date.parse(record.deadline) <= now);
}

let pauseMutation = Promise.resolve();
let monitorSpyOwner = null;
function updateExtensionPause(number, paused, reason = "", { requireAvailable = false, expectedPauseId, adminRelease = false } = {}) {
  const operation = pauseMutation.catch(() => {}).then(async () => {
    const record = (await readExtensionPauses())[number];
    if (record?.paused && paused) throw Object.assign(new Error("O ramal já está em pausa."), { status: 409 });
    if (!paused && pauseExpired(record) && !adminRelease) {
      throw Object.assign(new Error("Limite de pausa atingido. Peça a um gestor autorizado para liberar seu ramal."), { status: 409 });
    }
    let limit = 0;
    if (paused) {
      const config = await getConfig();
      const status = await readPbxStatus(config, { fresh: true });
      if (channelsOwnedByExtension(status, config, number).length) {
        const error = new Error("Encerre a ligação antes de colocar o ramal em pausa.");
        error.status = 409;
        throw error;
      }
      if (requireAvailable && !status.extensions.some(ext => String(ext.number) === number && ext.captureReady)) {
        throw Object.assign(new Error("O ramal já está em pausa ou deixou de estar disponível."), { status: 409 });
      }
      limit = extensionPauseLimit(config.queues || [], number, normalizePauseReason(reason), await readPauseLimits());
    }
    if (expectedPauseId !== undefined) {
      const current = (await readExtensionPauses())[number];
      if (!current?.paused || !expectedPauseId || (current.pauseId || current.startedAt) !== expectedPauseId) {
        throw Object.assign(new Error("A pausa mudou. Atualize o monitor e confira o ramal."), { status: 409 });
      }
    }
    const output = await runAsteriskControl(paused ? "queue-pause" : "queue-unpause", number, { reason });
    const pause = await setExtensionPause(number, paused, reason, limit);
    pbxStatusCache = { revision: "", expiresAt: 0, value: null, pending: null };
    return { output, pause, previousPause: record || null, changedAt: new Date().toISOString() };
  });
  pauseMutation = operation;
  return operation;
}

async function setExtensionPause(number, paused, reason = "", limit = 0) {
  const key = String(number || "").replace(/[^\d]/g, "");
  if (!key) return null;
  const pauses = await readExtensionPauses();
  if (paused) {
    pauses[key] = {
      pauseId: pauses[key]?.pauseId || `pause-${Date.now()}-${key}`,
      paused: true,
      deadline: limit ? new Date(Date.now() + limit * 60000).toISOString() : null,
      reason: normalizePauseReason(reason),
      startedAt: pauses[key]?.startedAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
  } else {
    const current = pauses[key];
    if (current?.paused) {
      const endedAt = new Date();
      const started = parseFlexibleDate(current.startedAt) || endedAt;
      await appendExtensionPauseHistory({
        id: current.pauseId || `pause-${Date.now()}-${key}`,
        extension: key,
        reason: current.reason || "Pausa",
        startedAt: started.toISOString(),
        endedAt: endedAt.toISOString(),
        durationSeconds: Math.max(0, Math.round((endedAt.getTime() - started.getTime()) / 1000))
      });
    }
    delete pauses[key];
  }
  await fs.ensureDir(path.dirname(extensionPausePath));
  await fs.writeJson(extensionPausePath + ".tmp", pauses, { spaces: 2 });
  await fs.rename(extensionPausePath + ".tmp", extensionPausePath);
  return pauses[key] || null;
}

async function syncStoredQueuePauses() {
  const pauses = await readExtensionPauses();
  const activePauses = Object.entries(pauses || {}).filter(([, pause]) => pause?.paused);
  await Promise.all(
    activePauses.map(([number, pause]) =>
      runAsteriskControl("queue-pause", number, { reason: pause.reason || "Pausa" }).catch((error) => {
        console.warn(`Falha ao sincronizar pausa do ramal ${number}:`, error.message);
      })
    )
  );
  return activePauses.length;
}

function pauseRecordFor(pauses, number, now = Date.now()) {
  const record = pauses?.[String(number || "")];
  if (!record?.paused) return null;
  const started = Date.parse(record.startedAt || "");
  const startedAt = Number.isFinite(started) ? started : now;
  const pauseSeconds = Math.max(0, Math.round((now - startedAt) / 1000));
  return {
    pauseId: record.pauseId || record.startedAt,
    reason: record.reason || "Pausa",
    startedAt: new Date(startedAt).toISOString(),
    expired: pauseExpired(record, now),
    pauseSeconds,
    pauseDurationLabel: secondsToHuman(pauseSeconds)
  };
}

function updateExtensionPresence(number, registered, now = Date.now()) {
  const key = String(number || "");
  if (!key) return { onlineSince: "", onlineSeconds: 0, onlineDurationLabel: "-" };
  if (!registered) {
    const onlineSinceMs = extensionPresence.get(key);
    extensionPresence.delete(key);
    extensionIdleSince.delete(key);
    return {
      onlineSince: "",
      onlineSeconds: 0,
      onlineDurationLabel: "-",
      event: onlineSinceMs ? { extension: key, registered: false, at: new Date(now).toISOString() } : null
    };
  }
  const event = extensionPresence.has(key) ? null : { extension: key, registered: true, at: new Date(now).toISOString() };
  if (!extensionPresence.has(key)) extensionPresence.set(key, now);
  const onlineSinceMs = extensionPresence.get(key);
  const onlineSeconds = Math.max(0, Math.round((now - onlineSinceMs) / 1000));
  return {
    onlineSince: new Date(onlineSinceMs).toISOString(),
    onlineSeconds,
    onlineDurationLabel: secondsToHuman(onlineSeconds),
    event
  };
}

function extensionHasActiveCallForIdle(status, channel) {
  const normalized = String(status || "").trim().toLowerCase();
  return Boolean(channel) || ["busy", "ringing", "hold"].includes(normalized);
}

function updateExtensionIdle(number, registered, activeCall, now = Date.now(), onlineSince = "", lastActivityAt = "") {
  const key = String(number || "");
  if (!key) return { idleSeconds: null, idleTime: "", idleSince: "" };
  if (!registered) {
    extensionIdleSince.delete(key);
    return { idleSeconds: null, idleTime: "", idleSince: "" };
  }
  if (activeCall) {
    extensionIdleSince.set(key, now);
    return { idleSeconds: null, idleTime: "", idleSince: "" };
  }
  let idleSinceMs = extensionIdleSince.get(key);
  const lastActivityMs = Date.parse(lastActivityAt || "");
  if (!idleSinceMs) {
    const onlineSinceMs = Date.parse(onlineSince || "");
    idleSinceMs = Math.max(
      Number.isFinite(onlineSinceMs) && onlineSinceMs <= now ? onlineSinceMs : now,
      Number.isFinite(lastActivityMs) && lastActivityMs <= now ? lastActivityMs : 0
    );
    extensionIdleSince.set(key, idleSinceMs);
  } else if (Number.isFinite(lastActivityMs) && lastActivityMs <= now && lastActivityMs > idleSinceMs) {
    idleSinceMs = lastActivityMs;
    extensionIdleSince.set(key, idleSinceMs);
  }
  const idleSeconds = Math.max(0, Math.round((now - idleSinceMs) / 1000));
  return {
    idleSeconds,
    idleTime: secondsToHuman(idleSeconds),
    idleSince: new Date(idleSinceMs).toISOString()
  };
}

async function readPresenceHistory() {
  return readStoredPresenceHistory();
}

async function appendPresenceEvents(events = []) {
  await appendStoredPresenceEvents(events);
}

const upload = multer({
  storage: multer.diskStorage({
    destination: async (_req, _file, cb) => {
      try {
        await fs.ensureDir(ivrAudioDir);
        cb(null, ivrAudioDir);
      } catch (error) {
        cb(error);
      }
    },
    filename: (_req, file, cb) => {
      const extension = path.extname(file.originalname || "").toLowerCase();
      const base = path
        .basename(file.originalname || "audio", extension)
        .normalize("NFKD")
        .replace(/[^\w.-]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .toLowerCase();
      cb(null, `${base || "audio"}-${Date.now()}${extension}`);
    }
  }),
  limits: { fileSize: 20 * 1024 * 1024 }
});

function authFingerprint(user) {
  const value = {
    username: user?.username || "",
    passwordHash: user?.passwordHash || "",
    role: user?.role || (user?.username === "admin" ? "admin" : "user"),
    extension: user?.extension || "",
    departments: user?.departments || [],
    allowedExtensions: user?.allowedExtensions || [],
    permissions: user?.permissions || {},
    mustChangePassword: Boolean(user?.mustChangePassword)
  };
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function extensionFingerprint(extension) {
  return crypto.createHash("sha256").update(JSON.stringify({
    number: String(extension?.number || ""),
    secret: String(extension?.secret || "")
  })).digest("hex");
}

function rejectSession(req, res, message) {
  req.session?.destroy(() => {});
  res.clearCookie("pbx.sid");
  return res.status(401).json({ error: message });
}

async function requireAuth(req, res, next) {
  if (!req.session?.user) return res.status(401).json({ error: "Nao autenticado" });
  const users = await getUsers();
  const current = (users.users || []).find((candidate) => candidate.username === req.session.user.username);
  if (!current || req.session.userAuthFingerprint !== authFingerprint(current)) {
    return rejectSession(req, res, "Sessao expirada apos alteracao de acesso. Entre novamente.");
  }
  req.session.user = publicUser(current);
  const passwordChangeRoutes = new Set(["/api/me", "/api/logout", "/api/change-password"]);
  if (current.mustChangePassword && !passwordChangeRoutes.has(req.path)) {
    return res.status(403).json({ error: "Troque a senha inicial antes de acessar o sistema", mustChangePassword: true });
  }
  const readMenus = req.path.startsWith("/api/pbx/recordings/") ? ["audios"]
    : req.path.startsWith("/api/pbx/reports/") || req.path === "/api/reports" ? ["reports", "overview", "audios"]
    : ["/api/pbx-status", "/api/inbound-calls"].includes(req.path) ? ["status", "overview", "reports", "security", "logs"]
    : req.path.startsWith("/api/monitor/") || req.path.startsWith("/api/pbx/monitor/") ? ["status"] : null;
  if (readMenus && !readMenus.some((menu) => hasMenuAccess(req, menu))) {
    return res.status(403).json({ error: "Voce nao tem acesso a este modulo" });
  }
  return next();
}

function userRole(req) {
  return String(req.session?.user?.role || "user").toLowerCase();
}

function requireAdmin(req, res, next) {
  if (userRole(req) === "admin") return next();
  const requestPath = String(req.path || "");
  const menu = requestPath.startsWith("/api/dialer/") ? "dialer"
    : requestPath.startsWith("/api/ivr-audios") ? "ivrAudios" : ({
      "/api/users": "users", "/api/audit": "audit", "/api/trunks/registrations": "trunk",
      "/api/registration-logs": "logs", "/api/outbound-diagnostics": "logs"
    })[requestPath];
  if (menu && hasMenuAccess(req, menu)) return next();
  if (req.method === "PATCH" && req.path === "/api/config/apply" && canEditConfigSections(req, req.body?.sections)) return next();
  return res.status(403).json({ error: "Acao restrita a administradores" });
}

function hasMenuAccess(req, menu) {
  return userRole(req) === "admin" || req.session?.user?.permissions?.menus?.[accessPolicy.menuKey(menu)] === true;
}

function canEditConfigSections(req, sections) {
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) return false;
  const keys = Object.keys(sections);
  return keys.length > 0 && keys.every(key => accessPolicy.sectionAllowed(key, tab => hasMenuAccess(req, tab)));
}

function requireSupervisor(req, res, next) {
  if (hasMenuAccess(req, "status")) return next();
  return res.status(403).json({ error: "Acao restrita a supervisores" });
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => req.session.regenerate((error) => (error ? reject(error) : resolve())));
}

async function requireExtensionAuth(req, res, next) {
  if (!req.session?.extension) return res.status(401).json({ error: "Ramal nao autenticado" });
  const config = await getConfig();
  const current = (config.extensions || []).find((candidate) => String(candidate.number) === String(req.session.extension.number));
  if (!current || current.active === false || req.session.extensionAuthFingerprint !== extensionFingerprint(current)) {
    return rejectSession(req, res, "Sessao do ramal expirada apos alteracao de credencial. Entre novamente.");
  }
  req.session.extension = publicExtension(current);
  req.pbxConfig = config;
  return next();
}

function publicUser(user) {
  return {
    username: user.username,
    role: user.role || (user.username === "admin" ? "admin" : "user"),
    extension: user.extension || "",
    departments: user.departments || [],
    allowedExtensions: user.allowedExtensions || [],
    permissions: user.permissions || {},
    mustChangePassword: Boolean(user.mustChangePassword)
  };
}

function publicExtension(extension) {
  return {
    number: String(extension.number || ""),
    name: extension.name || "",
    department: extension.department || "",
    extensionType: extension.extensionType || "Padrao",
    permissions: extension.permissions || []
  };
}

function configForUser(config, req) {
  if (userRole(req) === "admin") return config;
  const redacted = JSON.parse(JSON.stringify(config || {}));
  if (!hasMenuAccess(req, "trunk") && redacted.trunk) redacted.trunk.sipPassword = "";
  (redacted.trunks || []).forEach((trunk) => {
    if (!hasMenuAccess(req, "trunk")) trunk.sipPassword = "";
  });
  (redacted.extensions || []).forEach((extension) => {
    if (!hasMenuAccess(req, "extensions")) extension.secret = "";
  });
  delete redacted.roster;
  if (redacted.voicemail) redacted.voicemail.defaultPin = "";
  return redacted;
}

// Routing may change an extension's call permissions. The IVR editor may connect an
// existing trunk to an inbound destination. Keep all other fields owned by their menu.
function delegatedSections(req, previous, sections) {
  if (userRole(req) === "admin") return sections;
  const result = { ...sections };
  const visible = configForUser(previous, req);
  const denied = () => { throw Object.assign(new Error("A alteração inclui campos de outro menu."), { status: 403 }); };
  if (Array.isArray(result.queues)) {
    const byId = new Map(previous.queues.map(queue => [queue.id, queue.pauseLimits]));
    for (const queue of result.queues) {
      if (!require("node:util").isDeepStrictEqual(queue.pauseLimits, byId.get(queue.id))) {
        throw Object.assign(new Error("Somente um administrador pode alterar os limites de pausa da fila."), { status: 403 });
      }
    }
  }
  function patchRow(row, before, stored, fields) {
    if (!row || !before || !stored) denied();
    const next = { ...stored };
    for (const key of new Set([...Object.keys(row), ...Object.keys(before)])) {
      if (fields.includes(key)) next[key] = row[key];
      else if (JSON.stringify(row[key]) !== JSON.stringify(before[key])) denied();
    }
    return next;
  }
  for (const [section, owner, fields] of [
    ["extensions", "extensions", ["permissions"]],
    ["trunk", "trunk", ["inboundDestinationType", "inboundDestination"]],
    ["trunks", "trunk", ["inboundDestinationType", "inboundDestination"]]
  ]) {
    if (!Object.hasOwn(result, section) || hasMenuAccess(req, owner)) continue;
    if (Array.isArray(previous[section])) {
      if (!Array.isArray(result[section]) || result[section].length !== previous[section].length) denied();
      result[section] = result[section].map((row, i) => patchRow(row, visible[section][i], previous[section][i], fields));
    } else result[section] = patchRow(result[section], visible[section], previous[section], fields);
  }
  return result;
}

function configRevision(config) {
  return crypto.createHash("sha256").update(JSON.stringify(config || {})).digest("hex").slice(0, 16);
}

const configurableSections = Object.freeze([
  "company",
  "trunk",
  "trunks",
  "extensions",
  "inboundRoutes",
  "ivr",
  "ringGroups",
  "queues",
  "outboundRules",
  "outbound",
  "roster",
  "businessHours",
  "recording",
  "voicemail",
  "security"
]);

function configSectionRevisions(config) {
  return Object.fromEntries(configurableSections.map((key) => [key, configRevision(config?.[key])]));
}

function withConfigRevision(config, sourceConfig = config) {
  return {
    ...(config || {}),
    _revision: configRevision(sourceConfig),
    _sectionRevisions: configSectionRevisions(sourceConfig)
  };
}

function stripConfigMetadata(input) {
  const clean = { ...(input || {}) };
  delete clean._revision;
  delete clean._sectionRevisions;
  return clean;
}

function mergeConfigSections(previous, sections) {
  if (!sections || typeof sections !== "object" || Array.isArray(sections)) {
    const error = new Error("Informe ao menos um modulo de configuracao para salvar.");
    error.status = 400;
    throw error;
  }
  const keys = Object.keys(sections);
  const invalid = keys.filter((key) => !configurableSections.includes(key));
  if (invalid.length) {
    const error = new Error(`Modulos de configuracao invalidos: ${invalid.join(", ")}`);
    error.status = 400;
    throw error;
  }
  if (!keys.length) return { config: previous, keys };
  return {
    config: { ...previous, ...Object.fromEntries(keys.map((key) => [key, sections[key]])) },
    keys
  };
}

function browserSipSettings(req, extension) {
  const hostHeader = req.get("host") || `${host}:${port}`;
  const hostname = hostHeader.split(":")[0] || "localhost";
  const sipDomain = process.env.BROWSER_SIP_DOMAIN || process.env.ASTERISK_PUBLIC_HOST || hostname;
  const browserUser = `web-${String(extension.number || "").replace(/[^\d]/g, "")}`;
  const wsServer =
    process.env.BROWSER_SIP_WS ||
    `${req.secure ? "wss" : "ws"}://${process.env.BROWSER_SIP_WS_HOST || hostname}:${process.env.BROWSER_SIP_WS_PORT || (req.secure ? "8089" : "8088")}${process.env.BROWSER_SIP_WS_PATH || "/ws"}`;

  const media = {};
  if (process.env.PBX_WEBRTC_ICE_SERVERS !== undefined) {
    const servers = JSON.parse(process.env.PBX_WEBRTC_ICE_SERVERS);
    if (!Array.isArray(servers)) throw new Error("PBX_WEBRTC_ICE_SERVERS deve conter uma lista JSON.");
    media.iceServers = servers;
  }
  return {
    uri: `sip:${browserUser}@${sipDomain}`,
    authorizationUsername: browserUser,
    password: String(extension.secret || ""),
    displayName: extension.name || String(extension.number || ""),
    domain: sipDomain,
    wsServer,
    ...media
  };
}

function monitorSipSettings(req) {
  const hostHeader = req.get("host") || `${host}:${port}`;
  const hostname = hostHeader.split(":")[0] || "localhost";
  const sipDomain = process.env.BROWSER_SIP_DOMAIN || process.env.ASTERISK_PUBLIC_HOST || hostname;
  const monitorUser = process.env.PBX_MONITOR_SIP_USER || "monitor-admin";
  const wsServer =
    process.env.BROWSER_SIP_WS ||
    `${req.secure ? "wss" : "ws"}://${process.env.BROWSER_SIP_WS_HOST || hostname}:${process.env.BROWSER_SIP_WS_PORT || (req.secure ? "8089" : "8088")}${process.env.BROWSER_SIP_WS_PATH || "/ws"}`;

  return {
    uri: `sip:${monitorUser}@${sipDomain}`,
    authorizationUsername: monitorUser,
    password: monitorSipPassword(),
    displayName: "Monitor PBX",
    domain: sipDomain,
    wsServer
  };
}

function extensionStatusFromPbx(status, extensionNumber) {
  const number = String(extensionNumber || "");
  const extension = (status.extensions || []).find((item) => String(item.number) === number) || null;
  const queues = (status.queues || [])
    .map((queue) => {
      const agent = (queue.agents || []).find((item) => String(item.number) === number);
      if (!agent) return null;
      return {
        id: queue.id,
        name: queue.name,
        callsWaiting: queue.callsWaiting,
        completed: queue.completed,
        abandoned: queue.abandoned,
        holdTimeLabel: queue.holdTimeLabel,
        agent
      };
    })
    .filter(Boolean);

  return {
    readAt: status.readAt,
    extension,
    queues,
    active: require('./src/live-call-ownership').connectedChannels(status.activeChannels, number)
  };
}

function playbackNameFromFilename(filename) {
  const extension = path.extname(filename || "").toLowerCase();
  const name = path.basename(filename || "", extension);
  return `custom/${name}`;
}

async function listIvrAudios() {
  await fs.ensureDir(ivrAudioDir);
  const files = await fs.readdir(ivrAudioDir);
  return files
    .filter((file) => playbackAudioExtensions.has(path.extname(file).toLowerCase()))
    .sort((left, right) => left.localeCompare(right, "pt-BR"))
    .map((file) => ({
      file,
      label: file,
      playback: playbackNameFromFilename(file),
      url: `/api/ivr-audios/file/${encodeURIComponent(file)}`
    }));
}

function clearDeletedIvrAudioReferences(config, playback) {
  if (!config?.ivr || !playback) return 0;
  let cleared = 0;
  const clearField = (target, field) => {
    if (target && target[field] === playback) {
      target[field] = "";
      cleared += 1;
    }
  };
  const menus = [config.ivr, ...(config.ivr.menus || [])];
  menus.forEach((menu) => {
    clearField(menu, "greeting");
    clearField(menu, "invalidAudio");
    clearField(menu, "timeoutAudio");
    (menu.options || []).forEach((option) => clearField(option, "announcement"));
  });
  (config.ivr.looseOptions || []).forEach((option) => clearField(option, "announcement"));
  return cleared;
}

function isStrongPassword(password) {
  return typeof password === "string" && password.length >= 8 && /[A-Z]/.test(password) && /[a-z]/.test(password) && /\d/.test(password);
}

async function runAsteriskRead(command) {
  const helper = process.env.ASTERISK_READ_HELPER || "/opt/pbx-sip-admin/scripts/asterisk-read-root.sh";
  const { stdout } = await execFileAsync("sudo", ["-n", helper, command], { timeout: 8000, maxBuffer: 1024 * 1024 });
  return stdout || "";
}

async function runAsteriskControl(action, extensionNumber, payload = {}) {
  const extension = String(extensionNumber || "").replace(/[^\d]/g, "");
  if (!extension) throw new Error("Ramal invalido");

  const helper = process.env.ASTERISK_CONTROL_HELPER || "/opt/pbx-sip-admin/scripts/asterisk-control-root.sh";
  const args = [helper, action, extension];
  if (action === "crm-delivered") args.push(payload.attempt);
  if (action === "crm-ack") args.push(payload.family,payload.attempt);
  if (action === "queue-pause") args.push(String(payload.reason || "Pausa"));
  if (action === "hangup") args.push(String(payload.channel || ""));
  if (action === "originate") args.push(String(payload.number || ""));
  if (action === "hangup-admin") args.push(String(payload.channel || ""));
  if (action === "redirect") {
    args.push(String(payload.channel || ""));
    args.push(String(payload.target || ""));
  }
  if (action === "spy") args.push(String(payload.targetEndpoint || payload.target || ""));
  if (action === "spy-browser") {
    args.push(String(payload.targetEndpoint || payload.target || ""));
    args.push(String(payload.listenerEndpoint || ""));
    args.push(String(payload.mode || "listen"));
    args.push(String(payload.contact || ""));
  }
  if (action === "dialer-call") args.push(String(payload.file || ""));

  const { stdout, stderr } = await execFileAsync("sudo", ["-n", ...args], { timeout: 8000, maxBuffer: 1024 * 1024 });
  return `${stdout || ""}${stderr || ""}`.trim();
}

function dialerId() {
  return `camp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function dialerAttemptId(campaignId, number, attempt) {
  const value = `${campaignId}|${number}|${attempt}|${Date.now()}|${crypto.randomBytes(8).toString("hex")}`;
  return `dlr-${crypto.createHash("sha256").update(value).digest("hex").slice(0, 24)}`;
}

function normalizeDialerNumber(value) {
  const number = String(value || "").replace(/[^\d]/g, "");
  if (number.length < 8 || number.length > 20) return "";
  return number;
}

function normalizeDialerNumbers(value) {
  const raw = Array.isArray(value) ? value.join("\n") : String(value || "");
  const numbers = raw
    .split(/[\r\n,;]+/)
    .map(normalizeDialerNumber)
    .filter(Boolean);
  return [...new Set(numbers)];
}

function safeDialerText(value, max = 80) {
  return String(value || "").replace(/[\r\n;]/g, " ").trim().slice(0, max);
}

function cleanDialerPlayback(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_./-]/g, "").replace(/\.\./g, "").slice(0, 120);
}

function dialerDestinationExists(config, type, destination) {
  const key = String(destination || "");
  if (type === "queue") return (config.queues || []).some((queue) => String(queue.id) === key);
  if (type === "extension") return (config.extensions || []).some((ext) => ext.active !== false && String(ext.number) === key);
  return false;
}

function dialerDestinationOptions(config) {
  return {
    queues: (config.queues || []).map((queue, index) => ({
      id: queue.id,
      name: queue.name || queue.id || `Fila ${index + 1}`,
      number: queue.number || ""
    })),
    extensions: (config.extensions || []).filter(ext => ext.active !== false).map((ext) => ({
      number: ext.number,
      name: ext.name || ext.number
    }))
  };
}

function configTrunks(config) {
  const trunks = Array.isArray(config.trunks) && config.trunks.length ? config.trunks : [{ ...(config.trunk || {}), id: "trunk-operadora", name: "Operadora principal" }];
  return trunks
    .map((trunk, index) => ({
      ...(config.trunk || {}),
      ...trunk,
      id: safeDialerText(trunk.id || (index === 0 ? "trunk-operadora" : `trunk-${index + 1}`), 60).replace(/[^a-zA-Z0-9_.-]/g, "-") || "trunk-operadora",
      name: safeDialerText(trunk.name || trunk.label || trunk.mainNumber || trunk.sipUser || trunk.sipServer || (index === 0 ? "Operadora principal" : `Operadora ${index + 1}`), 80),
      active: trunk.active !== false
    }))
    .filter((trunk) => trunk.active !== false && trunk.sipServer && trunkPolicy.allows(trunk, "outbound"));
}

function normalizeDialerTrunkIds(input, previous, config) {
  const available = configTrunks(config);
  const allowed = new Set(available.map((trunk) => trunk.id));
  const raw = Array.isArray(input.trunkIds)
    ? input.trunkIds
    : String(input.trunkIds || input.trunks || previous?.trunkIds?.join(",") || config.outbound?.defaultTrunk || available[0]?.id || "trunk-operadora").split(",");
  const selected = [...new Set(raw.map((item) => safeDialerText(item, 60).replace(/[^a-zA-Z0-9_.-]/g, "-")).filter((item) => allowed.has(item)))];
  return selected.length ? selected : [available.find(trunk => trunk.id === config.outbound?.defaultTrunk)?.id || available[0]?.id].filter(Boolean);
}

const answerFlow = require('./public/dialer-answer-flow');
function normalizeDialerCampaign(input = {}, previous = null, config = {}) {
  const transport = (input.transport || previous?.transport) === "whatsapp" ? "whatsapp" : "sip";
  const now = new Date().toISOString();
  const answerMode = input.answerMode ?? (transport === previous?.transport ? previous.answerMode : undefined) ?? answerFlow.mode({transport});
  if (!answerFlow.valid(answerMode,transport)) throw new Error("Selecione uma ação válida para quando a pessoa atender.");
  const destinationType = String(input.destinationType || previous?.destinationType || "queue");
  const destination = safeDialerText(input.destination || previous?.destination || "", 40);
  const numbers = normalizeDialerNumbers(input.numbers || input.numberText || previous?.numbers?.map((item) => item.number).join("\n") || "");
  const previousByNumber = new Map((previous?.numbers || []).map((item) => [String(item.number), item]));
  const limit = transport === "whatsapp" ? 5 : 10;
  const maxConcurrent = Number(input.maxConcurrent ?? previous?.maxConcurrent ?? 1);
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > limit) throw new Error(`Escolha de 1 a ${limit} chamadas por rodada.`);
  const retryAttempts = Math.min(Math.max(Number(input.retryAttempts || previous?.retryAttempts || 1), 1), 5);
  const intervalSeconds = Math.min(Math.max(Number(input.intervalSeconds || previous?.intervalSeconds || 8), 3), 3600);
  const responseTimeout = Math.min(Math.max(Number(input.responseTimeout || previous?.responseTimeout || 8), 3), 60);

  return {
    transport, answerMode,
    crmMailingId: previous?.crmMailingId || "",
    crmMailingName: previous?.crmMailingName || "",
    id: previous?.id || safeDialerText(input.id, 50) || dialerId(),
    name: safeDialerText(input.name || previous?.name || "Nova campanha", 80) || "Nova campanha",
    description: safeDialerText(input.description || previous?.description || "", 160),
    audio: cleanDialerPlayback(input.audio ?? previous?.audio ?? ""),
    digit: String(input.digit || previous?.digit || "1").replace(/[^\d]/g, "").slice(0, 1) || "1",
    destinationType: ["queue", "extension"].includes(destinationType) ? destinationType : "queue",
    destination: answerMode === "audio_end" ? "" : destination,
    fallbackQueue: answerMode !== "audio_end" && transport === "sip" && destinationType === "queue" ? safeDialerText(input.fallbackQueue ?? previous?.fallbackQueue ?? "", 40) : "",
    callerId: safeDialerText(input.callerId || previous?.callerId || config.trunk?.mainNumber || "", 40),
    trunkIds: transport === "whatsapp" ? [...new Set((Array.isArray(input.trunkIds) ? input.trunkIds : previous?.trunkIds || []).filter(id => /^whatsapp-55\d{10,11}$/.test(id)))] : normalizeDialerTrunkIds(input, previous, config),
    trunkMode: "roundRobin",
    nextTrunkIndex: Number(previous?.nextTrunkIndex || 0),
    maxConcurrent,
    retryAttempts,
    perAgent: answerMode !== "audio_end" && [0.5, 1, 2].includes(Number(input.perAgent ?? previous?.perAgent)) ? Number(input.perAgent ?? previous?.perAgent) : 0,
    ...(previous?.retrySource ? { retrySource: previous.retrySource } : {}),
    intervalSeconds,
    responseTimeout,
    status: previous?.status || "draft",
    nextDialAt: previous?.nextDialAt || "",
    createdAt: previous?.createdAt || now,
    updatedAt: now,
    numbers: numbers.map((number) => {
      const old = previousByNumber.get(number) || {};
      return {
        number,
        crmLeadId: old.crmLeadId || "",
        agentExtension: old.agentExtension || "",
        status: old.status || "pending",
        attempts: Number(old.attempts || 0),
        lastAttemptAt: old.lastAttemptAt || "",
        lastResult: old.lastResult || "",
        ...(old.previousDispatches?.length ? {previousDispatches: old.previousDispatches} : {}),
        ...(old.dispatchDestination ? { dispatchDestination: old.dispatchDestination, dispatchDestinationType: old.dispatchDestinationType } : {}),
        trunkId: old.trunkId || "",
        ...(old.attempts ? {attemptMode:old.attemptMode || answerFlow.mode(previous || {transport})} : {}),
        attemptId: old.attemptId || "",
        callFile: old.callFile || "",
        nextAttemptAt: old.nextAttemptAt || "",
        completedAt: old.completedAt || "",
        ...(transport === "whatsapp" ? { waCallId: old.waCallId || "", waDispatchState: old.waDispatchState || "", waBridgeSubmitted: Boolean(old.waBridgeSubmitted) } : {})
      };
    })
  };
}

function dialerStats(campaign) {
  const rows = campaign.numbers || [];
  const count = (...statuses) => rows.filter((item) => statuses.includes(item.status)).length;
  const completed = count("accepted", "answered", "no_answer", "busy", "failed", "canceled");
  return {
    total: rows.length,
    pending: count("pending"),
    inProgress: count("queued"),
    accepted: count("accepted"),
    agentConnected: rows.filter(l=>l.agentExtension || (campaign.transport==="whatsapp" && l.status==="accepted")).length,
    answered: count("answered"),
    noAnswer: count("no_answer"),
    busy: count("busy"),
    canceled: count("canceled"),
    failed: count("failed"),
    completed,
    dialed: completed + count("queued"),
    byTrunk: rows.reduce((acc, item) => {
      if (item.trunkId) acc[item.trunkId] = (acc[item.trunkId] || 0) + 1;
      return acc;
    }, {})
  };
}

const { chooseDialerQueue, fixedQueueDialing } = require("./src/dialer-capacity");
const dialerWaitReasons = new Map();

function publicDialerCampaign(campaign) {
  const { numbers, ...details } = campaign;
  const wait = dialerWaitReasons.get(campaign.id);
  const waitReason = campaign.status === "running" && campaign.updatedAt === wait?.revision && wait?.expires > Date.now() ? wait.reason : "";
  return { ...details, waitReason, stats: dialerStats(campaign), numberText: (numbers || []).map((item) => item.number).join("\n") };
}

function dialerLeadStatusLabel(status, transport = "sip", mode) {
  if (mode && mode!=="key_transfer" && status==="answered") return mode==="audio_end" ? "Atendeu à chamada de áudio" : "Atendeu, sem conversa confirmada";
  if (mode && mode!=="key_transfer" && status==="accepted" && transport!=="whatsapp") return "Encaminhada para atendimento";
  if (transport === "whatsapp" && status === "accepted") return "Conversou com um atendente";
  if (transport === "whatsapp" && status === "answered") return "Atendeu, mas não conversou com um atendente";
  return {
    pending: "Aguardando ligação",
    queued: "Ligando agora",
    accepted: "Atendeu e pediu atendimento",
    answered: "Atendeu, mas não confirmou para falar",
    no_answer: "Não atendeu",
    busy: "Número ocupado",
    failed: "Ligação não completada",
    canceled: "Ligação cancelada"
  }[status] || "Resultado não identificado";
}

function dialerLeadReasonLabel(lead, transport = "sip", mode) {
  if (!lead.agentExtension && mode && mode!=="key_transfer" && ["answered","accepted","failed"].includes(lead.status)) {
    if(lead.lastResult && !["Atendida sem aceite","Cliente aceitou e foi encaminhado"].includes(lead.lastResult))return lead.lastResult;
    return dialerLeadStatusLabel(lead.status,transport,mode);
  }
  if (lead.agentExtension) return "Conectada ao ramal "+lead.agentExtension+".";
  if (transport === "whatsapp") return lead.lastResult || ({ pending: "Este número ainda não foi chamado.", queued: "Ligação pelo WhatsApp em andamento." }[lead.status]) || "Confira o resultado desta ligação.";
  const reason = String(lead.lastResult || "").toLowerCase();
  if (lead.status === "accepted") return "A pessoa atendeu, apertou a tecla e foi encaminhada para o atendimento.";
  if (lead.status === "answered") return "A pessoa atendeu, mas o sistema não registrou a tecla para falar com um atendente.";
  if (lead.status === "no_answer") return "A ligação não foi atendida dentro do tempo de espera.";
  if (lead.status === "busy") return "O número estava ocupado no momento da tentativa.";
  if (lead.status === "canceled") return "A tentativa foi interrompida antes de terminar.";
  if (lead.status === "queued") return "A ligação está em andamento.";
  if (lead.status === "pending") return Number(lead.attempts || 0) > 0 ? "Aguardando uma nova tentativa de ligação." : "Este número ainda não foi chamado.";
  if (reason.includes("rejeitada")) return "A operadora recusou esta ligação.";
  if (reason.includes("sem rota")) return "Não há rota de saída para ligar para este número.";
  if (reason.includes("expirada sem confirmacao")) return "Não recebemos confirmação do resultado desta tentativa.";
  return "Não foi possível completar esta ligação.";
}

function dialerCampaignReport(campaign) {
  const reasons = new Map();
  const byTrunk = new Map();
  for (const lead of campaign.numbers || []) {
    if (lead.lastResult) {
      const label = dialerLeadReasonLabel(lead, campaign.transport, lead.attemptMode || answerFlow.mode(campaign));
      reasons.set(label, (reasons.get(label) || 0) + 1);
    }
    if (lead.trunkId) {
      const key = `${lead.trunkId}:${lead.status}`;
      byTrunk.set(key, (byTrunk.get(key) || 0) + 1);
    }
  }
  return {
    campaign: publicDialerCampaign(campaign),
    reasons: [...reasons].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
    byTrunk: [...byTrunk].map(([key, count]) => {
      const status = key.slice(key.lastIndexOf(":") + 1);
      return { trunk: key.slice(0, key.lastIndexOf(":")), status, statusLabel: dialerLeadStatusLabel(status, campaign.transport, answerFlow.mode(campaign)), count };
    }),
    numbers: (campaign.numbers || []).map((lead) => ({
      number: lead.number,
      status: lead.status,
      statusLabel: lead.agentExtension ? "Atendida pelo ramal "+lead.agentExtension : dialerLeadStatusLabel(lead.status, campaign.transport, lead.attemptMode || answerFlow.mode(campaign)),
      attempts: lead.attempts,
      resultLabel: dialerLeadReasonLabel(lead, campaign.transport, lead.attemptMode || answerFlow.mode(campaign)),
      trunkId: lead.trunkId,
      lastAttemptAt: lead.lastAttemptAt
    }))
  };
}

function dialerAuditSnapshot(campaign) {
  if (!campaign) return null;
  return {
    id: campaign.id,
    name: campaign.name,
    description:campaign.description, answerMode:answerFlow.mode(campaign), audio:campaign.audio, digit:campaign.digit, callerId:campaign.callerId,
    perAgent:campaign.perAgent, responseTimeout:campaign.responseTimeout, crmMailingId:campaign.crmMailingId, crmMailingName:campaign.crmMailingName,
    numbers:(campaign.numbers || []).map(lead=>lead.number),
    status: campaign.status,
    totalNumbers: (campaign.numbers || []).length,
    destinationType: campaign.destinationType,
    transport: campaign.transport || "sip",
    destination: campaign.destination,
    fallbackQueue: campaign.fallbackQueue || "",
    trunkIds: campaign.trunkIds || [],
    maxConcurrent: campaign.maxConcurrent,
    retryAttempts: campaign.retryAttempts,
    intervalSeconds: campaign.intervalSeconds
  };
}

async function readDialerCampaigns() {
  const stored = await campaignStore.read();
  if (stored) return stored;
  const payload = (await fs.readJson(dialerCampaignsPath).catch((error) => {
    if (error.code === "ENOENT") return { campaigns: [] };
    throw error;
  })) || {};
  return Array.isArray(payload.campaigns) ? payload.campaigns : [];
}

async function writeDialerCampaigns(campaigns) {
  if (await campaignStore.write(campaigns)) return campaigns;
  await fs.ensureDir(path.dirname(dialerCampaignsPath));
  const temporary = `${dialerCampaignsPath}.${process.pid}.tmp`;
  try {
    await fs.writeJson(temporary, { campaigns }, { spaces: 2 });
    await fs.rename(temporary, dialerCampaignsPath);
  } finally {
    await fs.remove(temporary).catch(() => {});
  }
  return campaigns;
}

async function updateDialerCampaigns(mutator) {
  dialerStoreLock = dialerStoreLock.catch(() => {}).then(async () => {
    const campaigns = await readDialerCampaigns();
    const previous = JSON.stringify(campaigns);
    const next = await mutator(campaigns);
    if (JSON.stringify(next) !== previous) await writeDialerCampaigns(next);
    return next;
  });
  return dialerStoreLock;
}

function asteriskCallFileValue(value) {
  return String(value || "").replace(/[\r\n]/g, " ").replace(/;/g, ",").trim();
}

function dialerCallFileContent(config, campaign, lead) {
  const trunk = String(lead.trunkId || campaign.trunkIds?.[0] || config.outbound?.defaultTrunk || "trunk-operadora").replace(/[^a-zA-Z0-9_.-]/g, "");
  const callerId = asteriskCallFileValue(campaign.callerId || config.trunk?.mainNumber || "Discador");
  return [
    `Channel: PJSIP/${outboundNumberTarget(config, lead.number)}@${trunk}`,
    `CallerID: ${callerId}`,
    `Account: ${asteriskCallFileValue(lead.attemptId)}`,
    "MaxRetries: 0",
    "RetryTime: 60",
    "WaitTime: 45",
    "Context: dialer-interactive",
    "Extension: s",
    "Priority: 1",
    `Setvar: DIALER_CAMPAIGN_ID=${asteriskCallFileValue(campaign.id)}`,
    ...answerFlow.vars(campaign),
    ...crmDialer.callVars(campaign,lead),
    `Setvar: DIALER_TARGET=${asteriskCallFileValue(lead.number)}`,
    `Setvar: DIALER_ATTEMPT_ID=${asteriskCallFileValue(lead.attemptId)}`,
    `Setvar: DIALER_TRUNK=${asteriskCallFileValue(trunk)}`,
    `Setvar: DIALER_AUDIO=${asteriskCallFileValue(campaign.audio)}`,
    `Setvar: DIALER_DIGIT=${asteriskCallFileValue(campaign.digit)}`,
    `Setvar: DIALER_DEST_TYPE=${asteriskCallFileValue(campaign.destinationType)}`,
    `Setvar: DIALER_DESTINATION=${asteriskCallFileValue(lead.dispatchDestination || campaign.destination)}`,
    ...(fixedQueueDialing(campaign) && campaign.fallbackQueue ? [`Setvar: DIALER_OVERFLOW=${asteriskCallFileValue(campaign.fallbackQueue)}`] : []),
    `Setvar: DIALER_TIMEOUT=${Math.max(15, Number(campaign.responseTimeout) || 15)}`,
    "Archive: yes",
    ""
  ].join("\n");
}

async function enqueueDialerCall(config, campaign, lead) {
  await fs.ensureDir(dialerOutgoingDir);
  const file = `${lead.attemptId}.call`;
  const filePath = path.join(dialerOutgoingDir, file);
  await fs.writeFile(filePath, dialerCallFileContent(config, campaign, lead), "utf8");
  await runAsteriskControl("dialer-call", "700", { file: filePath });
  return file;
}

const whatsappDependencies = {
  readCampaigns: readDialerCampaigns, updateCampaigns: updateDialerCampaigns,
  capacity: dialerCapacity,
  enqueue: async (_config, campaign, lead, address) => {
    await fs.ensureDir(dialerOutgoingDir);
    const file = path.join(dialerOutgoingDir, `wa-${lead.waCallId}.call`);
    await fs.writeFile(file, whatsappCallFile(campaign, lead, address), "utf8");
    await runAsteriskControl("dialer-call", "700", { file });
  },
  finish: finishDialerLead, reports: recentDialerReports, reportForAttempt: dialerReportForAttempt,
  audioEvidence: async lead=>{
    const markers=["audio_failed","announcement_done"].map(key=>[key,`dialer:${lead.attemptId}:${key}:`]);
    for(const file of await findCdrPaths()){
      const tail=await readLogTail(file,500);
      const match=markers.find(([,marker])=>tail.includes(marker));if(match)return match[0];
    }
    const {rows}=await require("./src/db").query("SELECT userfield FROM pbx_cdr WHERE accountcode=$1 AND calldate >= $2::timestamptz",[lead.attemptId,new Date(Date.parse(lead.lastAttemptAt)-300000).toISOString()]);
    return markers.find(([,marker])=>rows.some(r=>String(r.userfield||"").includes(marker)))?.[0];
  },
  acceptedAttempt: async (lead) => {
    // The CSV is flushed immediately; the database importer can trail by a minute.
    // Read a bounded tail and correlate the exact private attempt, never a phone.
    const marker = `dialer:${lead.attemptId}:accepted:`;
    for (const file of await findCdrPaths()) {
      if ((await readLogTail(file, 500)).split(/\r?\n/).some((line) => line.includes(marker))) return true;
    }
    const result = await require("./src/db").query(
      "SELECT userfield FROM pbx_cdr WHERE accountcode=$1 AND calldate >= $2::timestamptz",
      [lead.attemptId, new Date(Date.parse(lead.lastAttemptAt) - 5 * 60 * 1000).toISOString()]
    );
    return Boolean(result?.rows.some((row) => String(row.userfield || "").includes(marker)));
  }
};
const billingGatewayFile = path.join(__dirname, "data", "whatsapp-cobranca.json");
function configuredBillingAccount() {
  try {
    const {account} = fs.readJsonSync(billingGatewayFile);
    if (/^55\d{10,11}$/.test(account)) return String(account);
    throw new Error();
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('WhatsApp da Cobrança desativado. Confira a configuração dessa conta.');
    return '';
  }
}
const billingAccount = configuredBillingAccount();
const billingRoute = billingAccount ? `whatsapp-${billingAccount}` : "";
const whatsappDialer = new WhatsAppDialer({
  ...whatsappDependencies, configPath: path.join(__dirname, "data", "whatsapp-gateway.json"),
  ownsCampaign: campaign => !billingRoute || !campaign.trunkIds?.includes(billingRoute)
});
const billingDialer = billingRoute ? new WhatsAppDialer({
  ...whatsappDependencies, configPath: billingGatewayFile, expectedAccount: billingAccount,
  ownsCampaign: campaign => campaign.trunkIds?.length === 1 && campaign.trunkIds[0] === billingRoute
}) : null;
const whatsappGateways = [whatsappDialer, billingDialer].filter(Boolean);
function gatewayForRoute(route) {
  return billingRoute && route === billingRoute ? billingDialer : whatsappDialer;
}
function visibleWhatsAppTrunks() {
  const primary = whatsappTrunk(whatsappDialer.cachedStatus);
  const billing = billingDialer ? whatsappTrunk({...billingDialer.cachedStatus, account: billingAccount,
    connected: billingDialer.cachedStatus.connected && billingDialer.cachedStatus.account === billingAccount}) : null;
  if (billing) { billing.name = `WhatsApp Cobrança — +${billingAccount}`; billing.billing = true; }
  return [primary?.id === billing?.id ? null : primary, billing].filter(Boolean);
}


function parseDialerArchiveStatus(content) {
  return (String(content || "").match(/^Status:\s*([^\r\n]+)/im) || [])[1]?.trim().toLowerCase() || "";
}

let dialerTrunkHealthCache = { expiresAt: 0, values: null };
async function dialerTrunkHealth(config) {
  if (dialerTrunkHealthCache.values && dialerTrunkHealthCache.expiresAt > Date.now()) return dialerTrunkHealthCache.values;
  const registrations = parseRegistrationsOutput(await runAsteriskRead("registrations"));
  const ipTrunks = configTrunks(config).filter(trunk => trunkPolicy.authMode(trunk) === "ip");
  const ipEndpoints = ipTrunks.length ? parseEndpointOutput(await runAsteriskRead("endpoints")) : [];
  const values = Object.fromEntries(configTrunks(config).map((trunk) => {
    if (trunkPolicy.authMode(trunk) === "ip") return [trunk.id, hasHealthyEndpointContact(ipEndpoints.find(item => item.id === trunk.id) || {}) ? "registered" : "unavailable"];
    const registration = registrations.find((item) => item.id === `${trunk.id}-registration`);
    return [trunk.id, registration?.status?.toLowerCase() === "registered" ? "registered" : "unavailable"];
  }));
  dialerTrunkHealthCache = { expiresAt: Date.now() + 15000, values };
  return values;
}

let dialerReportsCache = { expiresAt: 0, promise: null };
async function recentDialerReports(config) {
  if (dialerReportsCache.promise && dialerReportsCache.expiresAt > Date.now()) return dialerReportsCache.promise;
  const promise = readReports(config);
  dialerReportsCache = { expiresAt: Date.now() + 5000, promise };
  try { return await promise; }
  catch (error) { dialerReportsCache = { expiresAt: 0, promise: null }; throw error; }
}

function dialerResultFromReport(report, archiveStatus = "") {
  const userField = String(report?.userField || report?.userfield || "").toLowerCase();
  if (userField.includes(":announcement_done:")) return {status:"answered",label:"Áudio reproduzido até o fim",retryable:false};
  if (userField.includes(":audio_failed:")) return {status:"failed",label:"Não foi possível reproduzir o áudio da campanha",retryable:false};
  if (userField.includes(":forwarded:")) return {status:"accepted",label:"Encaminhada automaticamente para atendimento",retryable:false};
  if (userField.includes(":accepted:")) return { status: "accepted", label: "Cliente aceitou e foi encaminhado", retryable: false };
  const status = normalizeReportStatus(report?.dialstatus || report?.disposition || "");
  if (status === "busy") return { status: "busy", label: "Ocupado", retryable: true };
  if (status === "rejected") return { status: "failed", label: "Chamada rejeitada", retryable: true };
  if (["no_answer", "canceled"].includes(status)) {
    return { status: status === "canceled" ? "canceled" : "no_answer", label: status === "canceled" ? "Cancelada" : "Nao atendeu", retryable: true };
  }
  if (status === "failed") return { status: "failed", label: "Falha ao completar", retryable: true };
  if (status === "answered" || archiveStatus === "completed") return { status: "answered", label: "Atendida sem aceite", retryable: false };
  return { status: "failed", label: archiveStatus === "expired" ? "Tentativa expirada sem confirmacao de toque" : "Falha ao completar", retryable: true };
}

function reportMatchesDialerAttempt(report, attemptId) {
  if (!attemptId) return false;
  return String(report?.accountCode || report?.accountcode || "") === attemptId || String(report?.userField || report?.userfield || "").includes(attemptId);
}

function dialerReportForAttempt(reports, attemptId) {
  const matches = (reports || []).filter((report) => reportMatchesDialerAttempt(report, attemptId));
  return matches.find((report) => String(report?.userField || report?.userfield || "").toLowerCase().includes(":accepted:")) || matches.find(r=>/:(?:forwarded|audio_failed|announcement_done):/.test(r.userField||r.userfield||"")) || matches[0] || null;
}

function finishDialerLead(campaign, lead, result, now = Date.now()) {
  lead.completedAt = new Date(now).toISOString();
  lead.callFile = "";
  lead.lastResult = result.label;
  if (result.retryable && Number(lead.attempts || 0) < Number(campaign.retryAttempts || 1)) {
    lead.status = "pending";
    lead.nextAttemptAt = new Date(now + Number(campaign.intervalSeconds || 8) * 1000).toISOString();
    lead.lastResult = `${result.label}; nova tentativa agendada`;
    return;
  }
  lead.status = result.status;
  lead.nextAttemptAt = "";
}

function isRecentUnconfirmedDialerLead(lead, now = Date.now()) {
  return lead.status === "failed" && lead.lastResult === "Tentativa expirada sem confirmacao de toque" && Boolean(lead.attemptId) &&
    now - (Date.parse(lead.completedAt || lead.lastAttemptAt || "") || 0) < 10 * 60 * 1000;
}

function applyLateDialerResults(leads, reports) {
  for (const lead of leads) {
    const report = dialerReportForAttempt(reports, lead.attemptId);
    if (!report) continue;
    const result = dialerResultFromReport(report, "expired");
    lead.status = result.status;
    lead.lastResult = result.label;
  }
}

let nextLateDialerCheckAt = 0;
async function reconcileDialerCampaigns(config, campaigns) {
  campaigns = campaigns.filter((campaign) => campaign.transport !== "whatsapp");
  const queued = campaigns.flatMap((campaign) => (campaign.numbers || []).filter((lead) => lead.status === "queued").map((lead) => ({ campaign, lead })));
  const recentAnswered = campaigns.flatMap((campaign) => (campaign.numbers || [])
    .filter((lead) => lead.status === "answered" && lead.attemptId && Date.now() - (Date.parse(lead.completedAt || lead.lastAttemptAt || "") || 0) < 10 * 60 * 1000)
    .map((lead) => ({ campaign, lead })));
  const recentUnconfirmed = campaigns.flatMap((campaign) => (campaign.numbers || []).filter((lead) => isRecentUnconfirmedDialerLead(lead)));
  if (!queued.length && !recentAnswered.length && !recentUnconfirmed.length) return;
  let reports = null;
  for (const { campaign, lead } of queued) {
    const callFile = path.basename(String(lead.callFile || ""));
    if (!callFile || callFile !== lead.callFile) {
      finishDialerLead(campaign, lead, { status: "failed", label: "Rastreamento da chamada invalido", retryable: true });
      continue;
    }
    const archivedPath = path.join(dialerArchiveDir, callFile);
    if (!(await fs.pathExists(archivedPath))) {
      const activePath = path.join(dialerSpoolDir, callFile);
      const startedAt = Date.parse(lead.lastAttemptAt || "") || Date.now();
      if (!(await fs.pathExists(activePath)) && Date.now() - startedAt > 6 * 60 * 60 * 1000) {
        finishDialerLead(campaign, lead, { status: "failed", label: "Resultado da chamada nao localizado", retryable: true });
      }
      continue;
    }
    const archiveStat = await fs.stat(archivedPath).catch(() => null);
    const archiveStatus = parseDialerArchiveStatus(await fs.readFile(archivedPath, "utf8").catch(() => ""));
    if (!reports) reports = await recentDialerReports(config).catch(() => []);
    const report = dialerReportForAttempt(reports, lead.attemptId);
    if (!report && archiveStatus === "completed" && archiveStat && Date.now() - archiveStat.mtimeMs < 5000) continue;
    if (report && dialerResultFromReport(report, archiveStatus).status !== "accepted" && archiveStat && Date.now() - archiveStat.mtimeMs < 15000) continue;
    finishDialerLead(campaign, lead, dialerResultFromReport(report, archiveStatus));
  }
  if (recentAnswered.length) {
    if (!reports) reports = await recentDialerReports(config).catch(() => []);
    for (const { lead } of recentAnswered) {
      const report = dialerReportForAttempt(reports, lead.attemptId);
      const result = dialerResultFromReport(report, "completed");
      if (result.status === "accepted") {
        lead.status = result.status;
        lead.lastResult = result.label;
      }
    }
  }
  if (recentUnconfirmed.length && (reports || Date.now() >= nextLateDialerCheckAt)) {
    nextLateDialerCheckAt = Date.now() + 15000;
    if (!reports) reports = await recentDialerReports(config).catch(() => []);
    applyLateDialerResults(recentUnconfirmed, reports);
  }
}

async function dialerCapacity(config, campaign, campaigns) {
  return (await dialerCapacityStatus(config, campaign, campaigns)).slots;
}

async function dialerCapacityStatus(config, campaign, campaigns) {
  if (!answerFlow.sendsToAgent(campaign)) return {slots: Math.max(0,(Number(campaign.maxConcurrent)||1) - campaign.numbers.filter(l=>l.status==="queued").length), destination:"",reason:"round"};
  if (fixedQueueDialing(campaign)) return chooseDialerQueue(config, campaign, campaigns);
  if (!crmDialer.availabilityFresh()) return { slots: 0, reason: "sync" };
  const status = await readPbxStatus(config).catch(() => null);
  if (!status) return { slots: 0, reason: "sync" };
  let held;
  try { held = crmDialer.busyExtensions(); } catch { return { slots: 0, reason: "sync" }; }
  return chooseDialerQueue(config, campaign, campaigns, status, held);
}

async function tickDialerCampaigns() {
  if (!tickDialerCampaigns.running) return;
  const snapshot = await readDialerCampaigns();
  for (const id of dialerWaitReasons.keys()) {
    if (!snapshot.some(c => c.id === id && c.status === "running")) dialerWaitReasons.delete(id);
  }
  const hasWork = snapshot.some((campaign) => campaign.status === "running" || (campaign.numbers || []).some((lead) =>
    lead.status === "queued" || isRecentUnconfirmedDialerLead(lead) ||
    (lead.status === "answered" && lead.attemptId && Date.now() - (Date.parse(lead.completedAt || lead.lastAttemptAt || "") || 0) < 10 * 60 * 1000)
  ));
  if (!hasWork) return;
  const config = await getConfig().catch(() => null);
  if (!config) return;
  for (const gateway of whatsappGateways) await gateway.tick(config);
  await updateDialerCampaigns(async (campaigns) => {
    const now = Date.now();
    await reconcileDialerCampaigns(config, campaigns);
    for (const campaign of campaigns) {
      if (campaign.transport === "whatsapp") continue;
      if (campaign.status !== "running") continue;
      if (campaign.nextDialAt && new Date(campaign.nextDialAt).getTime() > now) continue;
      const eligible = (campaign.numbers || [])
        .filter((lead) => lead.status === "pending" && Number(lead.attempts || 0) < Number(campaign.retryAttempts || 1) && (!lead.nextAttemptAt || Date.parse(lead.nextAttemptAt) <= now));
      dialerWaitReasons.delete(campaign.id);
      const capacity = eligible.length ? await dialerCapacityStatus(config, campaign, campaigns) : { slots: 0 };
      const setWait = reason => dialerWaitReasons.set(campaign.id, { reason, revision: campaign.updatedAt, expires: Date.now() + 60000 });
      if (capacity.reason) setWait(capacity.reason);
      const batch = eligible.slice(0, capacity.slots);
      if (!batch.length) {
        if (!(campaign.numbers || []).some((lead) => ["pending", "queued"].includes(lead.status))) {
          campaign.status = "done";
          campaign.updatedAt = new Date().toISOString();
        }
        continue;
      }
      const availableTrunks = configTrunks(config).map((trunk) => trunk.id);
      const campaignTrunks = (campaign.trunkIds || []).filter((id) => availableTrunks.includes(id));
      const health = await dialerTrunkHealth(config);
      const trunks = campaignTrunks.filter((id) => health[id] === "registered");
      if (!trunks.length) {
        setWait("trunk");
        continue;
      }
      for (const lead of batch) {
        try {
          const trunkIndex = Number(campaign.nextTrunkIndex || 0) % trunks.length;
          lead.trunkId = trunks[trunkIndex];
          campaign.nextTrunkIndex = (trunkIndex + 1) % trunks.length;
          if(lead.attemptId && lead.dispatchDestination) lead.previousDispatches=[...(lead.previousDispatches||[]),
            {attempt:lead.attemptId,destination:lead.dispatchDestination,kind:lead.dispatchDestinationType}].slice(-5);
          lead.attemptId = dialerAttemptId(campaign.id, lead.number, Number(lead.attempts || 0) + 1);
          lead.attemptMode = answerFlow.mode(campaign);
          lead.dispatchDestination = capacity.destination;
          lead.dispatchDestinationType = campaign.destinationType;
          lead.callFile = await enqueueDialerCall(config, campaign, lead);
          lead.status = "queued";
          lead.nextAttemptAt = "";
          lead.lastResult = `Chamada em andamento pelo tronco ${lead.trunkId}`;
        } catch (error) {
          lead.status = Number(lead.attempts || 0) + 1 >= Number(campaign.retryAttempts || 1) ? "failed" : "pending";
          lead.lastResult = error.message || "Falha ao enviar chamada";
          lead.nextAttemptAt = lead.status === "pending" ? new Date(Date.now() + Number(campaign.intervalSeconds || 8) * 1000).toISOString() : "";
          lead.callFile = "";
        }
        lead.attempts = Number(lead.attempts || 0) + 1;
        lead.lastAttemptAt = new Date().toISOString();
      }
      campaign.nextDialAt = new Date(Date.now() + (Number(campaign.intervalSeconds) || 8) * 1000).toISOString();
      campaign.updatedAt = new Date().toISOString();
    }
    return campaigns;
  });
}

const {crmWhatsAppAllowed, crmWhatsAppChoices} = require('./src/crm-whatsapp-routes');
const crmRouteFile = path.join(__dirname, 'data', 'crm-manual-route.json');
async function readCrmRoute() {
  try { return (await fs.readJson(crmRouteFile)).route; }
  catch (error) { if (error.code === 'ENOENT') return 'sip'; throw error; }
}

function startCrmDelivery() {
  crmDialer.startAvailability(runAsteriskControl, () => { pbxStatusCache.expiresAt = 0; });
  require('./src/crm-manual').start({request:crmDialer.request,dispatch:async job=>{
    const reject=message=>{throw Object.assign(new Error(message),{userMessage:message});};
    const config=await getConfig();
    if(!config.extensions.some(e=>e.active!==false && String(e.number)===job.extension))reject('O ramal vinculado não existe mais no PBX. Vincule outro ramal.');
    const status=await readPbxStatus(config,{fresh:true});
    const ext=status.extensions.find(e=>e.number===job.extension);
    if(!ext?.registered)reject('Seu ramal está offline. Entre no aplicativo antes de discar.');
    if(ext.paused || ext.status==='paused')reject('Retire seu ramal da pausa antes de discar.');
    if(channelsOwnedByExtension(status,config,job.extension).length)reject('Encerre a chamada atual antes de discar novamente.');
    const route = await readCrmRoute();
    let callback;
    if (route === 'sip') {
      if (!previewOutboundDial(config, job.extension, job.phone).permitted)
        reject('Este ramal não tem uma rota de saída para esse telefone.');
    } else {
      if (!crmWhatsAppAllowed(route, billingRoute)) reject('Essa saída é exclusiva das campanhas do Discador do PBX. Peça ao gestor para selecionar outra rota.');
      const gateway = whatsappDialer;
      const connection = await gateway.status(true);
      if (!matchesWhatsAppTrunk({trunkIds:[route]}, connection)) reject('O WhatsApp escolhido está desconectado. Avise o gestor.');
      if (connection.busy) reject('O WhatsApp está em outra ligação. Tente novamente em instantes.');
      callback = await require('./src/crm-whatsapp').prepareCallback(job, route, gateway);
    }
    try {
      const file = await require('./src/crm-manual').writeCall(job, path.join(__dirname,'data','dialer-outgoing'), callback?.channel);
      await runAsteriskControl('dialer-call',job.extension,{file});
    } catch (error) {
      callback?.cancel();
      throw error;
    }
    await writeSystemAuditEvent({session:{user:{username:'Uai Campanhas',role:'integration'}}},'crm-manual-call',{label:'Discou pelo Campanhas',summary:`Ramal ${job.extension} → ${job.phone}`,target:job.extension,after:{route,requestId:job.id,userId:job.user_id,leadId:job.lead_id,phone:job.phone}});
  }});
  crmDialer.startWorker({
    acknowledge: (family,attempt)=>runAsteriskControl("crm-ack","00",{family,attempt}),
    markConnected: event=>updateDialerCampaigns(async campaigns=>{
      for(const campaign of campaigns) {
        const lead=campaign.numbers.find(l=>l.attemptId===event.attempt);
        if(lead) {lead.agentExtension=event.extension; break;}
      }
      return campaigns;
    })
  });
}

function startDialerEngine() {
  tickDialerCampaigns.running = true;
  const schedule = () => setTimeout(async () => {
    try { await tickDialerCampaigns(); }
    catch (error) { console.error("Falha no discador:", error.message); }
    finally { if (tickDialerCampaigns.running) schedule(); }
  }, 1000).unref();
  schedule();
}

async function readLogTail(logPath, lines = 400) {
  if (!(await fs.pathExists(logPath))) return "";
  try {
    const { stdout } = await execFileAsync("tail", ["-n", String(lines), logPath], {
      timeout: 8000,
      maxBuffer: 1024 * 1024 * 4
    });
    return stdout || "";
  } catch {
    return "";
  }
}

function parseEndpointOutput(output) {
  const endpoints = [];
  let current = null;

  output.split("\n").forEach((line) => {
    const endpointMatch = line.match(/^\s*Endpoint:\s+(\S+)\s+(.+?)\s+(\d+\s+of\s+\S+)\s*$/);
    if (endpointMatch) {
      const endpointId = endpointMatch[1].split("/")[0];
      current = {
        id: endpointId,
        label: endpointMatch[1],
        state: endpointMatch[2].trim(),
        channels: endpointMatch[3],
        contacts: [],
        auth: "",
        aor: ""
      };
      endpoints.push(current);
      return;
    }

    if (!current) return;

    const authMatch = line.match(/^\s*(?:InAuth|I\/OAuth|OutAuth):\s+(\S+)/);
    if (authMatch) current.auth = authMatch[1];

    const aorMatch = line.match(/^\s*Aor:\s+(\S+)\s+(\d+)/);
    if (aorMatch) {
      current.aor = aorMatch[1];
      current.maxContacts = Number(aorMatch[2]);
    }

    const contactMatch = line.match(/^\s*Contact:\s+\S+\/(.+?)\s+[a-f0-9]+\s+(\S+)\s+([\d.]+|nan)/i);
    if (contactMatch) {
      current.contacts.push({
        uri: contactMatch[1].trim(),
        status: contactMatch[2],
        rtt: contactMatch[3]
      });
    }
  });

  return endpoints;
}

function isHealthyEndpointState(state) {
  const normalized = String(state || "").trim().toLowerCase();
  return ["available", "reachable", "registered", "not in use", "ringing", "on hold", "busy", "idle", "in use"].includes(normalized);
}

function hasHealthyEndpointContact(endpoint) {
  return (endpoint.contacts || []).some((contact) => /^(avail|available|reachable|ok)$/i.test(String(contact.status || "")));
}

function parseRegistrationsOutput(output) {
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.includes("/") && !line.startsWith("<") && !line.startsWith("="))
    .map((line) => {
      const parts = line.split(/\s{2,}/).filter(Boolean);
      const registration = parts[0] || "";
      const auth = parts[1] || "";
      const statusText = parts.slice(2).join(" ");
      const status = (statusText.match(/^(\S+)/) || [])[1] || "";
      const expires = (statusText.match(/\(exp\.\s*([^)]+)\)/) || [])[1] || "";
      const server = (registration.match(/\/(.+)$/) || [])[1] || registration;
      return { id: registration.split("/")[0], server, auth, status, expires };
    });
}

function parseQueueSeconds(value) {
  const text = String(value || "").trim();
  const clock = text.match(/^(?:(\d+):)?(\d+):(\d+)$/);
  if (clock) return (Number(clock[1]) || 0) * 3600 + (Number(clock[2]) || 0) * 60 + (Number(clock[3]) || 0);
  const seconds = text.match(/(\d+)\s*s(?:ec|eg)?/i);
  return seconds ? Number(seconds[1]) : Number(text) || 0;
}

function queueMemberNumber(value) {
  const text = String(value || "");
  const number = (
    (text.match(/PJSIP\/web-([^/@\s-]+)/i) || [])[1] ||
    (text.match(/PJSIP\/([^/@-]+)/i) || [])[1] ||
    (text.match(/SIP\/web-([^/@\s-]+)/i) || [])[1] ||
    (text.match(/SIP\/([^/@-]+)/i) || [])[1] ||
    (text.match(/Local\/([^/@-]+)/i) || [])[1] ||
    (text.match(/\b(\d{2,})\b/) || [])[1] ||
    text
  );
  return String(number || "").replace(/^web-/, "");
}

function queueStatusFromText(value) {
  const text = String(value || "").toLowerCase();
  if (/paused|pausad/.test(text)) return { key: "paused", label: "Pausado", tone: "paused" };
  if (/ringing|tocando/.test(text)) return { key: "ringing", label: "Tocando", tone: "ringing" };
  if (/hold|espera/.test(text)) return { key: "hold", label: "Espera", tone: "ringing" };
  if (/not in use|idle|available|reachable|registered|dispon/.test(text)) return { key: "available", label: "Disponivel", tone: "available" };
  if (/in use|busy|ocupad/.test(text)) return { key: "busy", label: "Ligacao", tone: "busy" };
  if (/unavailable|unavail|invalid|unknown|nonqual|lagged|indispon/.test(text)) return { key: "unavailable", label: "Indisponivel", tone: "unavailable" };
  return { key: "unknown", label: value || "Nao verificado", tone: "unavailable" };
}

function stripAnsi(value) {
  return String(value || "").replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
}

function betterQueueAgent(current, candidate) {
  if (!current) return candidate;
  const score = (agent) => {
    if (!agent) return 0;
    if (agent.statusTone === "available") return 5;
    if (agent.statusTone === "ringing") return 4;
    if (agent.statusTone === "busy") return 3;
    if (agent.statusTone === "paused") return 2;
    return 1;
  };
  return score(candidate) >= score(current) ? candidate : current;
}

function endpointRegistered(endpoint = {}) {
  const state = String(endpoint.state || "").trim().toLowerCase();
  return hasHealthyEndpointContact(endpoint) || ((endpoint.contacts || []).length > 0 && isHealthyEndpointState(state)) || ["available", "reachable", "registered"].includes(state);
}

function mergedEndpointStatus(byId, number) {
  const key = String(number || "");
  const primary = byId.get(key) || byId.get(`${key}/${key}`) || {};
  const browser = byId.get(`web-${key}`) || byId.get(`web-${key}/${key}`) || {};
  const primaryRegistered = endpointRegistered(primary);
  const browserRegistered = endpointRegistered(browser);
  const preferred = browserRegistered && !primaryRegistered ? browser : primary;
  return {
    primary,
    browser,
    registered: primaryRegistered || browserRegistered,
    state: preferred.state || browser.state || "Nao carregado",
    channels: preferred.channels || primary.channels || browser.channels || "0 of inf",
    contacts: [...(primary.contacts || []), ...(browser.contacts || [])],
    preferred
  };
}

function parseQueueOutput(output) {
  const queues = [];
  let current = null;
  let section = "";

  String(output || "")
    .split("\n")
    .forEach((line) => {
      const trimmed = stripAnsi(line).trim();
      if (!trimmed) return;

      const headerMatch = trimmed.match(/^(\S+)\s+has\s+(\d+)\s+calls?.*?\s+in\s+'([^']+)'\s+strategy\s+\(([^)]*)\),\s*W:(\d+),\s*C:(\d+),\s*A:(\d+),\s*SL:([\d.]+)%.*?(?:within\s+(\d+)s)?/i);
      if (headerMatch) {
        const hold = (headerMatch[4].match(/(\d+)s\s+holdtime/i) || [])[1] || 0;
        const talk = (headerMatch[4].match(/(\d+)s\s+talktime/i) || [])[1] || 0;
        current = {
          id: headerMatch[1],
          name: headerMatch[1],
          strategy: headerMatch[3],
          callsWaiting: Number(headerMatch[2]) || 0,
          weight: Number(headerMatch[5]) || 0,
          completed: Number(headerMatch[6]) || 0,
          abandoned: Number(headerMatch[7]) || 0,
          serviceLevel: Number(headerMatch[8]) || 0,
          serviceLevelSeconds: Number(headerMatch[9]) || 0,
          holdTime: Number(hold) || 0,
          talkTime: Number(talk) || 0,
          agents: [],
          waiting: []
        };
        queues.push(current);
        section = "";
        return;
      }

      if (!current) return;
      if (/^Members:/i.test(trimmed)) {
        section = "members";
        return;
      }
      if (/^Callers:/i.test(trimmed)) {
        section = "callers";
        return;
      }
      if (/^No Members/i.test(trimmed) || /^No Callers/i.test(trimmed)) return;

      if (section === "members") {
        const interfaceName = (trimmed.match(/\((PJSIP\/[^)]+|SIP\/[^)]+|Local\/[^)]+)\)/i) || [])[1] || trimmed.split(/\s+/)[0] || "";
        const details = [...trimmed.matchAll(/\(([^)]*)\)/g)].map((match) => match[1]);
        const statusText = details.find((item) => /not in use|in use|busy|ringing|hold|unavailable|invalid|paused/i.test(item)) || trimmed;
        const pausedText = details.find((item) => /paused/i.test(item)) || "";
        const pauseSeconds = Number((pausedText.match(/paused was\s+(\d+)\s+secs?\s+ago/i) || [])[1] || 0);
        const callsTaken = (trimmed.match(/has taken\s+(\d+)\s+calls?/i) || [])[1];
        const status = queueStatusFromText(pausedText || statusText);
        current.agents.push({
          interface: interfaceName,
          number: queueMemberNumber(interfaceName),
          name: queueMemberNumber(interfaceName),
          penalty: (trimmed.match(/penalty\s+(\d+)/i) || [])[1] || "",
          status: status.key,
          statusLabel: status.label,
          statusTone: status.tone,
          callsTaken: callsTaken === undefined ? 0 : Number(callsTaken),
          loginTime: "",
          duration: "",
          flow: "",
          currentNumber: "",
          idleTime: "",
          pauseName: pausedText,
          pauseSeconds,
          pauseDurationLabel: pauseSeconds ? secondsToHuman(pauseSeconds) : "",
          pauseStartedAt: status.key === "paused" ? new Date(Date.now() - pauseSeconds * 1000).toISOString() : ""
        });
        return;
      }

      if (section === "callers") {
        const callerMatch = trimmed.match(/^(\d+)\.\s+(.+?)(?:\s+\((.*)\))?$/);
        if (!callerMatch) return;
        const meta = callerMatch[3] || "";
        const waitText = (meta.match(/wait:\s*([^,)]*)/i) || [])[1] || "";
        current.waiting.push({
          position: Number(callerMatch[1]) || current.waiting.length + 1,
          channel: callerMatch[2].trim(),
          queue: current.id,
          wait: waitText,
          waitSeconds: parseQueueSeconds(waitText)
        });
      }
    });

  return queues;
}

function parseChannelOutput(output) {
  return String(output || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("!");
      return {
        channel: parts[0] || "",
        context: parts[1] || "",
        extension: parts[2] || "",
        state: parts[4] || "",
        application: parts[5] || "",
        data: parts[6] || "",
        callerId: parts[7] || "",
        duration: Number(parts[11]) || Number(parts[10]) || 0,
        bridgedTo: parts[12] || "",
        uniqueId: parts[parts.length - 2] || "",
        linkedId: parts[parts.length - 1] || ""
      };
    });
}

function activeChannelExtensionCandidates(channel, configuredNumbers = new Set()) {
  return require('./src/live-call-ownership').extensionCandidates(channel, configuredNumbers);
}

function channelDialedNumber(channel) {
  const dataNumber = (
    String(channel?.data || "").match(/(?:PJSIP|SIP)\/0?(\d+)@/i) ||
    String(channel?.data || "").match(/(?:PJSIP|SIP|Local)\/0?(\d+)(?:[,/@]|\b)/i) ||
    []
  )[1] || "";
  return normalizeDigits(channel?.extension) || normalizeDigits(dataNumber);
}

function channelDisplayNumberCandidates(channel) {
  return [
    channelDialedNumber(channel),
    normalizeDigits(channel?.callerId),
    normalizeDigits(channel?.extension)
  ].filter(Boolean);
}

function bestExternalChannelNumber(candidates, extensionNumber = "", configuredNumbers = new Set()) {
  const member = normalizeDigits(extensionNumber);
  return candidates.find((number) => {
    const normalized = normalizeDigits(number);
    return normalized && normalized !== member && normalized.length >= 6 && !configuredNumbers.has(normalized);
  }) || "";
}

function bestOtherChannelNumber(candidates, extensionNumber = "") {
  const member = normalizeDigits(extensionNumber);
  return candidates.find((number) => {
    const normalized = normalizeDigits(number);
    return normalized && normalized !== member;
  }) || "";
}

function activeChannelDisplayNumber(channel, extensionNumber = "", linkedChannels = [], configuredNumbers = new Set()) {
  if (!channel) return "";
  const member = normalizeDigits(extensionNumber);
  const ownCandidates = channelDisplayNumberCandidates(channel);
  const peerCandidates = (linkedChannels || [])
    .filter((item) => item && (item.uniqueId !== channel.uniqueId || item.channel !== channel.channel))
    .flatMap(channelDisplayNumberCandidates);

  return (
    bestExternalChannelNumber(ownCandidates, member, configuredNumbers) ||
    bestExternalChannelNumber(peerCandidates, member, configuredNumbers) ||
    bestOtherChannelNumber(peerCandidates, member) ||
    bestOtherChannelNumber(ownCandidates, member) ||
    ""
  );
}

function activeChannelStatus(channel) {
  if (!channel) return null;
  const status = queueStatusFromText(channel.state || channel.application || "");
  return status.tone && status.tone !== "unavailable"
    ? status
    : { key: "busy", label: "Ligacao", tone: "busy" };
}

function monitorDisplayValue(value) {
  const text = String(value || "").trim();
  return text && text !== "-" ? text : "";
}

function relatedChannelsFor(channel, channelIndex = new Map()) {
  if (!channel) return [];
  const related = new Map();
  [channel.linkedId, channel.uniqueId].filter(Boolean).forEach((key) => {
    (channelIndex.get(key) || []).forEach((item) => {
      related.set(`${item.uniqueId || ""}:${item.channel || ""}`, item);
    });
  });
  return [...related.values()];
}

function parseCsvLine(line) {
  const columns = [];
  let current = "";
  let inQuotes = false;

  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    const next = line[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      columns.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  columns.push(current);
  return columns.map((value) => value.trim());
}

function parseRegistrationLogs(raw, config = {}) {
  return require('./src/sip-log').parseSipLogs(raw, config);
}

async function readRegistrationLogs(config) {
  const logPaths = [
    process.env.ASTERISK_MESSAGES_LOG || "/var/log/asterisk/messages.log",
    process.env.ASTERISK_SECURITY_LOG || "/var/log/asterisk/security.log"
  ];
  const chunks = await Promise.all(
    logPaths.map((logPath) => readLogTail(logPath, 500))
  );
  const raw = chunks.filter(Boolean).join("\n");
  return parseRegistrationLogs(raw, config || await getConfig());
}

async function readPbxStatusFresh(config) {
  const [endpointOutput, registrationOutput, queueOutput, channelOutput, logs, manualPauses, idleByExtension, dailyCalls] = await Promise.all([
    runAsteriskRead("endpoints"),
    runAsteriskRead("registrations"),
    runAsteriskRead("queues").catch(() => null),
    runAsteriskRead("channels").catch(() => null),
    readRegistrationLogs(config),
    readExtensionPauses(),
    monitorHistoricalStats(config),
    readPbxReportCalls(config, {skipRecordingScan:true, readOnly:true, query:{dateStart:new Date(`${localDateKey()}T00:00:00`).toISOString()}})
  ]);
  const inactive = inactiveNumbers(config);
  config = operationalConfig(config, inactive);
  const endpoints = parseEndpointOutput(endpointOutput);
  const todayCalls = dailyCalls.filter(c => localDateKey(parseFlexibleDate(c.startedAt)) === localDateKey());
  const registrations = parseRegistrationsOutput(registrationOutput);
  const queueStats = parseQueueOutput(queueOutput || "");
  const overflowOwners = new Map(config.queues.filter(q=>q.fallbackType==='queues').map(q=>[`overflow-${q.id}`,q.id]));
  for (const parsed of queueStats) {
    const parent = queueStats.find(q=>q.id===overflowOwners.get(parsed.id));
    if(parent) {
      parent.callsWaiting += parsed.callsWaiting || 0;
      parent.waiting = [...(parent.waiting || []), ...(parsed.waiting || []).map(c=>({...c,queue:parent.id,actualQueue:parsed.id}))];
    }
  }
  const activeChannels = parseChannelOutput(channelOutput || "");
  const byId = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
  const queueById = new Map(queueStats.map((queue) => [queue.id, queue]));
  const channelByExtension = new Map();
  const channelsByLinkedId = activeChannels.reduce((acc, channel) => {
    [channel.linkedId, channel.uniqueId].filter(Boolean).forEach((key) => {
      const items = acc.get(key) || [];
      items.push(channel);
      acc.set(key, items);
    });
    return acc;
  }, new Map());
  const readAt = Date.now();
  const configuredExtensionNumbers = new Set((config.extensions || []).map((extension) => String(extension.number)));
  const presenceEvents = [];

  activeChannels.forEach((channel) => {
    activeChannelExtensionCandidates(channel, configuredExtensionNumbers).forEach((extension) => {
      if (!channelByExtension.has(extension)) channelByExtension.set(extension, channel);
    });
  });

  const waitingChannelsByQueue = activeChannels.reduce((acc, channel) => {
    if (!/^Queue$/i.test(channel.application || "")) return acc;
    const nativeQueueId = String(channel.data || "").split(",")[0] || "";
    const queueId = overflowOwners.get(nativeQueueId) || nativeQueueId;
    if (!queueId) return acc;
    const items = acc.get(queueId) || [];
    items.push(channel);
    acc.set(queueId, items);
    return acc;
  }, new Map());

  let deskBusy;
  let deskReliable = crmDialer.availabilityFresh();
  try { deskBusy = crmDialer.busyExtensions(); } catch { deskReliable = false; deskBusy = crmDialer.lastBusyExtensions(); }
  const extensions = config.extensions.map((extension) => {
    const endpoint = mergedEndpointStatus(byId, extension.number);
    const pause = pauseRecordFor(manualPauses, extension.number, readAt);
    const stats = idleByExtension.get(String(extension.number)) || {};
    const channel = channelByExtension.get(String(extension.number));
    const state = endpoint.state;
    const registered = endpoint.registered || Boolean(channel);
    const activePause = pause;
    const { event, ...presence } = updateExtensionPresence(extension.number, registered, readAt);
    if (event) presenceEvents.push(event);
    const endpointStatus = queueStatusFromText(channel?.state || state || "");
    const idle = updateExtensionIdle(
      extension.number,
      registered,
      extensionHasActiveCallForIdle(endpointStatus.key, channel),
      readAt,
      presence.onlineSince,
      stats.lastCallActivityAt
    );
    return {
      number: extension.number,
      name: extension.name,
      department: extension.department,
      state,
      registered,
      paused: Boolean(activePause),
      pauseExpired: Boolean(activePause?.expired),
      pauseDeadline: activePause?.deadline || "",
      crmBusy: deskBusy.has(extension.number),
      captureReady: endpoint.registered && !deskBusy.has(extension.number) && !activePause && !channel && endpointStatus.key === "available"
        && !queueStats.some((q) => q.agents.some((a) => String(a.number) === String(extension.number) && a.pauseName)),
      pauseReason: activePause?.reason || "",
      pauseSeconds: activePause?.pauseSeconds || 0,
      pauseDurationLabel: activePause?.pauseDurationLabel || "",
      pauseId: activePause?.pauseId || "",
      pauseStartedAt: activePause?.startedAt || "",
      idleSeconds: idle.idleSeconds ?? null,
      idleTime: idle.idleTime || "",
      idleSince: idle.idleSince || "",
      lastInboundCallAt: "",
      callsMadeToday: stats.callsMadeToday || 0,
      callsReceivedToday: stats.callsReceivedToday || 0,
      ...presence,
      channels: endpoint.channels || "0 of inf",
      contacts: endpoint.contacts || [],
      channel: channel?.channel || "",
      duration: channel ? secondsToHuman(channel.duration) : "",
      currentNumber: activeChannelDisplayNumber(
        channel,
        extension.number,
        relatedChannelsFor(channel, channelsByLinkedId),
        configuredExtensionNumbers
      )
    };
  });

  [...extensionPresence.keys()].forEach((number) => {
    if (!configuredExtensionNumbers.has(number)) extensionPresence.delete(number);
  });
  [...extensionIdleSince.keys()].forEach((number) => {
    if (!configuredExtensionNumbers.has(number)) extensionIdleSince.delete(number);
  });

  const queues = (config.queues || []).map((queueConfig) => {
    const parsed = queueById.get(queueConfig.id) || {};
    const parsedAgents = (parsed.agents || []).filter(agent => !inactive.has(String(agent.number)));
    const parsedByNumber = parsedAgents.reduce((acc, agent) => {
      const key = String(agent.number);
      acc.set(key, betterQueueAgent(acc.get(key), agent));
      return acc;
    }, new Map());
    const configuredMembers = [...new Set((queueConfig.members || []).map(String).filter(Boolean))];
    const liveOnlyMembers = parsedAgents.map((agent) => String(agent.number)).filter((member) => !configuredMembers.includes(member));
    const allMembers = [...configuredMembers, ...liveOnlyMembers];
    const fallbackAgents = allMembers.map((member) => {
      const endpoint = mergedEndpointStatus(byId, member);
      const channel = channelByExtension.get(member);
      const parsedAgent = parsedByNumber.get(member) || {};
      const manualPause = pauseRecordFor(manualPauses, member, readAt);
      const stats = idleByExtension.get(String(member)) || {};
      const endpointRegistered = endpoint.registered || Boolean(channel);
      const { event, ...presence } = updateExtensionPresence(member, endpointRegistered, readAt);
      if (event) presenceEvents.push(event);
      const parsedStatus = queueStatusFromText(parsedAgent.statusLabel || parsedAgent.status || "");
      const endpointStatus = queueStatusFromText(channel?.state || endpoint.state || "Nao carregado");
      const activeManualPause = endpointRegistered ? manualPause : null;
      const channelStatus = activeChannelStatus(channel);
      const status = deskBusy.has(member) ? { key: "campanhas", label: "Em atendimento no Campanhas", tone: "campanhas" } :
        !endpointRegistered
          ? { key: "unavailable", label: "Offline", tone: "unavailable" }
          : channelStatus
          ? channelStatus
          : activeManualPause || parsedStatus.tone === "paused"
          ? { key: "paused", label: "Pausado", tone: "paused" }
          : parsedStatus.tone && parsedStatus.tone !== "unavailable"
            ? parsedStatus
            : endpointStatus.tone && endpointStatus.tone !== "unavailable"
              ? endpointStatus
              : { key: "available", label: "Disponivel", tone: "available" };
      const idle = updateExtensionIdle(
        member,
        endpointRegistered,
        extensionHasActiveCallForIdle(status.key, channel),
        readAt,
        presence.onlineSince,
        stats.lastCallActivityAt
      );
      const extension = config.extensions.find((item) => item.number === member) || {};
      return {
        interface: parsedAgent.interface || `PJSIP/${member}`,
        number: member,
        name: extension.name || member,
        penalty: parsedAgent.penalty || "",
        status: status.key,
        statusLabel: status.label,
        statusTone: status.tone,
        registered: endpointRegistered,
        sipState: endpoint.state || "Nao carregado",
        ...presence,
        callsTaken: Number(parsedAgent.callsTaken) || 0,
        loginTime: endpointRegistered ? presence.onlineDurationLabel : "-",
        channel: channel?.channel || "",
        duration: channel ? secondsToHuman(channel.duration) : monitorDisplayValue(parsedAgent.duration),
        flow: monitorDisplayValue(parsedAgent.flow) || channel?.application || "",
        currentNumber: channel
          ? activeChannelDisplayNumber(
              channel,
              member,
              relatedChannelsFor(channel, channelsByLinkedId),
              configuredExtensionNumbers
            )
          : monitorDisplayValue(parsedAgent.currentNumber),
        idleSeconds: idle.idleSeconds ?? null,
        idleTime: idle.idleTime || "",
        idleSince: idle.idleSince || "",
        lastInboundCallAt: "",
        lastCallActivityAt: stats.lastCallActivityAt || "",
        callsMadeToday: stats.callsMadeToday || 0,
        callsReceivedToday: stats.callsReceivedToday || 0,
        pauseName: activeManualPause?.reason || parsedAgent.pauseName || "",
        pauseExpired: Boolean(manualPause?.expired),
        pauseDeadline: activeManualPause?.deadline || "",
        pauseReason: activeManualPause?.reason || "",
        pauseSeconds: activeManualPause?.pauseSeconds || Number(parsedAgent.pauseSeconds) || 0,
        pauseDurationLabel: activeManualPause?.pauseDurationLabel || parsedAgent.pauseDurationLabel || "",
        pauseStartedAt: activeManualPause?.startedAt || parsedAgent.pauseStartedAt || ""
      };
    });

    const agents = fallbackAgents.map((agent) => {
      const extension = config.extensions.find((item) => item.number === agent.number) || {};
      const channel = channelByExtension.get(agent.number);
      return {
        ...agent,
        name: extension.name || agent.name || agent.number,
        channel: agent.channel || channel?.channel || "",
        duration: channel ? secondsToHuman(channel.duration) : monitorDisplayValue(agent.duration),
        flow: monitorDisplayValue(agent.flow) || channel?.application || "",
        currentNumber: channel
          ? activeChannelDisplayNumber(
              channel,
              agent.number,
              relatedChannelsFor(channel, channelsByLinkedId),
              configuredExtensionNumbers
            )
          : monitorDisplayValue(agent.currentNumber),
        idleSeconds: agent.idleSeconds ?? null,
        idleTime: agent.idleTime || "",
        idleSince: agent.idleSince || "",
        lastInboundCallAt: agent.lastInboundCallAt || "",
        callsMadeToday: agent.callsMadeToday || 0,
        callsReceivedToday: agent.callsReceivedToday || 0,
        pauseReason: agent.pauseReason || "",
        pauseSeconds: Number(agent.pauseSeconds) || 0,
        pauseDurationLabel: agent.pauseDurationLabel || "",
        pauseStartedAt: agent.pauseStartedAt || ""
      };
    });

    const counts = agents.reduce(
      (total, agent) => {
        total[agent.statusTone] = (total[agent.statusTone] || 0) + 1;
        return total;
      },
      { available: 0, paused: 0, busy: 0, ringing: 0, unavailable: 0 }
    );

    return {
      id: queueConfig.id,
      name: queueConfig.name || parsed.name || queueConfig.id,
      strategy: parsed.strategy || queueConfig.strategy,
      callsWaiting: Number(parsed.callsWaiting) || 0,
      completed: todayCalls.filter(c => c.queue === queueConfig.id && c.status === "answered").length,
      abandoned: todayCalls.filter(c => c.queue === queueConfig.id && callOutcomes.isMissed(c)).length,
      holdTime: Number(parsed.holdTime) || 0,
      holdTimeLabel: secondsToHuman(parsed.holdTime || 0),
      talkTime: Number(parsed.talkTime) || 0,
      talkTimeLabel: secondsToHuman(parsed.talkTime || 0),
      productivity: agents.length ? Math.round(((counts.available || 0) + (counts.busy || 0) + (counts.ringing || 0)) / agents.length * 100) : 0,
      serviceLevel: Number(parsed.serviceLevel) || 0,
      serviceLevelSeconds: Number(parsed.serviceLevelSeconds) || queueConfig.timeout || 0,
      counts,
      agents,
      waiting: (parsed.waiting || []).map((call) => {
        const channel = (waitingChannelsByQueue.get(queueConfig.id) || []).find((item) => item.channel === call.channel);
        return {
          ...call,
          callerId: channel?.callerId || "",
          channel: channel?.channel || "",
          duration: channel?.duration || 0
        };
      })
    };
  });

  await appendPresenceEvents(presenceEvents);

  return {
    checkedAt: new Date().toISOString(),
    idleObservedAt: endpoints.length && deskReliable && queueOutput !== null && channelOutput !== null ? readAt : null,
    extensions,
    queues,
    waitingCalls: queues.flatMap((queue) => (queue.waiting || []).map((call) => ({ ...call, queueName: queue.name }))),
    activeChannels,
    trunk: {
      name: "trunk-operadora",
      server: config.trunk.sipServer,
      registration: registrations.find((item) => item.id === "trunk-operadora-registration") || null,
      endpoint: byId.get("trunk-operadora") || null
    },
    logs
  };
}

async function readPbxStatus(config, { fresh = false } = {}) {
  const revision = configRevision(config);
  const now = Date.now();
  const ttl = Math.max(250, Number(process.env.PBX_STATUS_CACHE_MS || 750));
  if (!fresh && pbxStatusCache.revision === revision) {
    if (pbxStatusCache.pending) return pbxStatusCache.pending;
    if (pbxStatusCache.value && pbxStatusCache.expiresAt > now) return pbxStatusCache.value;
  }
  const pending = readPbxStatusFresh(config);
  pbxStatusCache = { revision, expiresAt: 0, value: null, pending };
  try {
    const value = await pending;
    if (pbxStatusCache.pending === pending) {
      pbxStatusCache = { revision, expiresAt: Date.now() + ttl, value, pending: null };
    }
    return value;
  } catch (error) {
    if (pbxStatusCache.pending === pending) pbxStatusCache = { revision: "", expiresAt: 0, value: null, pending: null };
    throw error;
  }
}

function recentReportCalls(calls, limit = 200) {
  return calls.map((call) => ({ call, time: reportCallTime(call) }))
    .sort((left, right) => right.time - left.time).slice(0, limit).map(({ call }) => call);
}

function trunkRegistrationStates(config, registrations) {
  const configured = Array.isArray(config.trunks) && config.trunks.length ? config.trunks : [{ ...(config.trunk || {}), id: "trunk-operadora" }];
  return Object.fromEntries(configured.map((trunk, index) => {
    const id = String(trunk.id || (index === 0 ? "trunk-operadora" : `trunk-${index + 1}`));
    const status = registrations.find((item) => item.id === `${id}-registration`)?.status?.toLowerCase();
    return [id, trunk.active === false ? "disabled" : trunkPolicy.authMode(trunk) === "ip" ? "ip" : status === "registered" ? "registered" : status === "rejected" ? "rejected" : "unregistered"];
  }));
}

async function readReports(sourceConfig = null) {
  const config = sourceConfig || await getConfig();
  const calls = await readPbxReportCalls(config, { skipRecordingScan: true, limit: 200 });
  return calls.map((call) => ({
    callerId: call.callerId,
    source: call.source,
    destination: call.destination,
    context: call.context,
    channel: call.channel,
    destinationChannel: call.destinationChannel,
    lastApp: call.lastApp,
    lastData: call.lastData,
    startedAt: call.startedAt,
    answeredAt: call.answeredAt,
    endedAt: call.endedAt,
    duration: String(call.duration),
    billsec: String(call.billsec),
    disposition: call.disposition,
    amaflags: call.amaflags,
    accountCode: call.accountCode,
    uniqueId: call.uniqueId,
    userField: call.userField,
    protocol: call.protocol || "",
    sequence: call.sequence,
    extension: call.extension,
    extensionName: call.extensionName,
    department: call.department,
    type: call.type
  }));
}

async function findCdrPaths() {
  const cdrCandidates = [
    process.env.ASTERISK_CDR_CSV,
    "/var/log/asterisk/cdr-custom/Master.csv",
    "/var/log/asterisk/cdr-csv/Master.csv"
  ].filter(Boolean);
  const existing = await Promise.all(cdrCandidates.map(async (candidate) => ((await fs.pathExists(candidate)) ? candidate : "")));
  return [...new Set(existing.filter(Boolean))];
}

function parseFlexibleDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = String(value).trim();
  const direct = new Date(text);
  if (!Number.isNaN(direct.getTime())) return direct;
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (match) {
    const [, year, month, day, hour, minute, second] = match;
    const parsed = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second));
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  return null;
}

function isoDateTime(value) {
  const parsed = parseFlexibleDate(value);
  if (!parsed) return String(value || "");
  return parsed.toISOString();
}

function hasLikelyCdrDate(value) {
  return Boolean(parseFlexibleDate(value));
}

function secondsToHuman(totalSeconds) {
  const total = Math.max(0, Number(totalSeconds) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
  if (minutes) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  return `${seconds}s`;
}

let extensionIdleCache = { key: "", expiresAt: 0, value: null, pending: null };
function monitorHistoricalStats(config) {
  const key = `${configRevision(config)}:${localDateKey()}`;
  const previous = extensionIdleCache.key === key ? extensionIdleCache.value : null;
  void buildExtensionIdleIndex(config).catch((error) => console.warn("[monitor] Estatisticas pendentes:", error.message));
  return previous || new Map();
}

async function buildExtensionIdleIndex(config) {
  const key = `${configRevision(config)}:${localDateKey()}`;
  if (extensionIdleCache.key === key) {
    if (extensionIdleCache.pending) return extensionIdleCache.pending;
    if (extensionIdleCache.expiresAt > Date.now()) return extensionIdleCache.value;
  }
  const entry = { key, expiresAt: 0, value: extensionIdleCache.key === key ? extensionIdleCache.value : null, pending: null };
  extensionIdleCache = entry;
  entry.pending = computeExtensionIdleIndex(config);
  try {
    entry.value = await entry.pending;
    entry.expiresAt = Date.now() + 15000;
    return entry.value;
  } finally {
    entry.pending = null;
  }
}

async function computeExtensionIdleIndex(config) {
  const now = Date.now();
  const today = localDateKey(new Date(now));
  const extensions = (config.extensions || []).map((extension) => String(extension.number || "")).filter(Boolean);
  if (!extensions.length) return new Map();

  const calls = await readPbxReportCalls(config, { skipRecordingScan: true, readOnly: true });
  const statsByExtension = new Map(extensions.map((number) => [number, { callsMadeToday: 0, callsReceivedToday: 0, lastCallActivityAt: "" }]));
  const matchers = extensions.map((number) => ({ number, digits: normalizeDigits(number), pattern: new RegExp(`(?:PJSIP|SIP|Local)/(?:web-)?${normalizeDigits(number)}(?:[-/@]|\\b)|\\b${normalizeDigits(number)}\\b`, "i") }));

  let scanned = 0;
  for (const call of calls) {
    const receivedAt = parseFlexibleDate(call.endedAt || call.answeredAt || call.startedAt || call.calldate);
    if (!receivedAt) continue;
    const callDate = localDateKey(receivedAt);

    const values = [call.extension, call.source, call.destination, call.originalDestination, call.src, call.dst].map(normalizeDigits);
    const channels = `${call.channel || ""} ${call.destinationChannel || call.dstchannel || ""} ${call.lastData || call.lastdata || ""}`;
    matchers.forEach(({ number, digits, pattern }) => {
      if (!digits || !values.includes(digits) && !pattern.test(channels)) return;
      const stats = statsByExtension.get(number) || { callsMadeToday: 0, callsReceivedToday: 0, lastCallActivityAt: "" };
      if (callDate === today) {
        if (call.type === "outbound") stats.callsMadeToday += 1;
        if (call.type === "inbound") stats.callsReceivedToday += 1;
      }
      const currentLastMs = Date.parse(stats.lastCallActivityAt || "") || 0;
      if (receivedAt.getTime() > currentLastMs) stats.lastCallActivityAt = receivedAt.toISOString();
      statsByExtension.set(number, stats);
    });
    if (++scanned % 500 === 0) await new Promise(resolve => setImmediate(resolve));
  }

  return new Map(
    extensions.map((number) => {
      const stats = statsByExtension.get(number) || { callsMadeToday: 0, callsReceivedToday: 0, lastCallActivityAt: "" };
      return [
        number,
        {
          idleSeconds: null,
          idleTime: "",
          lastInboundCallAt: "",
          ...stats
        }
      ];
    })
  );
}

function normalizeReportStatus(disposition) {
  const value = String(disposition || "").trim().toUpperCase();
  if (value === "ANSWERED") return "answered";
  if (value === "NO ANSWER" || value === "NOANSWER") return "no_answer";
  if (value === "BUSY") return "busy";
  if (value === "FAILED" || value === "CONGESTION" || value === "CHANUNAVAIL") return "failed";
  if (value === "CANCEL" || value === "CANCELLED" || value === "CANCELED") return "canceled";
  if (value === "REJECTED") return "rejected";
  return value ? value.toLowerCase().replace(/\s+/g, "_") : "unknown";
}

function reportStatusLabel(status) {
  return {
    answered: "Atendida",
    no_answer: "Não atendida",
    busy: "Ocupada",
    failed: "Falhou",
    canceled: "Cancelada",
    rejected: "Rejeitada",
    unknown: "Desconhecida"
  }[status] || status;
}

function extensionNumbers(config) {
  return new Set((config.extensions || []).map((extension) => String(extension.number)));
}

function reportChannelExtensionCandidates(call) {
  return [call.channel, call.dstchannel, call.lastdata]
    .flatMap((value) => [...String(value || "").matchAll(/(?:PJSIP|SIP|Local)\/(?:web-)?([^/@,\s-]+)/gi)].map((match) => match[1]));
}

function inferReportExtension(call, config, type = inferReportType(call, config)) {
  const extensions = extensionNumbers(config);
  const topology = reportChannelExtensionCandidates(call);
  const candidates = type === "inbound"
    ? [call.dst, ...topology]
    : type === "outbound"
      ? [call.src, ...topology]
      : [call.src, call.dst, ...topology];
  return candidates.filter(Boolean).map(String).find((candidate) => extensions.has(candidate)) || "";
}

function inferReportType(call, config) {
  const extensions = extensionNumbers(config);
  const src = String(call.src || "");
  const dst = String(call.dst || "");
  const explicitDirection = String(call.direction || "").toLowerCase();
  if (["inbound", "outbound", "internal"].includes(explicitDirection)) return explicitDirection;
  const context = String(call.dcontext || "").toLowerCase();
  const channelName = String(call.channel || "").toLowerCase();
  const dstChannelName = String(call.dstchannel || "").toLowerCase();
  const lastData = String(call.lastdata || "").toLowerCase();
  const channel = `${channelName} ${dstChannelName} ${lastData}`;
  if (/(^|\/)trunk-|trunk-operadora|operadora/.test(channelName)) return "inbound";
  if (/inbound|entrada|ivr-|ringgroup|queue|support|from-trunk|trunk/.test(context)) return "inbound";
  if (/trunk-operadora|@trunk|from-internal|outbound|saida/.test(channel) || (extensions.has(src) && !extensions.has(dst))) return "outbound";
  if (extensions.has(src) && extensions.has(dst)) return "internal";
  if (extensions.has(src) || extensions.has(dst)) return extensions.has(src) && extensions.has(dst) ? "internal" : extensions.has(src) ? "outbound" : "inbound";
  return "inbound";
}

function inferTrunk(call, config) {
  const joined = `${call.channel || ""} ${call.dstchannel || ""} ${call.lastdata || ""} ${call.peeraccount || ""}`;
  const configuredTrunk = normalizeReportTrunk(joined, config);
  if (configuredTrunk) return configuredTrunk;
  return /trunk|from-trunk|inbound/.test(String(call.dcontext || "").toLowerCase()) ? (config.outbound?.defaultTrunk || "trunk-operadora") : "";
}

function normalizeReportTrunk(value, config) {
  const source = String(value || "").toLowerCase();
  if (source === "whatsapp" || /(?:^|\s)audiosocket\//.test(source)) return "WhatsApp";
  if (!source) return "";
  const configuredIds = [
    ...(Array.isArray(config.trunks) ? config.trunks.map((trunk) => trunk.id) : []),
    config.outbound?.defaultTrunk,
    config.trunk?.id,
    "trunk-operadora"
  ]
    .map((id) => String(id || "").trim())
    .filter(Boolean)
    .filter((id, index, ids) => ids.indexOf(id) === index)
    .sort((left, right) => right.length - left.length);

  return configuredIds.find((id) => {
    const escaped = id.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[/@\\s,])${escaped}(?=$|[/@\\s,]|-[0-9a-f]{6,}(?:$|[/@\\s,]))`, "i").test(source);
  }) || "";
}

function inferQueue(call, config) {
  const context = String(call.dcontext || "").trim();
  const queueArgument = /^queue$/i.test(String(call.lastapp || "")) ? String(call.lastdata || "").split(",")[0].trim() : "";
  const queue = (config.queues || []).find((item) =>
    context.toLowerCase() === `queue-${String(item.id).toLowerCase()}` || queueArgument.toLowerCase() === String(item.id).toLowerCase()
  );
  return queue?.id || "";
}

function inferDid(call, type) {
  if (call.did) return call.did;
  if (type !== "inbound") return "";
  const dst = String(call.dst || "");
  return dst && !/^s$/i.test(dst) ? dst : "";
}

function reportDestinationForType(raw, type, extension) {
  const whatsappTarget = String(raw.userfield || raw.userField || "").match(/^dialer:wa-[0-9a-f-]+:(?:answered|accepted):(\d{12,13}):whatsapp(?:$|[;\s])/i)?.[1];
  if (whatsappTarget) return whatsappTarget;
  if (type === "inbound" && extension) return extension;
  return raw.dst;
}

function extractCallProtocol(value) {
  const text = String(value || "");
  return (
    (text.match(/(?:^|[;,|\s])protocol=([0-9]{8,})/i) || [])[1] ||
    (text.match(/\b(20\d{8})\b/) || [])[1] ||
    ""
  );
}

function inferRecordingName(call) {
  const values = [call.recordingfile, call.userfield, call.lastdata].filter(Boolean);
  for (const value of values) {
    const text = String(value);
    const found = text.split(/[|,;]/).find((part) => browserRecordingExtensions.has(path.extname(part.trim()).toLowerCase()));
    if (found) return path.basename(found.trim());
  }
  return "";
}

function parseIvrOutcome(userField) {
  const match = String(userField || "").match(/^ivr:([a-zA-Z0-9_.-]+):([0-9#*]|timeout|invalid|maxattempts)$/);
  return match ? { menu: match[1], option: match[2] } : { menu: "", option: "" };
}

function mapCdrColumns(columns, index, config) {
  const isAsteriskCsv = hasLikelyCdrDate(columns[9]) && !hasLikelyCdrDate(columns[8]);
  const raw = isAsteriskCsv
    ? {
        id: "",
        calldate: columns[9] || "",
        callerid: columns[4] || "",
        src: columns[1] || "",
        dst: columns[2] || "",
        dcontext: columns[3] || "",
        channel: columns[5] || "",
        dstchannel: columns[6] || "",
        lastapp: columns[7] || "",
        lastdata: columns[8] || "",
        start: columns[9] || "",
        answer: columns[10] || "",
        end: columns[11] || "",
        duration: Number(columns[12] || 0),
        billsec: Number(columns[13] || 0),
        disposition: columns[14] || "",
        amaflags: columns[15] || "",
        accountcode: columns[0] || "",
        uniqueid: columns[16] || "",
        linkedid: columns[16] || "",
        peeraccount: "",
        recordingfile: "",
        trunk: "",
        did: "",
        queue: "",
        direction: "",
        userfield: columns[17] || "",
        sequence: columns[18] || "",
        dialstatus: "",
        hangupcause: ""
      }
    : {
        id: "",
        calldate: columns[8] || columns[0] || "",
        callerid: columns[0] || "",
        src: columns[1] || "",
        dst: columns[2] || "",
        dcontext: columns[3] || "",
        channel: columns[4] || "",
        dstchannel: columns[5] || "",
        lastapp: columns[6] || "",
        lastdata: columns[7] || "",
        start: columns[8] || "",
        answer: columns[9] || "",
        end: columns[10] || "",
        duration: Number(columns[11] || 0),
        billsec: Number(columns[12] || 0),
        disposition: columns[13] || "",
        amaflags: columns[14] || "",
        accountcode: columns[15] || "",
        uniqueid: columns[16] || "",
        linkedid: columns[16] || "",
        peeraccount: "",
        recordingfile: "",
        trunk: "",
        did: "",
        queue: "",
        direction: "",
        userfield: columns[17] || "",
        sequence: columns[18] || "",
        dialstatus: columns[26] || "",
        hangupcause: columns[27] || ""
      };

  if (!isAsteriskCsv && columns.length >= 25) {
    raw.linkedid = columns[17] || raw.linkedid;
    raw.peeraccount = columns[18] || "";
    raw.recordingfile = columns[19] || "";
    raw.trunk = columns[20] || "";
    raw.did = columns[21] || "";
    raw.queue = columns[22] || "";
    raw.userfield = columns[23] || "";
    raw.sequence = columns[24] || "";
    raw.direction = columns[25] || "";
  } else if (!isAsteriskCsv && columns.length >= 22) {
    raw.recordingfile = columns[18] || "";
    raw.trunk = columns[19] || "";
    raw.did = columns[20] || "";
    raw.queue = columns[21] || "";
    raw.userfield = columns[22] || raw.userfield;
  }

  const status = normalizeReportStatus(raw.disposition);
  const type = inferReportType(raw, config);
  const extension = inferReportExtension(raw, config, type);
  const protocol = extractCallProtocol(raw.userfield) || extractCallProtocol(raw.accountcode);
  const ivrOutcome = parseIvrOutcome(raw.userfield);
  const destination = reportDestinationForType(raw, type, extension);
  const extensionInfo = (config.extensions || []).find((item) => item.number === extension) || {};
  const started = parseFlexibleDate(raw.start || raw.calldate);
  const ended = parseFlexibleDate(raw.end);
  const duration = Number(raw.duration) || (started && ended ? Math.max(0, Math.round((ended.getTime() - started.getTime()) / 1000)) : 0);
  const billsec = Number(raw.billsec) || 0;
  const waitsec = Math.max(0, duration - billsec);
  const recordingFile = inferRecordingName(raw);
  const uniqueId = raw.uniqueid || `${raw.start || raw.calldate}-${index}`;

  return {
    id: uniqueId || String(index),
    calldate: raw.calldate,
    callerId: raw.callerid,
    src: raw.src,
    dst: raw.dst,
    source: raw.src,
    destination,
    originalDestination: raw.dst,
    context: raw.dcontext,
    dcontext: raw.dcontext,
    channel: raw.channel,
    destinationChannel: raw.dstchannel,
    dstchannel: raw.dstchannel,
    lastApp: raw.lastapp,
    lastapp: raw.lastapp,
    lastData: raw.lastdata,
    lastdata: raw.lastdata,
    startedAt: isoDateTime(raw.start || raw.calldate),
    answeredAt: isoDateTime(raw.answer),
    endedAt: isoDateTime(raw.end),
    duration,
    durationLabel: secondsToHuman(duration),
    billsec,
    billsecLabel: secondsToHuman(billsec),
    waitsec,
    waitsecLabel: secondsToHuman(waitsec),
    disposition: raw.disposition,
    status,
    statusLabel: reportStatusLabel(status),
    type,
    typeLabel: { inbound: "Entrada", outbound: "Saida", internal: "Interna" }[type] || type,
    amaflags: raw.amaflags,
    accountCode: raw.accountcode,
    uniqueId,
    linkedId: raw.linkedid || raw.uniqueid || "",
    peeraccount: raw.peeraccount,
    recordingFile,
    hasRecording: Boolean(recordingFile),
    recordingExists: false,
    recordingPlayable: Boolean(recordingFile),
    extension,
    extensionName: extensionInfo.name || "",
    department: extensionInfo.department || "",
    observedTrunk: normalizeReportTrunk(raw.trunk, config) || normalizeReportTrunk([raw.channel,raw.dstchannel,raw.lastdata].filter(Boolean).join(" "), config),
    trunk: normalizeReportTrunk(raw.trunk, config) || inferTrunk(raw, config),
    did: raw.did || inferDid(raw, type),
    queue: raw.queue || inferQueue(raw, config),
    ivrMenu: ivrOutcome.menu,
    ivrOption: ivrOutcome.option,
    protocol,
    direction: raw.direction || type,
    dialstatus: raw.dialstatus || "",
    hangupcause: raw.hangupcause || "",
    userField: raw.userfield,
    sequence: raw.sequence,
    sipCallId: (String(raw.userfield || "").match(/sip-call-id=([^;,]+)/i) || [])[1] || "",
    technicalLogs: []
  };
}

function mapDbCdrRow(row, index, config) {
  return mapCdrColumns([
    row.callerid || "",
    row.src || "",
    row.dst || "",
    row.dcontext || "",
    row.channel || "",
    row.dstchannel || "",
    row.lastapp || "",
    row.lastdata || "",
    row.start_at || row.calldate || "",
    row.answer_at || "",
    row.end_at || "",
    row.duration || 0,
    row.billsec || 0,
    row.disposition || "",
    row.amaflags || "",
    row.accountcode || "",
    row.uniqueid || "",
    row.linkedid || row.uniqueid || "",
    row.peeraccount || "",
    row.recordingfile || "",
    row.trunk || "",
    row.did || "",
    row.queue || "",
    row.userfield || "",
    row.sequence || "",
    row.direction || "",
    row.dialstatus || row.raw?.dialstatus || "",
    row.hangupcause || row.raw?.hangupcause || ""
  ].map((value) => value?.toISOString?.() || value), index, config);
}

function reportCallTime(call, field = "startedAt") {
  return parseFlexibleDate(call[field])?.getTime() || 0;
}

function protocolNumberMatches(eventNumber, candidates = []) {
  const eventDigits = normalizeDigits(eventNumber);
  if (!eventDigits) return true;
  return candidates.some((value) => {
    const candidate = normalizeDigits(value);
    if (!candidate) return false;
    if (eventDigits.length <= 4 || candidate.length <= 4) return eventDigits === candidate;
    return eventDigits === candidate || eventDigits.endsWith(candidate) || candidate.endsWith(eventDigits);
  });
}

function protocolExtensionMatches(extension, call) {
  const number = normalizeDigits(extension);
  if (!number) return false;
  const values = [
    call.extension,
    call.source,
    call.destination,
    call.originalDestination,
    call.src,
    call.dst
  ].map(normalizeDigits);
  if (values.includes(number)) return true;
  return new RegExp(`(?:PJSIP|SIP|Local)/(?:web-)?${number}(?:[-/@]|\\b)|\\b${number}\\b`, "i").test(
    `${call.channel || ""} ${call.destinationChannel || call.dstchannel || ""} ${call.lastData || call.lastdata || ""}`
  );
}

function protocolDirectionKey(value) {
  const text = String(value || "").toLowerCase();
  if (["saida", "saída", "outbound"].includes(text)) return "outbound";
  if (["entrada", "inbound"].includes(text)) return "inbound";
  if (["interna", "internal"].includes(text)) return "internal";
  return text;
}

function protocolCallTime(call) {
  const recorded = reportCallTime(call);
  const epoch = String(call.uniqueId || call.id || "").match(/^(\d{10})\.\d+$/);
  const created = epoch ? Number(epoch[1]) * 1000 : 0;
  // Asterisk can emit another CDR for the same channel at hangup. Its original
  // unique ID retains the creation time and distinguishes rapid repeat calls.
  return created && recorded && created <= recorded + 12 * 60 * 1000 && recorded - created <= 7 * 24 * 60 * 60 * 1000 ? created : recorded;
}

function protocolMatchScore(call, event, callTime = protocolCallTime(call), eventTime = parseFlexibleDate(event.createdAt)?.getTime() || 0) {
  if (call.protocol) return -1;
  if (!callTime || !eventTime) return -1;
  const distance = Math.abs(callTime - eventTime);
  if (distance > 12 * 60 * 1000) return -1;
  const extensionMatch = protocolExtensionMatches(event.extension, call);
  if (!extensionMatch) return -1;
  const numberMatch = protocolNumberMatches(event.number, [
    call.source,
    call.destination,
    call.originalDestination,
    call.src,
    call.dst,
    call.callerId,
    call.lastData,
    call.lastdata
  ]);
  const directionMatch = !event.direction || !call.type || protocolDirectionKey(event.direction) === protocolDirectionKey(call.type);
  return 1000 + (numberMatch ? 500 : 0) + (directionMatch ? 80 : 0) - Math.round(distance / 1000);
}

async function attachCallProtocols(calls) {
  const events = (await readCallProtocolEvents()).filter((event) => event.protocol);
  return attachCallProtocolEvents(calls, events);
}

function attachCallProtocolEvents(calls, events) {
  if (!events.length) return calls;
  const windowMs = 12 * 60 * 1000;
  const buckets = new Map();
  events.forEach((event, index) => {
    const time = parseFlexibleDate(event.createdAt)?.getTime();
    if (!time) return;
    const key = Math.floor(time / windowMs);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push({ event, index, time });
  });
  const used = new Set();
  calls.map((call) => ({ call, time: protocolCallTime(call) }))
    .sort((left, right) => left.time - right.time)
    .forEach(({ call, time }) => {
      if (call.protocol) return;
      let best = null;
      let bestScore = -1;
      const bucket = Math.floor(time / windowMs);
      for (let key = bucket - 1; key <= bucket + 1; key++) {
        for (const { event, index, time: eventTime } of buckets.get(key) || []) {
          if (used.has(index) || !time || Math.abs(time - eventTime) > windowMs) continue;
          const score = protocolMatchScore(call, event, time, eventTime);
          if (score > bestScore || (best && score === bestScore && index < best.index)) {
            best = { event, index };
            bestScore = score;
          }
        }
      }
      if (best && bestScore >= 1000) {
        call.protocol = best.event.protocol;
        used.add(best.index);
      }
    });
  return calls;
}

function extensionCallMatcher(extensionNumber) {
  const number = String(extensionNumber || "").replace(/[^\d]/g, "");
  const endpointPattern = new RegExp(`(?:PJSIP|SIP)/(?:web-)?${number}(?:[-/@]|\\b)`, "i");
  const context = `from-${number}`;
  return (call) => {
    if (!number) return false;
    const values = [
      call.extension,
      call.source,
      call.destination,
      call.originalDestination,
      call.src,
      call.dst
    ].map((value) => String(value || ""));
    if (values.includes(number)) return true;
    if (String(call.context || call.dcontext || "") === context) return true;
    return endpointPattern.test(`${call.channel || ""} ${call.destinationChannel || call.dstchannel || ""} ${call.lastData || call.lastdata || ""}`);
  };
}

function compactExtensionCall(call) {
  const campaignTarget = String(call.userField || call.userfield || "").match(/^dialer:[^:]+:(?:answered|accepted):([+\d]+)(?:$|[:;\s])/i)?.[1];
  const dialedThroughTrunk = (String(call.lastData || "").match(/PJSIP\/([^@,\s]+)@([^,\s]+)/i) || []);
  const browserOrigin = /PJSIP\/web-/i.test(`${call.channel || ""} ${call.destinationChannel || ""}`);
  const customerNumber = campaignTarget || (call.type === "inbound"
    ? call.callerId || call.source || call.src || ""
    : dialedThroughTrunk[1] || call.destination || call.originalDestination || call.dst || "");
  return {
    id: call.id,
    protocol: call.protocol || "",
    startedAt: call.startedAt,
    callerId: call.callerId || "",
    customerNumber,
    source: call.source,
    destination: call.destination,
    originalDestination: call.originalDestination,
    type: call.type,
    typeLabel: call.typeLabel,
    status: call.status,
    statusLabel: call.statusLabel,
    disposition: call.disposition,
    durationLabel: call.durationLabel,
    billsecLabel: call.billsecLabel,
    trunk: call.trunk || dialedThroughTrunk[2] || "",
    trunkDialedNumber: dialedThroughTrunk[1] || "",
    dialstatus: call.dialstatus || "",
    hangupcause: call.hangupcause || "",
    lastApp: call.lastApp,
    lastData: call.lastData,
    channel: call.channel,
    destinationChannel: call.destinationChannel,
    originEndpoint: browserOrigin ? "Navegador" : "Ramal SIP"
  };
}

async function readRecentExtensionCalls(config, extensionNumber, limit = 50) {
  const since = Date.now() - 24 * 60 * 60 * 1000;
  const calls = await readPbxReportCalls(config, { skipRecordingScan: true, readOnly: true,
    query: { dateStart: new Date(Math.floor(since / 60000) * 60000).toISOString() } });
  return calls
    .filter(extensionCallMatcher(extensionNumber))
    .filter((call) => reportCallTime(call) >= since)
    .sort((left, right) => reportCallTime(right) - reportCallTime(left))
    .slice(0, limit)
    .map(compactExtensionCall);
}

function isTechnicalCdrLeg(call) {
  const lastApp = String(call.lastApp || call.lastapp || "").toLowerCase();
  const hasDestinationChannel = Boolean(call.destinationChannel || call.dstchannel);
  if (lastApp === "hangup" && !hasDestinationChannel) return true;
  return !hasDestinationChannel && Number(call.duration) <= 0 && Number(call.billsec) <= 0;
}

function reportCallGroupKey(call) {
  return String(call.linkedId || call.uniqueId || call.id || "");
}

function reportCallRank(call) {
  let rank = 0;
  if (!isTechnicalCdrLeg(call)) rank += 1000;
  if (call.status === "answered") rank += 300;
  if (Number(call.billsec) > 0) rank += 180;
  if (Number(call.duration) > 0) rank += 120;
  if (call.destinationChannel || call.dstchannel) rank += 90;
  if (call.lastApp === "Dial" || call.lastapp === "Dial") rank += 70;
  if (call.lastApp === "Queue" || call.lastapp === "Queue") rank += 70;
  if (call.trunk) rank += 40;
  if (call.recordingFile) rank += 30;
  if (call.queue) rank += 20;
  return rank;
}

function preferredReportUserField(primary, secondary) {
  const fields = [primary.userField, secondary.userField].filter(Boolean);
  return fields.sort((left, right) => {
    const score = (value) => {
      const text = String(value).toLowerCase();
      if (text.includes(":accepted:")) return 100;
      if (text.startsWith("dialer:")) return 80;
      if (text.startsWith("ivr:")) return 60;
      if (text.startsWith("pbx-supervision")) return 40;
      if (text === String(primary.linkedId || secondary.linkedId || "").toLowerCase()) return -10;
      return 0;
    };
    return score(right) - score(left);
  })[0] || "";
}

function mergeReportCallLegs(primary, secondary) {
  const started = [primary.startedAt, secondary.startedAt].filter(Boolean).sort((left, right) => reportCallTime({ startedAt: left }) - reportCallTime({ startedAt: right }))[0];
  const ended = [primary.endedAt, secondary.endedAt].filter(Boolean).sort((left, right) => reportCallTime({ startedAt: right }) - reportCallTime({ startedAt: left }))[0];
  const duration = Math.max(Number(primary.duration) || 0, Number(secondary.duration) || 0);
  const billsec = Math.max(Number(primary.billsec) || 0, Number(secondary.billsec) || 0);
  const waitsec = Math.max(0, duration - billsec);
  const extension = primary.extension || secondary.extension;
  const destination = primary.type === "inbound" && extension ? extension : (primary.destination || secondary.destination);

  return {
    ...primary,
    startedAt: started || primary.startedAt,
    endedAt: ended || primary.endedAt,
    destination,
    duration,
    durationLabel: secondsToHuman(duration),
    billsec,
    billsecLabel: secondsToHuman(billsec),
    waitsec,
    waitsecLabel: secondsToHuman(waitsec),
    answeredAt: primary.answeredAt || secondary.answeredAt,
    recordingFile: primary.recordingFile || secondary.recordingFile,
    hasRecording: Boolean(primary.recordingFile || secondary.recordingFile || primary.hasRecording || secondary.hasRecording),
    recordingPlayable: Boolean(primary.recordingPlayable || secondary.recordingPlayable),
    trunk: primary.trunk || secondary.trunk,
    did: primary.did || secondary.did,
    queue: primary.queue || secondary.queue,
    extension,
    extensionName: primary.extensionName || secondary.extensionName,
    department: primary.department || secondary.department,
    userField: preferredReportUserField(primary, secondary),
    protocol: primary.protocol || secondary.protocol,
    sequence: primary.sequence || secondary.sequence,
    technicalLogs: [...(primary.technicalLogs || []), ...(secondary.technicalLogs || [])]
  };
}

function collapseReportCallLegs(calls) {
  const groups = new Map();

  calls.filter((call) => !isSupervisionCall(call)).forEach((call) => {
    const key = reportCallGroupKey(call);
    if (!key) {
      groups.set(`single:${call.id}`, [call]);
      return;
    }
    const group = groups.get(key) || [];
    group.push(call);
    groups.set(key, group);
  });

  return [...groups.values()].map((group) => {
    if (group.length === 1) return group[0];

    const ranked = [...group].sort((left, right) => {
      const rankDiff = reportCallRank(right) - reportCallRank(left);
      if (rankDiff) return rankDiff;
      return reportCallTime(right) - reportCallTime(left);
    });

    return ranked.slice(1).reduce((primary, leg) => mergeReportCallLegs(primary, leg), ranked[0]);
  });
}

const mapReportCdrRows = require("./src/cdr-mapper").createCdrMapper(mapDbCdrRow);

const reportOrigin = require('./src/report-origin');
let archiveSnapshot;
async function reportAttemptIndex(legs, config) {
  const wanted=new Set(legs.map(reportOrigin.attempt).filter(Boolean));
  if (!wanted.size) return new Map();
  if (!archiveSnapshot) archiveSnapshot=require('./src/report-dialer-archive')
    .loadArchiveIndex(path.join(__dirname,'data','report-dialer-index.json')).catch(e=>{
      archiveSnapshot=null;console.warn('Índice histórico de campanhas indisponível.');return new Map();
    });
  const archive=await archiveSnapshot;
  const rows=[], need=[];
  const names = new Map();
  const db=require('./src/db');
  let campaigns;
  if(db.isEnabled()) {
    const list=await db.query("SELECT id,payload->>'name' AS name FROM pbx_dialer_campaigns");
    for(const c of list?.rows||[])names.set(c.id,c.name);
  } else {
    campaigns=await readDialerCampaigns();
    for(const c of campaigns) names.set(c.id,c.name);
  }
  for(const id of wanted) {
    const r=archive.get(id);
    if(r) rows.push({attempt:id,kind:r.kind,destination:r.destination,name:names.get(r.campaign)||"Campanha arquivada"});
    else need.push(id);
  }
  if(need.length && db.isEnabled()){
    const matches=await db.query(`SELECT l.payload->>'attemptId' AS attempt, l.payload->>'dispatchDestination' AS destination,
      l.payload->>'dispatchDestinationType' AS kind, l.campaign_id AS owner,l.payload->'previousDispatches' AS previous
      FROM pbx_dialer_leads l WHERE l.payload->>'attemptId' = ANY($1::text[]) OR l.payload ? 'previousDispatches'`,[need]);
    for(const r of matches?.rows||[]) {
      const name=names.get(r.owner);
      if(wanted.has(r.attempt))rows.push({...r,name});
      for(const old of r.previous||[])if(wanted.has(old.attempt))rows.push({...old,name});
    }
  } else if(need.length) {
    for(const c of campaigns) for(const l of c.numbers||[]) {
      if(wanted.has(l.attemptId))rows.push({attempt:l.attemptId,destination:l.dispatchDestination,kind:l.dispatchDestinationType,name:c.name});
      for(const old of l.previousDispatches||[])if(wanted.has(old.attempt))rows.push({...old,name:c.name});
    }
  }
  return reportOrigin.campaignIndex(rows,config);
}
async function reconcileReportCalls(legs, config) {
  const [events,attempts] = await Promise.all([callOutcomes.readQueueEvents(), reportAttemptIndex(legs,config)]);
  return callOutcomes.reconcile(collapseReportCallLegs(legs),legs,events,config,attempts);
}

async function readPbxReportCallsFresh(config, filters = {}) {
  const since = await historyStart();
  const databaseRows = await getReportCdrRows(historyFilters(filters, since));
  if (databaseRows.length) {
    const legs = await mapReportCdrRows(databaseRows, config, configRevision(config));
    const calls = await reconcileReportCalls(legs, config);
    calls.forEach(call => {call.billsecLabel=secondsToHuman(call.billsec);call.waitsecLabel=secondsToHuman(call.waitsec);});
    await attachCallProtocols(calls);
    return calls;
  }

  if (require("./src/db").isEnabled()) return [];
  const cdrPaths = await findCdrPaths();
  if (!cdrPaths.length) return [];

  const mappedCalls = [];
  for (const cdrPath of cdrPaths) {
    const raw = await fs.readFile(cdrPath, "utf8");
    const baseIndex = mappedCalls.length;
    raw
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .forEach((line, index) => {
        const columns = parseCsvLine(line);
        const call = mapCdrColumns(columns, baseIndex + index, config);
        if (keepHistoryTime(call.startedAt, since)) mappedCalls.push(call);
      });
  }
  const calls = await reconcileReportCalls(mappedCalls, config);
  await attachCallProtocols(calls);
  return calls;
}

const reportRecordingSnapshots = new WeakMap();
const filteredReportSnapshots = new Map();

async function readPbxReportCalls(config, options = {}) {
  const revision = configRevision(config);
  const now = Date.now();
  let baseCalls;
  if (options.query && Object.keys(options.query).length) {
    const key = JSON.stringify([revision, options.query]);
    let entry = filteredReportSnapshots.get(key);
    if (!entry || (!entry.pending && entry.expiresAt <= now)) {
      entry = { pending: readPbxReportCallsFresh(config, options.query), expiresAt: 0 };
      filteredReportSnapshots.set(key, entry);
      while (filteredReportSnapshots.size > 8) filteredReportSnapshots.delete(filteredReportSnapshots.keys().next().value);
      entry.pending.then(value => { entry.value = value; entry.expiresAt = Date.now() + 5000; entry.pending = null; }).catch(() => {
        if (filteredReportSnapshots.get(key) === entry) filteredReportSnapshots.delete(key);
      });
    }
    baseCalls = entry.pending ? await entry.pending : entry.value;
  } else {
  if (reportCallsCache.revision !== revision || reportCallsCache.expiresAt <= now) {
    if (!reportCallsCache.pending || reportCallsCache.revision !== revision) {
      const pending = readPbxReportCallsFresh(config);
      reportCallsCache = { revision, expiresAt: 0, value: null, pending };
      pending.then((value) => {
        if (reportCallsCache.pending === pending) reportCallsCache = { revision, expiresAt: Date.now() + 15000, value, pending: null };
      }).catch(() => {
        if (reportCallsCache.pending === pending) reportCallsCache = { revision: "", expiresAt: 0, value: null, pending: null };
      });
    }
  }
  baseCalls = reportCallsCache.pending ? await reportCallsCache.pending : reportCallsCache.value || [];
  }
  // Internal aggregation only: callers must not mutate this shared snapshot.
  if (options.readOnly && options.skipRecordingScan) return baseCalls;
  if (options.limit) {
    const calls = structuredClone(recentReportCalls(baseCalls, options.limit));
    if (!options.skipRecordingScan) {
      const index = await buildRecordingIndex(config);
      calls.forEach((call) => attachRecordingState(call, index));
    }
    return calls;
  }
  let snapshot = baseCalls;
  if (!options.skipRecordingScan) {
    const recordingIndex = await buildRecordingIndex(config);
    let enriched = reportRecordingSnapshots.get(baseCalls);
    if (!enriched || enriched.index !== recordingIndex) {
      const calls = baseCalls.map((call) => attachRecordingState({ ...call }, recordingIndex));
      enriched = { index: recordingIndex, calls };
      reportRecordingSnapshots.set(baseCalls, enriched);
    }
    snapshot = enriched.calls;
  }
  return options.readOnly ? snapshot : structuredClone(snapshot);
}

async function buildRecordingIndexFresh(config) {
  const roots = [
    process.env.ASTERISK_RECORDING_PATH,
    config.recording?.path,
    "/var/spool/asterisk/monitor"
  ].filter(Boolean);
  const files = [];

  async function walk(directory, depth = 0) {
    if (depth > 4 || !(await fs.pathExists(directory))) return;
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    await Promise.all(entries.map(async (entry) => {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return entry.name === ".supervision" ? undefined : walk(fullPath, depth + 1);
      const extension = path.extname(entry.name).toLowerCase();
      if (browserRecordingExtensions.has(extension)) files.push({ name: entry.name, path: fullPath, extension });
    }));
  }

  for (const root of [...new Set(roots)]) await walk(root);
  return files;
}

async function buildRecordingIndex(config) {
  const key = JSON.stringify([process.env.ASTERISK_RECORDING_PATH || "", config.recording?.path || ""]);
  const now = Date.now();
  if (recordingIndexCache.key === key) {
    if (recordingIndexCache.pending) return recordingIndexCache.pending;
    if (recordingIndexCache.value && recordingIndexCache.expiresAt > now) return recordingIndexCache.value;
  }
  const pending = buildRecordingIndexFresh(config);
  recordingIndexCache = { key, expiresAt: 0, value: null, pending };
  try {
    const value = await pending;
    if (recordingIndexCache.pending === pending) recordingIndexCache = { key, expiresAt: Date.now() + 5000, value, pending: null };
    return value;
  } catch (error) {
    if (recordingIndexCache.pending === pending) recordingIndexCache = { key: "", expiresAt: 0, value: null, pending: null };
    throw error;
  }
}

// Reuse the index only for the lifetime of this filesystem snapshot.
const recordingLookups = new WeakMap();
function recordingCandidates(files, basename, stamp, uniqueId) {
  const epoch = String(uniqueId || "").match(/\d{10}/)?.[0];
  if (uniqueId && !epoch) return files; // Legacy identifiers can be arbitrary substrings.
  let lookup = recordingLookups.get(files);
  if (!lookup) {
    lookup = new Map();
    files.forEach(({name}, index) => {
      const keys = new Set([name]);
      for (const match of name.matchAll(/(?=(\d{10}|\d{8}-\d{4}))/g)) keys.add(match[1]);
      for (const key of keys) {
        if (!lookup.has(key)) lookup.set(key, []);
        lookup.get(key).push(index);
      }
    });
    recordingLookups.set(files, lookup);
  }
  // Keep the same first match as the original directory scan.
  return [basename, stamp, epoch].flatMap(key => lookup.get(key) || [])
    .sort((a,b) => a-b).map(index => files[index]);
}

function attachRecordingState(call, recordingIndex) {
  const recordingFile = call.recordingFile ? path.basename(call.recordingFile) : "";
  const started = parseFlexibleDate(call.startedAt);
  const stamp = started
    ? `${started.getFullYear()}${String(started.getMonth() + 1).padStart(2, "0")}${String(started.getDate()).padStart(2, "0")}-${String(started.getHours()).padStart(2, "0")}${String(started.getMinutes()).padStart(2, "0")}`
    : "";
  const found = recordingCandidates(recordingIndex, recordingFile, stamp, call.uniqueId).find((file) => {
    const name = file.name;
    if (recordingFile && name === recordingFile) return true;
    if (call.uniqueId && name.includes(call.uniqueId)) return true;
    if (stamp && name.includes(stamp) && call.source && name.includes(String(call.source)) && call.destination && name.includes(String(call.destination))) return true;
    if (stamp && name.includes(stamp) && call.extension && name.includes(String(call.extension))) return true;
    return false;
  });
  call.recordingExists = Boolean(found);
  call.hasRecording = Boolean(found || recordingFile);
  call.recordingPlayable = Boolean(found && browserRecordingExtensions.has(found.extension));
  call.recordingFile = recordingFile || found?.name || "";
  call.recordingPath = found?.path || "";
  return call;
}

function userReportScope(req, config) {
  const user = req.session?.user || {};
  const role = user.role || (user.username === "admin" ? "admin" : "user");
  return {
    role, all: true,
    canListen: hasMenuAccess(req, "audios"),
    canDownload: hasMenuAccess(req, "audios")
  };
}

function userCanManagePauses(req) {
  const permissions = req.session?.user?.permissions || {};
  return userRole(req) === "admin" || (hasMenuAccess(req, "status")
    && (permissions.managePauses ?? permissions.interveneCalls) === true);
}

function userCanInterveneLiveCalls(req) {
  if (userRole(req) === "admin") return true;
  return hasMenuAccess(req, "status")
    && req.session?.user?.permissions?.interveneCalls === true;
}

function userCanListenLiveCalls(req) {
  return userCanInterveneLiveCalls(req)
    || (hasMenuAccess(req, "status") && hasMenuAccess(req, "audios"));
}

function userCanReleaseExpiredPauses(req) {
  return userRole(req) === "admin" || (hasMenuAccess(req, "status")
    && req.session?.user?.permissions?.releaseExpiredPauses === true);
}

function userCanResumePause(req, expired) {
  return expired ? userCanReleaseExpiredPauses(req) : userCanManagePauses(req);
}

function userCanMonitorExtension(req, config, extensionNumber) {
  if (userRole(req) === "admin") return true;
  if (!hasMenuAccess(req, "status")) return false;
  const user = req.session?.user || {};
  const target = String(extensionNumber || "");
  const extension = (config.extensions || []).find((item) => String(item.number) === target);
  if (!extension) return false;
  if (userCanInterveneLiveCalls(req)) return true;
  if (!user.allowedExtensions?.length && !user.departments?.length) return true;
  if ((user.allowedExtensions || []).map(String).includes(target)) return true;
  const department = String(extension.department || "");
  return Boolean(department) && (user.departments || []).map(String).includes(department);
}

function allowedExtensionNumbers(config, scope) {
  if (scope.all) return new Set((config.extensions || []).map((extension) => String(extension.number)));
  const explicit = new Set((scope.extensions || []).map(String));
  const departments = new Set((scope.departments || []).map(String));
  return new Set((config.extensions || [])
    .filter((extension) => explicit.has(String(extension.number)) || departments.has(String(extension.department || "")))
    .map((extension) => String(extension.number)));
}

function configForStaffReport(config, scope, filters) {
  const scoped = configForReportScope(config, scope);
  const extensions = filters.extensionState === "active" ? scoped.extensions.filter(e => e.active !== false) : scoped.extensions;
  const selected = reportQueueSelection(filters.queue);
  for (const key of selected) if (reportOrigin.labels[key]) selected.delete(key);
  if (!selected.size) return {...scoped, extensions};
  const allMembers = new Set();
  const members = new Set();
  for (const q of config.queues || []) {
    const include = selected.has("__any__") || selected.has(String(q.id || q.number));
    for (const member of q.members || []) {
      allMembers.add(String(member));
      if (include) members.add(String(member));
    }
  }
  return {...scoped, extensions: extensions.filter(e => members.has(String(e.number)) ||
    (selected.has("__none__") && !allMembers.has(String(e.number))))};
}

function configForReportScope(config, scope) {
  const allowed = allowedExtensionNumbers(config, scope);
  if (scope.all) return config;
  return { ...config, extensions: (config.extensions || []).filter((extension) => allowed.has(String(extension.number))) };
}

function pbxStatusForScope(status, config, scope) {
  if (scope.all) return status;
  const allowed = allowedExtensionNumbers(config, scope);
  const matchesAllowedExtension = (channel) => {
    const joined = [channel.channel, channel.extension, channel.callerId, channel.data].join(" ");
    return [...allowed].some((number) => new RegExp(`(?:PJSIP|SIP|Local)/(?:web-)?${number}(?:[-/@]|\\b)|\\b${number}\\b`, "i").test(joined));
  };
  const queues = (status.queues || [])
    .map((queue) => ({ ...queue, agents: (queue.agents || []).filter((agent) => allowed.has(String(agent.number))) }))
    .filter((queue) => queue.agents.length);
  return {
    ...status,
    extensions: (status.extensions || []).filter((extension) => allowed.has(String(extension.number))),
    queues,
    waitingCalls: queues.flatMap((queue) => (queue.waiting || []).map((call) => ({ ...call, queueName: queue.name }))),
    activeChannels: (status.activeChannels || []).filter(matchesAllowedExtension),
    trunk: null,
    logs: []
  };
}

function applyReportScope(calls, scope) {
  if (scope.all) return calls;
  const extensions = new Set((scope.extensions || []).map(String));
  const departments = new Set((scope.departments || []).map(String));
  return calls.filter((call) => {
    if (extensions.has(String(call.extension)) || extensions.has(String(call.source)) || extensions.has(String(call.destination))) return true;
    if (call.department && departments.has(String(call.department))) return true;
    return false;
  });
}

function recordingNamePart(value = "") {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

function recordingDownloadName(call = {}) {
  const started = parseFlexibleDate(call.startedAt);
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = started
    ? `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}_${pad(started.getHours())}-${pad(started.getMinutes())}-${pad(started.getSeconds())}`
    : "sem-data";
  const type = { inbound: "entrada", outbound: "saida", internal: "interna" }[call.type] || "chamada";
  const party = call.type === "inbound"
    ? call.source || call.callerId || call.destination
    : call.type === "outbound"
      ? call.destination || call.callerId || call.source
      : call.destination || call.source || call.callerId;
  const extension = recordingNamePart(call.extension);
  const number = recordingNamePart(party);
  const uniqueId = recordingNamePart(call.uniqueId || call.id);
  const fileExtension = path.extname(call.recordingPath || call.recordingFile || "").toLowerCase() || ".wav";
  return [stamp, type, extension ? `ramal-${extension}` : "", number ? `numero-${number}` : "", uniqueId ? `id-${uniqueId}` : ""]
    .filter(Boolean)
    .join("_")
    .slice(0, 180) + fileExtension;
}

function parseReportFilters(query) {
  return {
    dateStart: String(query.dateStart || query.startDate || ""),
    dateEnd: String(query.dateEnd || query.endDate || ""),
    timeStart: String(query.timeStart || ""),
    timeEnd: String(query.timeEnd || ""),
    source: String(query.source || query.src || ""),
    destination: String(query.destination || query.dst || ""),
    number: String(query.number || ""),
    extension: String(query.extension || ""),
    extensionName: String(query.extensionName || ""),
    type: String(query.type || ""),
    status: String(query.status || ""),
    trunk: String(query.trunk || ""),
    queue: String(query.queue || ""),
    did: String(query.did || ""),
    minDuration: query.minDuration === undefined ? "" : String(query.minDuration),
    maxDuration: query.maxDuration === undefined ? "" : String(query.maxDuration),
    recording: String(query.recording || ""),
    protocol: String(query.protocol || ""),
    uniqueId: String(query.uniqueId || ""),
    callerId: String(query.callerId || ""),
    department: String(query.department || ""),
    ivrMenu: String(query.ivrMenu || ""),
    ivrOption: String(query.ivrOption || ""),
    extensionState: String(query.extensionState || ""),
    q: String(query.q || query.search || "")
  };
}

function includesText(value, needle) {
  if (!needle) return true;
  return String(value || "").toLowerCase().includes(String(needle).toLowerCase());
}

function reportQueueKeys(call) {
  const keys = [...new Set([...(call.queueHistory || []), call.queue].filter(Boolean).map(String)
    .map(key => key === call.overflowQueue ? String(call.queue) : key))];
  return keys.length ? keys : [call.noQueueKey || "__unknown__"];
}

function reportQueueSummary(calls) {
  const queues = new Map();
  for (const call of calls) {
    for (const key of reportQueueKeys(call)) {
      const entry = queues.get(key) || {key, total:0, answered:0, missed:0};
      entry.total++;
      if (call.status === "answered") entry.answered++;
      if (callOutcomes.isMissed(call)) entry.missed++;
      queues.set(key, entry);
    }
  }
  return [...queues.values()].sort((a,b) => b.total - a.total || a.key.localeCompare(b.key));
}

function reportQueueSelection(value) {
  return new Set(String(value || "").split(",").map(key => key.trim()).filter(Boolean));
}

function applyReportFilters(calls, filters) {
  const selected = reportQueueSelection(filters.queue);
  const dateStart = filters.dateStart ? new Date(`${filters.dateStart}T00:00:00`) : null;
  const dateEnd = filters.dateEnd ? new Date(`${filters.dateEnd}T23:59:59.999`) : null;
  const minDuration = filters.minDuration !== "" ? Number(filters.minDuration) : null;
  const maxDuration = filters.maxDuration !== "" ? Number(filters.maxDuration) : null;
  const general = filters.q.trim().toLowerCase();

  return calls.filter((call) => {
    const started = dateStart || dateEnd || filters.timeStart || filters.timeEnd ? parseFlexibleDate(call.startedAt) : null;
    if (dateStart && (!started || started < dateStart)) return false;
    if (dateEnd && (!started || started > dateEnd)) return false;
    if (filters.timeStart || filters.timeEnd) {
      const time = started ? `${String(started.getHours()).padStart(2, "0")}:${String(started.getMinutes()).padStart(2, "0")}` : "";
      if (filters.timeStart && time < filters.timeStart) return false;
      if (filters.timeEnd && time > filters.timeEnd) return false;
    }
    if (!includesText(call.source, filters.source)) return false;
    if (!includesText(call.destination, filters.destination)) return false;
    if (filters.number && ![call.source, call.destination, call.callerId, call.did].some((value) => includesText(value, filters.number))) return false;
    if (!includesText(call.extension, filters.extension)) return false;
    if (!includesText(call.extensionName, filters.extensionName)) return false;
    if (filters.type && call.type !== filters.type) return false;
    if (filters.status === "missed" ? !callOutcomes.isMissed(call) : filters.status && call.status !== filters.status) return false;
    if (!includesText(call.trunk, filters.trunk)) return false;
    if (selected.size) {
      const group = call.queue || call.queueHistory?.length ? "__any__" : "__none__";
      if (!selected.has(group) && !reportQueueKeys(call).some(key => selected.has(key))) return false;
    }
    if (!includesText(call.did, filters.did)) return false;
    if (minDuration !== null && call.duration < minDuration) return false;
    if (maxDuration !== null && call.duration > maxDuration) return false;
    if (filters.recording === "with" && !call.recordingExists) return false;
    if (filters.recording === "without" && call.recordingExists) return false;
    if (!includesText(call.protocol, filters.protocol)) return false;
    if (!includesText(call.uniqueId, filters.uniqueId)) return false;
    if (!includesText(call.callerId, filters.callerId)) return false;
    if (!includesText(call.department, filters.department)) return false;
    if (!includesText(call.ivrMenu, filters.ivrMenu)) return false;
    if (!includesText(call.ivrOption, filters.ivrOption)) return false;
    if (general) {
      const haystack = [
        call.startedAt,
        call.source,
        call.destination,
        call.extension,
        call.extensionName,
        call.typeLabel,
        call.statusLabel,
        call.trunk,
        call.queue,
        call.did,
        call.callerId,
        call.protocol,
        call.uniqueId,
        call.linkedId,
        call.userField,
        call.ivrMenu,
        call.ivrOption
      ].join(" ").toLowerCase();
      if (!haystack.includes(general)) return false;
    }
    return true;
  });
}

function reportPeriodBounds(filters = {}) {
  const start = new Date(`${filters.dateStart || filters.dateEnd || localDateKey()}T${filters.timeStart || "00:00"}:00`);
  const end = filters.dateEnd ? new Date(`${filters.dateEnd}T${filters.timeEnd || "23:59"}:59`) : new Date(new Date().toLocaleDateString("en-CA") + "T23:59:59");
  return {
    start: Number.isNaN(start.getTime()) ? new Date(new Date().toLocaleDateString("en-CA") + "T00:00:00") : start,
    end: Number.isNaN(end.getTime()) ? new Date() : end
  };
}

function overlapSeconds(startMs, endMs, periodStartMs, periodEndMs) {
  const from = Math.max(startMs, periodStartMs);
  const to = Math.min(endMs, periodEndMs);
  return Math.max(0, Math.round((to - from) / 1000));
}

async function presenceSummaryForFilters(config, filters = {}) {
  const history = await readPresenceHistory();
  const { start, end } = reportPeriodBounds(filters);
  const now = Date.now();
  const periodStartMs = start.getTime();
  const periodEndMs = Math.min(end.getTime(), now);
  const events = (history.events || [])
    .map((event) => ({ ...event, atMs: parseFlexibleDate(event.at)?.getTime() || 0 }))
    .filter((event) => event.extension && event.atMs && event.atMs <= periodEndMs)
    .sort((left, right) => left.atMs - right.atMs);

  return (config.extensions || []).filter(extension => includesText(extension.number, filters.extension) && includesText(extension.department, filters.department)).map((extension) => {
    const number = String(extension.number || "");
    const extensionEvents = events.filter((event) => String(event.extension) === number);
    let online = false;
    let startedAt = null;
    let totalSeconds = 0;

    extensionEvents.forEach((event) => {
      if (event.atMs < periodStartMs) {
        online = Boolean(event.registered);
        startedAt = online ? periodStartMs : null;
        return;
      }

      if (event.registered) {
        if (!online) startedAt = event.atMs;
        online = true;
        return;
      }

      if (online && startedAt !== null) totalSeconds += overlapSeconds(startedAt, event.atMs, periodStartMs, periodEndMs);
      online = false;
      startedAt = null;
    });

    const currentOnlineSince = extensionPresence.get(number);
    if (currentOnlineSince && currentOnlineSince <= periodEndMs) {
      online = true;
      startedAt = startedAt ?? Math.max(currentOnlineSince, periodStartMs);
    }
    if (online && startedAt !== null) totalSeconds += overlapSeconds(startedAt, periodEndMs, periodStartMs, periodEndMs);

    return {
      number,
      name: extension.name || "",
      department: extension.department || "",
      onlineSeconds: totalSeconds,
      onlineDurationLabel: secondsToHuman(totalSeconds),
      currentOnline: extensionPresence.has(number),
      periodStart: start.toISOString(),
      periodEnd: end.toISOString()
    };
  });
}

async function pauseSummaryForFilters(config, filters = {}, includeFormerExtensions = false) {
  const history = await readExtensionPauseHistory();
  const active = await readExtensionPauses();
  const { start, end } = reportPeriodBounds(filters);
  const periodStartMs = start.getTime();
  const periodEndMs = Math.min(end.getTime(), Date.now());
  const extensionByNumber = new Map((config.extensions || []).map((extension) => [String(extension.number), extension]));
  const closedEvents = (history.events || []).map((event) => ({ ...event, active: false }));
  const activeEvents = Object.entries(active || {})
    .filter(([, event]) => event?.paused)
    .map(([extension, event]) => ({
      id: event.pauseId || `active-${extension}`,
      extension,
      reason: event.reason || "Pausa",
      startedAt: event.startedAt || new Date().toISOString(),
      endedAt: "",
      durationSeconds: Math.max(0, Math.round((Date.now() - (parseFlexibleDate(event.startedAt)?.getTime() || Date.now())) / 1000)),
      active: true
    }));

  const events = [...closedEvents, ...activeEvents]
    .filter(event => includeFormerExtensions || extensionByNumber.has(String(event.extension)))
    .map((event) => {
      const started = parseFlexibleDate(event.startedAt);
      const ended = event.endedAt ? parseFlexibleDate(event.endedAt) : event.active ? new Date() : started && new Date(started.getTime() + 1000 * (Number(event.durationSeconds) || 0));
      const durationSeconds = started && ended ? overlapSeconds(started.getTime(), ended.getTime(), periodStartMs, periodEndMs) : 0;
      const extension = extensionByNumber.get(String(event.extension)) || {};
      return {
        ...event,
        startedAt: started ? started.toISOString() : event.startedAt,
        endedAt: event.active ? "" : ended?.toISOString() || event.endedAt,
        durationSeconds,
        durationLabel: secondsToHuman(durationSeconds),
        extensionName: extension.name || "",
        department: extension.department || ""
      };
    })
    .filter((event) => {
      const startedMs = parseFlexibleDate(event.startedAt)?.getTime() || 0;
      const endedMs = event.endedAt ? parseFlexibleDate(event.endedAt)?.getTime() || startedMs : Date.now();
      if (!startedMs) return false;
      if (endedMs < periodStartMs || startedMs > periodEndMs) return false;
      if (filters.extension && !includesText(event.extension, filters.extension)) return false;
      if (filters.department && !includesText(event.department, filters.department)) return false;
      return true;
    })
    .sort((left, right) => (parseFlexibleDate(right.startedAt)?.getTime() || 0) - (parseFlexibleDate(left.startedAt)?.getTime() || 0));

  const summaryMap = events.reduce((acc, event) => {
    const key = String(event.extension || "");
    const current = acc.get(key) || {
      extension: key,
      extensionName: event.extensionName || "",
      department: event.department || "",
      count: 0,
      totalSeconds: 0,
      reasons: {}
    };
    current.count += 1;
    current.totalSeconds += Number(event.durationSeconds) || 0;
    current.reasons[event.reason || "Pausa"] = (current.reasons[event.reason || "Pausa"] || 0) + 1;
    acc.set(key, current);
    return acc;
  }, new Map());

  const summary = [...summaryMap.values()].map((item) => ({
    ...item,
    totalLabel: secondsToHuman(item.totalSeconds),
    reasonList: Object.entries(item.reasons).map(([reason, count]) => `${reason}: ${count}`).join(", ")
  }));

  return { summary, events };
}

function sortReportCalls(calls, sortBy = "startedAt", sortDir = "desc") {
  const direction = sortDir === "asc" ? 1 : -1;
  if (sortBy === "startedAt") {
    return calls.map(call => ({call, time: parseFlexibleDate(call.startedAt)?.getTime() || 0}))
      .sort((a,b) => (a.time - b.time) * direction).map(item => item.call);
  }
  return [...calls].sort((left, right) => {
    const a = left[sortBy] ?? "";
    const b = right[sortBy] ?? "";
    if (["duration", "billsec", "waitsec"].includes(sortBy)) return (Number(a) - Number(b)) * direction;
    return String(a).localeCompare(String(b), "pt-BR") * direction;
  });
}

function groupCount(calls, keyGetter, limit = 10) {
  const groups = new Map();
  calls.forEach((call) => {
    const key = keyGetter(call) || "Nao informado";
    const current = groups.get(key) || { label: key, value: 0, duration: 0, billsec: 0 };
    current.value += 1;
    current.duration += Number(call.duration) || 0;
    current.billsec += Number(call.billsec) || 0;
    groups.set(key, current);
  });
  return [...groups.values()].sort((left, right) => right.value - left.value).slice(0, limit);
}

function buildDashboard(calls) {
  const answered = calls.filter((call) => call.status === "answered");
  const totalDuration = calls.reduce((sum, call) => sum + call.duration, 0);
  const totalBillsec = calls.reduce((sum, call) => sum + call.billsec, 0);
  return {
    total: calls.length,
    answered: answered.length,
    noAnswer: calls.filter((call) => call.status === "no_answer").length,
    missed: calls.filter(callOutcomes.isMissed).length,
    busy: calls.filter((call) => call.status === "busy").length,
    rejected: calls.filter((call) => call.status === "rejected").length,
    inbound: calls.filter((call) => call.type === "inbound").length,
    outbound: calls.filter((call) => call.type === "outbound").length,
    internal: calls.filter((call) => call.type === "internal").length,
    averageAnswerTime: answered.length ? Math.round(answered.reduce((sum, call) => sum + call.waitsec, 0) / answered.length) : 0,
    averageTalkTime: answered.length ? Math.round(answered.reduce((sum, call) => sum + call.billsec, 0) / answered.length) : null,
    averageCallTime: calls.length ? Math.round(totalDuration / calls.length) : 0,
    totalDuration,
    totalBillsec,
    recordings: calls.filter((call) => call.recordingExists).length,
    topExtensions: groupCount(calls, (call) => call.extension ? `${call.extension} ${call.extensionName || ""}`.trim() : ""),
    topTrunks: groupCount(calls.filter((call) => call.trunk), (call) => call.trunk),
    peakHours: groupCount(calls, (call) => {
      const started = parseFlexibleDate(call.startedAt);
      return started ? `${String(started.getHours()).padStart(2, "0")}:00` : "";
    }, 6),
    generatedAt: new Date().toISOString()
  };
}

function reportDay(call) {
  const started = parseFlexibleDate(call.startedAt);
  return started ? localDateKey(started) : "";
}

function buildChartData(calls) {
  return {
    byDay: groupCount(calls, (call) => reportDay(call), Infinity).sort((a, b) => a.label.localeCompare(b.label)),
    byHour: groupCount(calls, (call) => {
      const started = parseFlexibleDate(call.startedAt);
      return started ? `${String(started.getHours()).padStart(2, "0")}:00` : "";
    }, 24).sort((a, b) => a.label.localeCompare(b.label)),
    byExtension: groupCount(calls, (call) => call.extension ? `${call.extension} ${call.extensionName || ""}`.trim() : ""),
    byStatus: groupCount(calls, (call) => call.statusLabel),
    byTrunk: groupCount(calls.filter((call) => call.trunk), (call) => call.trunk),
    byType: groupCount(calls, (call) => call.typeLabel),
    averageDurationByDay: groupCount(calls, (call) => reportDay(call), Infinity)
      .map((item) => ({ label: item.label, value: item.value ? Math.round(item.duration / item.value) : 0 }))
      .sort((a, b) => a.label.localeCompare(b.label))
  };
}

function callExportRows(calls) {
  return calls.map((call) => ({
    Protocolo: call.protocol || "",
    "Data e hora": parseFlexibleDate(call.startedAt)?.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }) || call.startedAt,
    Origem: call.source,
    Destino: call.destination,
    Ramal: call.extension,
    "Nome do ramal": call.extensionName,
    Tipo: call.typeLabel,
    Status: call.statusLabel,
    "Duracao total": call.durationLabel,
    "Tempo conversa": call.billsecLabel,
    "Tempo espera": call.waitsecLabel,
    "Tronco SIP": call.trunk,
    Fila: call.queue || (call.queueHistory || []).join(" → ") || "Sem fila registrada",
    "Origem sem fila": call.noQueueLabel || "",
    Campanha: call.campaignName || "",
    "Menu URA": call.ivrMenu,
    "Opcao URA": call.ivrOption,
    DID: call.did,
    "Caller ID": call.callerId,
    "Unique ID": call.uniqueId,
    Gravacao: call.recordingExists ? "Disponivel" : "Sem gravacao"
  }));
}

function csvEscape(value) {
  let text = String(value ?? "");
  if (/^[\t\r]/.test(text) || /^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\n;]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function rowsToCsv(rows) {
  const headers = Object.keys(rows[0] || {});
  return [
    headers.map(csvEscape).join(";"),
    ...rows.map((row) => headers.map((header) => csvEscape(row[header])).join(";"))
  ].join("\n");
}

function rowsToExcelXml(rows) {
  const headers = Object.keys(rows[0] || {});
  const xmlEscape = (value) => String(value ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const columns = headers.map((header) => {
    const longest = Math.max(header.length, ...rows.slice(0, 500).map((row) => String(row[header] ?? "").length));
    return `<Column ss:AutoFitWidth="0" ss:Width="${Math.min(190, Math.max(60, longest * 6.2))}"/>`;
  }).join("");
  const body = [
    `<Row ss:Height="24">${headers.map((header) => `<Cell ss:StyleID="Header"><Data ss:Type="String">${xmlEscape(header)}</Data></Cell>`).join("")}</Row>`,
    ...rows.map((row, index) => `<Row>${headers.map((header) => `<Cell ss:StyleID="${index % 2 ? "Alternate" : "Data"}"><Data ss:Type="String">${xmlEscape(row[header])}</Data></Cell>`).join("")}</Row>`)
  ].join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet" xmlns:x="urn:schemas-microsoft-com:office:excel">
  <Styles>
    <Style ss:ID="Default" ss:Name="Normal"><Font ss:FontName="Calibri" ss:Size="10"/><Alignment ss:Vertical="Center"/></Style>
    <Style ss:ID="Header"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#7F1D1D" ss:Pattern="Solid"/><Alignment ss:Vertical="Center"/></Style>
    <Style ss:ID="Data"><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E4E4E7"/></Borders></Style>
    <Style ss:ID="Alternate"><Interior ss:Color="#F4F4F5" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1" ss:Color="#E4E4E7"/></Borders></Style>
  </Styles>
  <Worksheet ss:Name="Chamadas"><Table>${columns}${body}</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><FreezePanes/><FrozenNoSplit/><SplitHorizontal>1</SplitHorizontal><TopRowBottomPane>1</TopRowBottomPane><ActivePane>2</ActivePane><ProtectObjects>False</ProtectObjects><ProtectScenarios>False</ProtectScenarios></WorksheetOptions></Worksheet>
</Workbook>`;
}

async function writeAuditEvent(req, call, action) {
  await writeRecordingAuditEvent({
    ...auditUser(req), action, requestId:req.auditRequestId,
    callId:call.id, uniqueId:call.uniqueId, source:call.source, destination:call.destination,
    protocol:call.protocol || '', extension:call.extension || '', extensionName:call.extensionName || '',
    recordingFile:path.basename(call.recordingPath || call.recordingFile || ''),
    callStartedAt:call.startedAt, outcome:'requested', entryPoint:req.query.origin==='audit'?'Auditoria':'Gravações ou relatórios',
    at:new Date().toISOString()
  });
  req.auditWritten = true;
}

function auditUser(req) {
  return {
    user: req.session?.user?.username || req.session?.extension?.number || "",
    role: req.session?.user?.role || (req.session?.extension ? "extension" : ""),
    ip: req.ip
  };
}

function auditDiff(before, after, keys = []) {
  const allKeys = keys.length ? keys : [...new Set([...Object.keys(before || {}), ...Object.keys(after || {})])];
  return allKeys
    .filter((key) => JSON.stringify(before?.[key] ?? null) !== JSON.stringify(after?.[key] ?? null))
    .map((key) => ({
      field: key,
      before: sanitizeAuditValue(before?.[key] ?? null),
      after: sanitizeAuditValue(after?.[key] ?? null)
    })).concat(auditTrail.protectedChanges(before, after));
}

function sanitizeAuditValue(value, key = "") { return auditTrail.sanitize(value, key); }

async function writeSystemAuditEvent(req, action, payload = {}) {
  await writeRecordingAuditEvent({
    ...auditUser(req), requestId:req.auditRequestId, outcome:payload.outcome || "success",
    action,
    label: payload.label || action,
    summary: payload.summary || "",
    details: payload.details || "",
    sections: payload.sections || [],
    before: sanitizeAuditValue(payload.before ?? null),
    after: sanitizeAuditValue(payload.after ?? null),
    changes: sanitizeAuditValue(payload.changes || []),
    target: payload.target || "",
    channel: payload.channel || "",
    file: payload.file || "",
    playback: payload.playback || "",
    clearedReferences: payload.clearedReferences || [],
    output: payload.output || "",
    at: new Date().toISOString()
  });
  req.auditWritten = true;
}

function activeChannelForMonitor(status, extensionNumber, channelName = "") {
  const cleanChannel = String(channelName || "").trim();
  const owned = require('./src/live-call-ownership').connectedChannels(status.activeChannels, extensionNumber);
  return (cleanChannel ? owned.find(c => c.channel === cleanChannel) : owned[0]) || null;
}

function spyEndpointForMonitor(status, extensionNumber) {
  const number = String(extensionNumber || "").replace(/[^\d]/g, "");
  const channel = (status.activeChannels || []).find(item => new RegExp(`^PJSIP/(?:web-)?${number}-[a-f0-9]+$`, "i").test(item.channel || ""));
  const endpoint = String(channel?.channel || "").match(/(?:PJSIP|SIP)\/((?:web-)?\d+)(?:[-/@]|\b)/i);
  return endpoint?.[1] || String(extensionNumber || "").replace(/[^\d]/g, "");
}

function asteriskCommandFailed(output = "") {
  return /not a known channel|unable to create channel|no such channel|no such application|not registered|invalid|failed|falha|erro|indisponivel/i.test(String(output || ""));
}

function activeChannelsForMonitor(status, extensionNumber, channelName = "") {
  const owned = require('./src/live-call-ownership').connectedChannels(status.activeChannels, extensionNumber);
  return channelName && !owned.some(c => c.channel === channelName) ? [] : owned;
}

function channelsOwnedByExtension(status, config, extensionNumber) {
  const target = String(extensionNumber || "");
  const configured = extensionNumbers(config);
  if (!configured.has(target)) return [];
  return require('./src/live-call-ownership').connectedChannels(status.activeChannels, target);
}

function ownedChannelForRequest(status, config, extensionNumber, requestedChannel = "") {
  const owned = channelsOwnedByExtension(status, config, extensionNumber);
  const requested = String(requestedChannel || "").trim();
  if (!requested) return owned[0] || null;
  return owned.find((channel) => channel.channel === requested) || null;
}

async function reportDataForRequest(req, { includeRecordings = true, readOnly = false } = {}) {
  const config = await getConfig();
  const scope = userReportScope(req, config);
  const filters = parseReportFilters(req.query || {});
  const query = {};
  const uniqueId = req.params?.uniqueid || req.params?.id;
  if (uniqueId) query.uniqueId = uniqueId;
  if (filters.dateStart && /^\d{4}-\d{2}-\d{2}$/.test(filters.dateStart)) query.dateStart = new Date(`${filters.dateStart}T00:00:00`).toISOString();
  if (filters.dateEnd && /^\d{4}-\d{2}-\d{2}$/.test(filters.dateEnd)) query.dateEnd = new Date(`${filters.dateEnd}T23:59:59.999`).toISOString();
  const calls = await readPbxReportCalls(config, { query, skipRecordingScan: !includeRecordings, readOnly: true });
  const scoped = applyReportScope(calls, scope);
  const inactive = filters.extensionState === "active" ? inactiveNumbers(config) : new Set();
  const filtered = applyReportFilters(scoped.filter(call => !inactive.has(String(call.extension))), filters);
  return { config, scope, filters, calls: readOnly ? filtered : structuredClone(filtered) };
}

async function readInboundCallLogs(config, scope) {
  const [calls, rawMessages] = await Promise.all([
    readReports(config),
    readLogTail(process.env.ASTERISK_MESSAGES_LOG || "/var/log/asterisk/messages.log", 500)
  ]);

  const inboundCdr = applyReportScope(calls, scope).filter((call) => call.type === "inbound" || /inbound|ivr-main|ringgroup|support/.test(call.context || ""));
  const rejected = rawMessages
    .split("\n")
    .filter((line) => /trunk-operadora: Call|inbound-trunk|extension 's' rejected|rejected because extension not found/i.test(line))
    .slice(-120)
    .reverse()
    .map((line) => {
      const match = line.match(/^\[([^\]]+)\]\s+\S+\[\d+\]\s+([^:]+):\s+(.*)$/);
      const message = match ? match[3] : line;
      const source = (message.match(/UDP:([^:)]+)/) || [])[1] || "";
      const destination = (message.match(/extension '([^']+)'/) || [])[1] || "";
      return {
        time: match ? match[1] : "",
        source,
        destination,
        status: /rejected/i.test(message) ? "REJEITADA" : "INFO",
        message
      };
    });

  return { cdr: inboundCdr, rejected: scope.all ? rejected : [] };
}

function normalizeDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function localAreaCode(config) {
  const configured = normalizeDigits(config.outbound?.areaCode || "");
  if (configured) return configured;
  return normalizeDigits(config.trunk?.mainNumber || "").slice(0, 2);
}

function localOutboundPrefix(config) {
  const nationalPrefix = normalizeDigits(config.outbound?.nationalPrefix || "");
  const areaCode = localAreaCode(config);
  return `${nationalPrefix}${areaCode}`;
}

function nationalPrefix(config) {
  return normalizeDigits(config.outbound?.nationalPrefix || "");
}

function previewOutboundDial(config, extensionNumber, rawNumber) {
  const dialed = normalizeDigits(rawNumber);
  const extension = (config.extensions || []).find((ext) => ext.number === extensionNumber) || config.extensions[0];
  const internal = (config.extensions || []).find((ext) => String(ext.number) === dialed);
  const queue = (config.queues || []).find((item, index) => String(item.number || item.extension || 600 + index) === dialed);
  const permissions = extension?.permissions || [];
  const areaCode = localAreaCode(config);
  let matchedRule = "";
  let matchedPattern = "";
  let normalized = dialed;

  if (internal) {
    return {
      extension: extension?.number || extensionNumber || "",
      dialed,
      matchedRule: "internal",
      matchedPattern: internal.number,
      normalized: dialed,
      permitted: true,
      targetType: "internal",
      targetLabel: internal.name || internal.number,
      dialString: `Ramal ${internal.number}`
    };
  }

  if (queue) {
    const queueIndex = (config.queues || []).indexOf(queue);
    const queueNumber = String(queue.number || queue.extension || 600 + Math.max(queueIndex, 0));
    return {
      extension: extension?.number || extensionNumber || "",
      dialed,
      matchedRule: "queue",
      matchedPattern: queueNumber || dialed,
      normalized: dialed,
      permitted: true,
      targetType: "queue",
      targetLabel: queue.name || queue.id || dialed,
      dialString: `Fila ${queueNumber || dialed}`
    };
  }

  const orderedRules = [
    ["local", config.outboundRules?.local?.patterns || []],
    ["mobile", config.outboundRules?.mobile?.patterns || []],
    ["ddd", config.outboundRules?.ddd?.patterns || []],
    ["international", config.outboundRules?.international?.patterns || []],
    ["special", config.outboundRules?.special?.patterns || []]
  ];

  function allow(rule) {
    return permissions.includes(rule);
  }

  if (allow("mobile") && /^\d{9}$/.test(dialed) && areaCode) {
    matchedRule = "mobile";
    matchedPattern = "_9XXXXXXXX";
    normalized = `${localOutboundPrefix(config)}${dialed}`;
  } else if (allow("mobile") && /^0\d{9}$/.test(dialed) && areaCode) {
    matchedRule = "mobile";
    matchedPattern = "_09XXXXXXXX";
    normalized = `${localOutboundPrefix(config)}${dialed.slice(1)}`;
  } else if (allow("ddd") && /^\d{10,11}$/.test(dialed) && !dialed.startsWith("0")) {
    matchedRule = "ddd";
    matchedPattern = dialed.length === 10 ? "_[1-9][1-9]XXXXXXXX" : "_[1-9][1-9]XXXXXXXXX";
    normalized = `${nationalPrefix(config)}${dialed}`;
  } else if (allow("ddd") && /^0\d{10,11}$/.test(dialed)) {
    matchedRule = "ddd";
    matchedPattern = dialed.length === 11 ? "_0[1-9][1-9]XXXXXXXX" : "_0[1-9][1-9]XXXXXXXXX";
    normalized = dialed;
  } else if (allow("ddd") && /^55\d{10,11}$/.test(dialed)) {
    matchedRule = "ddd";
    matchedPattern = dialed.length === 12 ? "_55[1-9][1-9]XXXXXXXX" : "_55[1-9][1-9]XXXXXXXXX";
    normalized = dialed.slice(2);
  } else if (allow("ddd") && /^055\d{10,11}$/.test(dialed)) {
    matchedRule = "ddd";
    matchedPattern = dialed.length === 13 ? "_055[1-9][1-9]XXXXXXXX" : "_055[1-9][1-9]XXXXXXXXX";
    normalized = dialed.slice(3);
  } else if (allow("local") && /^\d{7,8}$/.test(dialed) && areaCode) {
    matchedRule = "local";
    matchedPattern = dialed.length === 7 ? "_XXXXXXX" : "_XXXXXXXX";
    normalized = `${localOutboundPrefix(config)}${dialed}`;
  } else {
    for (const [rule, patterns] of orderedRules) {
      if (!allow(rule)) continue;
      for (const pattern of patterns) {
        const regex = new RegExp(
          "^" +
            pattern
              .replace(/^_/, "")
              .replace(/\./g, "\\d+")
              .replace(/X/g, "\\d")
              .replace(/\[1-9\]/g, "[1-9]")
              .replace(/\[0-9\]/g, "[0-9]") +
            "$"
        );
        if (regex.test(dialed)) {
          matchedRule = rule;
          matchedPattern = pattern;
          break;
        }
      }
      if (matchedRule) break;
    }
  }

  return {
    extension: extension?.number || extensionNumber || "",
    dialed,
    matchedRule,
    matchedPattern,
    normalized,
    permitted: Boolean(matchedRule && trunkPolicy.outboundTrunk(config)),
    targetType: matchedRule ? "external" : "",
    targetLabel: "",
    dialString: matchedRule && trunkPolicy.outboundTrunk(config) ? `PJSIP/${normalized}@${trunkPolicy.outboundTrunk(config).id}` : ""
  };
}

async function readOutboundDiagnostics(config, extensionNumber, rawNumber) {
  const messagesPath = process.env.ASTERISK_MESSAGES_LOG || "/var/log/asterisk/messages.log";
  const rawMessages = await readLogTail(messagesPath, 500);
  const logs = rawMessages
    .split("\n")
    .filter((line) => /Unable to create channel of type 'PJSIP'|invalid URI|extension not found in context 'from-|res_pjsip_session\.c:.*Call .* from-|No route to destination/i.test(line))
    .slice(-160)
    .reverse()
    .map((line) => {
      const time = (line.match(/^\[([^\]]+)\]/) || [])[1] || "";
      const dialed = (line.match(/URI '([^']+)'/) || [])[1] || (line.match(/extension '([^']+)'/) || [])[1] || "";
      const extension = (line.match(/^\[[^\]]+\]\s+\S+\[\d+\]\[[^\]]+\]\s+\S+.*?(\d{3,5}): Call/) || [])[1] || (line.match(/Endpoint '([^']+)'/) || [])[1] || "";
      return {
        time,
        extension,
        dialed,
        status: /Unable|invalid URI|not found|No route/i.test(line) ? "erro" : "info",
        message: line.replace(/^\[[^\]]+\]\s+/, "")
      };
    });

  return {
    logs,
    preview: rawNumber ? previewOutboundDial(config, extensionNumber, rawNumber) : null
  };
}

app.set("trust proxy", trustedProxySetting());
// Audio events travel only over the private Docker network with a dedicated
// bearer credential. Authenticate before parsing, sessions or browser redirects.
app.post("/internal/whatsapp/events", async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  for (const gateway of whatsappGateways) {
    if (await gateway.authenticate(req.headers)) { res.locals.whatsappGateway = gateway; break; }
  }
  if (!res.locals.whatsappGateway) return res.sendStatus(401);
  next();
}, express.json({ limit: "8kb" }), async (req, res) => {
  await res.locals.whatsappGateway.event(req.body || {}, await getConfig());
  res.json({ ok: true });
});
app.use(enforceHttps);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "data:", "blob:"],
      mediaSrc: ["'self'", "blob:"],
      connectSrc: ["'self'", "ws:", "wss:"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'self'"],
      upgradeInsecureRequests: null
    }
  }
}));
app.use(morgan(process.env.NODE_ENV === "production" ? "combined" : "dev", {
  skip: (req, res) => res.statusCode < 400 && (req.path === "/api/pbx-status" || req.path === "/api/extensions/status" ||
    (req.path === "/api/me" && ["node", "Wget"].includes(req.get("user-agent")) && (requestIsLoopback(req) || ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.ip))))
}));
app.use(express.json({ limit: "1mb" }));
// Public assets do not need a session lookup or a rolling session cookie.
app.use(express.static(path.join(__dirname, "public"), { setHeaders: staticCacheHeaders }));
const desktopReleaseDir = path.join(__dirname, "data", "desktop-releases");
app.use("/updates", require("./src/desktop-updates").desktopUpdateRouter(desktopReleaseDir));
app.get(["/download", "/downloads/UAI-PBX-Ramal-Setup.exe"], async (req, res) => {
  res.vary("User-Agent");
  res.setHeader("Cache-Control", "no-cache");
  if (/^(?:WhatsApp|facebookexternalhit|meta-externalfetcher)(?:\/|\s|$)/i.test(req.get("User-Agent") || "")) {
    return res.sendFile(path.join(__dirname, "public", "baixar-ramal", "index.html"));
  }
  const file = path.join(desktopReleaseDir, "UAI-PBX-Ramal-Setup.exe");
  if (!(await fs.pathExists(file))) return res.status(404).json({ error: "O instalador ainda não está disponível." });
  res.download(file, "UAI-PBX-Ramal-Setup.exe");
});
app.get("/api/desktop-release", async (_req, res) => {
  const release = await fs.readJson(path.join(desktopReleaseDir, "latest.json")).catch(() => null);
  if (!release || !/^\d+\.\d+\.\d+$/.test(release.version || "") || !/^[a-f0-9]{64}$/.test(release.sha256 || "")) return res.status(404).json({ error: "Ainda não há atualização publicada." });
  res.setHeader("Cache-Control", "no-store");
  res.json({ version: release.version, sha256: release.sha256, size: release.size, releasedAt: release.releasedAt, downloadUrl: "/download" });
});
app.use("/api", privateApiHeaders);
app.use(
  session({
    name: "pbx.sid",
    secret: sessionSecret(),
    store: sessionStore(),
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" ? true : "auto",
      maxAge: 1000 * 60 * 60 * 8
    }
  })
);

app.use(auditTrail.createRequestAudit({write:writeRecordingAuditEvent,actor:auditUser}));

app.use(
  "/api/login",
  rateLimit({
    windowMs: 60 * 1000,
    limit: 100,
    skipSuccessfulRequests: true,
    message: { error: "Muitas tentativas de login incorretas nesta rede. Aguarde 1 minuto e tente novamente." },
    standardHeaders: true,
    legacyHeaders: false
  })
);
app.use(
  "/api/login",
  rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    keyGenerator: (req) => `account:${String(req.body?.username || "").trim().toLowerCase() || "unknown"}`,
    message: { error: "Muitas tentativas de login incorretas para este usuário. Aguarde 1 minuto e tente novamente." },
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false
  })
);

app.use(
  "/api/extensions/login",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: true,
    legacyHeaders: false
  })
);
app.use(
  "/api/extensions/login",
  rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    keyGenerator: (req) => `extension:${String(req.body?.extension || "").trim() || "unknown"}`,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false
  })
);

const expensiveApiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 180,
  keyGenerator: (req) => `session:${req.session?.user?.username || req.sessionID || "anonymous"}`,
  standardHeaders: true,
  legacyHeaders: false
});
app.use(["/api/pbx/reports", "/api/pbx/recordings", "/api/pbx-status", "/api/reports", "/api/inbound-calls"], expensiveApiLimiter);

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body || {};
  const users = await getUsers();
  const user = users.users.find((candidate) => candidate.username === username);

  if (!user || !(await bcrypt.compare(String(password || ""), user.passwordHash))) {
    return res.status(401).json({ error: "Usuario ou senha invalidos" });
  }

  await regenerateSession(req);
  req.session.user = publicUser(user);
  req.session.userAuthFingerprint = authFingerprint(user);
  return res.json({ user: req.session.user });
});

app.post("/api/logout", requireAuth, (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("pbx.sid");
    res.json({ ok: true });
  });
});

app.get("/api/me", async (req, res) => {
  if (!req.session?.user) return res.json({ user: null });
  const users = await getUsers();
  const current = (users.users || []).find((candidate) => candidate.username === req.session.user.username);
  if (!current || req.session.userAuthFingerprint !== authFingerprint(current)) {
    req.session.destroy(() => {});
    res.clearCookie("pbx.sid");
    return res.json({ user: null });
  }
  req.session.user = publicUser(current);
  return res.json({ user: req.session.user });
});

app.post("/api/extensions/login", async (req, res) => {
  const { extension, password } = req.body || {};
  const config = await getConfig();
  const matched = (config.extensions || []).find((candidate) => String(candidate.number) === String(extension || "").trim());

  if (!matched || matched.active === false || String(matched.secret || "") !== String(password || "")) {
    return res.status(401).json({ error: "Ramal ou senha invalidos" });
  }

  if (req.body.intent === "verify") return res.json({verified:true});
  await regenerateSession(req);
  req.session.extension = publicExtension(matched);
  req.session.extensionAuthFingerprint = extensionFingerprint(matched);
  return res.json({ extension: req.session.extension });
});

app.post("/api/extensions/logout", requireExtensionAuth, async (req, res) => {
  const extensionNumber = req.session.extension?.number;
  if (extensionNumber) await updateExtensionPause(extensionNumber, false).catch(() => null);
  delete req.session.extension;
  res.json({ ok: true });
});

app.get("/api/extensions/me", async (req, res) => {
  if (!req.session?.extension) return res.json({ extension: null });
  const config = await getConfig();
  const current = (config.extensions || []).find((candidate) => String(candidate.number) === String(req.session.extension.number));
  if (!current || current.active === false || req.session.extensionAuthFingerprint !== extensionFingerprint(current)) {
    req.session.destroy(() => {});
    res.clearCookie("pbx.sid");
    return res.json({ extension: null });
  }
  req.session.extension = publicExtension(current);
  return res.json({ extension: req.session.extension });
});

app.get("/api/extensions/portal", requireExtensionAuth, async (req, res) => {
  const config = req.pbxConfig;
  const extension = (config.extensions || []).find((candidate) => String(candidate.number) === req.session.extension.number);
  if (!extension) return res.status(404).json({ error: "Ramal nao encontrado" });
  res.json({
    extension: publicExtension(extension),
    sip: browserSipSettings(req, extension),
    features: {
      transfer: true,
      hold: true,
      mute: true,
      queuePause: true,
      hangup: true,
      protocolIdempotency: true
    }
  });
});

app.get("/api/extensions/status", requireExtensionAuth, async (req, res) => {
  const config = req.pbxConfig;
  const status = await readPbxStatus(config);
  const extensionStatus = extensionStatusFromPbx(status, req.session.extension.number);
  extensionStatus.transferTargets = require("./src/transfer-targets").transferTargets(config, status, req.session.extension.number);
  extensionStatus.ixcContact = require("./src/ixc-contacts").contactForExtension(extensionStatus.extension);
  if (req.query.history !== "0") extensionStatus.recentCalls = await readRecentExtensionCalls(config, req.session.extension.number);
  res.json(extensionStatus);
});

app.get("/api/extensions/dial-preview", requireExtensionAuth, async (req, res) => {
  const config = await getConfig();
  const preview = previewOutboundDial(config, req.session.extension.number, req.query.number || "");
  res.json(preview);
});

app.post("/api/extensions/protocol", requireExtensionAuth, async (req, res) => {
  const requestId = String(req.body?.requestId || "");
  if (requestId && !/^[a-zA-Z0-9_-]{8,80}$/.test(requestId)) return res.status(400).json({ error: "Identificador de chamada inválido." });
  const event = await allocateProtocolEvent({
    extension: req.session.extension.number,
    direction: String(req.body?.direction || ""),
    number: normalizeDigits(req.body?.number || ""),
    requestId
  });
  res.json({
    protocol: event.protocol,
    extension: req.session.extension.number,
    direction: String(req.body?.direction || ""),
    number: normalizeDigits(req.body?.number || ""),
    createdAt: event.createdAt
  });
});

app.post("/api/extensions/call", requireExtensionAuth, async (req, res) => {
  try {
    if (crmDialer.busyExtensions().has(req.session.extension.number)) return res.status(409).json({ error: "Finalize o atendimento no Campanhas antes de ligar." });
  } catch {
    return res.status(503).json({ error: "Aguarde um instante enquanto conferimos a disponibilidade do ramal." });
  }
  const requestedNumber = String(req.body?.number || "").trim();
  if (!/^\d{1,20}$/.test(requestedNumber)) return res.status(400).json({ error: requestedNumber ? "Use somente números, com no máximo 20 dígitos." : "Informe o número para ligar." });
  const config = await getConfig();
  const rawNumber = normalizeDigits(req.body?.number || "");
  const internal = (config.extensions || []).find((extension) => String(extension.number) === rawNumber);
  if (internal?.active === false) return res.status(400).json({ error:"Esse ramal está inativo." });
  const preview = previewOutboundDial(config, req.session.extension.number, rawNumber);

  if (!internal && !preview.permitted) {
    return res.status(400).json({ error: "Numero sem rota de saida para este ramal", preview });
  }

  try {
    const target = internal ? rawNumber : preview.dialed;
    const output = await runAsteriskControl("originate", req.session.extension.number, { number: target });
    res.json({ ok: true, output, target, preview, mode: "originate" });
  } catch (error) {
    res.status(503).json({ error: "Nao foi possivel originar a chamada no Asterisk", detail: error.message, preview });
  }
});

app.post("/api/extensions/transfer", requireExtensionAuth, async (req, res) => {
  const config = await getConfig();
  const target = String(req.body?.target || "").trim();
  const extension = (config.extensions || []).find((item) => String(item.number) === target);
  const queue = (config.queues || []).find((item) => String(item.id) === target || String(item.number) === target);
  if (extension?.active === false) return res.status(400).json({ error: "Esse ramal está inativo." });
  const dialTarget = extension?.number || queue?.number || "";
  if (!dialTarget) return res.status(400).json({ error: "Informe um ramal ou fila de destino valido" });

  const status = await readPbxStatus(config, { fresh: true });
  const requestedChannel = String(req.body?.channel || "").trim();
  const ownedChannel = ownedChannelForRequest(status, config, req.session.extension.number, requestedChannel);
  if (requestedChannel && !ownedChannel) return res.status(403).json({ error: "Canal fora da chamada ativa deste ramal" });
  if (!ownedChannel) return res.status(400).json({ error: "Nenhuma chamada ativa encontrada para transferir" });
  const customer = require('./src/live-call-ownership').transferCustomerChannel(status.activeChannels, req.session.extension.number, requestedChannel);
  if (!customer) return res.status(409).json({ error: "Selecione a ligação do cliente que deseja transferir. Se estiver em consulta, use Concluir a transferência." });
  const channel = customer.channel;

  try {
    const output = await runAsteriskControl("redirect", req.session.extension.number, { channel, target: dialTarget });
    res.json({ ok: true, output, channel, target: dialTarget });
  } catch (error) {
    res.status(503).json({ error: "Nao foi possivel transferir a chamada", detail: error.message });
  }
});

app.post("/api/extensions/action", requireExtensionAuth, async (req, res) => {
  const { action, reason } = req.body || {};
  let { channel } = req.body || {};
  const allowed = new Set(["queue-pause", "queue-unpause", "hangup"]);
  if (!allowed.has(action)) return res.status(400).json({ error: "Acao invalida" });
  const pauseReason = action === "queue-pause" ? normalizePauseReason(reason) : reason;

  try {
    if (action === "queue-pause" || action === "queue-unpause") {
      const result = await updateExtensionPause(req.session.extension.number, action === "queue-pause", pauseReason);
      return res.json({ ok: true, ...result });
    }
    if (action === "hangup") {
      const config = await getConfig();
      const status = { activeChannels: parseChannelOutput(await runAsteriskRead("channels")) };
      const requestedChannel = String(channel || "").trim();
      const ownedChannel = ownedChannelForRequest(status, config, req.session.extension.number, requestedChannel);
      if (requestedChannel && !ownedChannel) return res.status(403).json({ error: "Canal fora da chamada ativa deste ramal" });
      channel = ownedChannel?.channel || "";
      if (!channel) return res.json({ ok: true, alreadyEnded: true });
    }
    const output = await runAsteriskControl(action, req.session.extension.number, { reason: pauseReason, channel });
    res.json({ ok: true, output });
  } catch (error) {
    res.status(error.status || 503).json({ error: error.status === 409 ? error.message : "Comando indisponivel no host Asterisk", detail: error.message });
  }
});

app.post("/api/change-password", requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!isStrongPassword(newPassword)) {
    return res.status(400).json({ error: "Use pelo menos 8 caracteres, com uma letra maiúscula, uma minúscula e um número." });
  }

  const users = await getUsers();
  const user = users.users.find((candidate) => candidate.username === req.session.user.username);
  if (!user || !(await bcrypt.compare(String(currentPassword || ""), user.passwordHash))) {
    return res.status(400).json({ error: "A senha atual está incorreta. Digite a mesma senha usada para entrar no painel." });
  }

  user.passwordHash = await bcrypt.hash(newPassword, 12);
  user.mustChangePassword = false;
  user.updatedAt = new Date().toISOString();
  await saveUsers(users);
  req.session.user = publicUser(user);
  req.session.userAuthFingerprint = authFingerprint(user);
  res.json({ user: req.session.user });
});

function canManageAccount(req, account) {
  if (userRole(req) === "admin") return true;
  const actor = req.session.user;
  if (!["user", "supervisor"].includes(account.role) || account.username === actor.username || account.username === "admin") return false;
  const rights = account.permissions || {};
  if (Object.entries(rights.menus || {}).some(([key, enabled]) => enabled === true && actor.permissions?.menus?.[key] !== true)) return false;
  if (rights.interveneCalls === true && !userCanInterveneLiveCalls(req)) return false;
  if ((rights.managePauses ?? rights.interveneCalls) === true && !userCanManagePauses(req)) return false;
  if (rights.releaseExpiredPauses === true && !userCanReleaseExpiredPauses(req)) return false;
  if (userCanInterveneLiveCalls(req)) return true;
  if (!actor.allowedExtensions?.length && !actor.departments?.length) return true;
  if (!rights.menus?.status || !rights.menus?.audios) return true;
  return Boolean(account.allowedExtensions?.length || account.departments?.length)
    && (account.allowedExtensions || []).every(n => actor.allowedExtensions?.includes(n))
    && (account.departments || []).every(d => actor.departments?.includes(d));
}

const agenda = require("./src/agenda");
app.get("/api/agenda", requireAuth, (req, res) => {
  if (!hasMenuAccess(req, "agenda")) return res.status(403).json({ error: "Sem acesso à Agenda." });
  res.set("Cache-Control", "private, no-store");
  try {
    const status = agenda.refreshStatus();
    const list = status.updatedAt ? agenda.listContacts(req.query) : { contacts: [], page: 1, pages: 1, total: 0 };
    res.json({ ...list, ...status });
  } catch {
    res.status(503).json({ error: "Não foi possível abrir a agenda. Tente novamente." });
  }
});
app.post("/api/agenda/refresh", requireAuth, requireAdmin, async (req, res) => {
  const status = agenda.requestRefresh();
  await writeSystemAuditEvent(req, "agenda-refresh", { label: "Solicitou atualização da agenda IXC" });
  res.status(202).json(status);
});

app.get("/api/users", requireAuth, requireAdmin, async (req, res) => {
  const users = await getUsers();
  res.json({ users: (users.users || []).filter(u => canManageAccount(req, u)).map(publicUser) });
});

app.put("/api/users", requireAuth, requireAdmin, async (req, res) => {
  const current = await getUsers();
  const incoming = req.body?.users;
  if (!Array.isArray(incoming) || (!incoming.length && userRole(req) === "admin")) return res.status(400).json({ error: "Informe as contas que deseja salvar." });
  const names = new Set();
  const currentByUsername = new Map((current.users || []).map((user) => [user.username, user]));
  const nextUsers = current.users.filter(u => !canManageAccount(req, u));
  const config = await getConfig();

  for (const item of incoming) {
    const username = String(item?.username || "").trim();
    if (!username || names.has(username.toLowerCase())) return res.status(400).json({ error: "Cada conta precisa de um nome de usuário único." });
    names.add(username.toLowerCase());
    if (!["admin", "supervisor", "user"].includes(item.role) || (username === "admin" && item.role !== "admin")) {
      return res.status(400).json({ error: "Confira o perfil da conta. O usuário admin precisa manter o perfil Administrador." });
    }
    const existing = currentByUsername.get(username) || {};
    const next = {
      ...existing,
      username,
      role: String(item.role || "user"),
      extension: String(item.extension ?? existing.extension ?? ""),
      departments: Array.isArray(item.departments) ? [...new Set(item.departments.map(String).map(value => value.trim()).filter(Boolean))] : (existing.departments || []),
      allowedExtensions: Array.isArray(item.allowedExtensions) ? [...new Set(item.allowedExtensions.map(String).map(value => value.trim()).filter(Boolean))] : (existing.allowedExtensions || []),
      permissions: item.permissions && typeof item.permissions === "object" ? item.permissions : {},
      mustChangePassword: Boolean(item.mustChangePassword),
      createdAt: existing.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    if ((currentByUsername.has(username) && !canManageAccount(req, existing)) || !canManageAccount(req, next)) {
      return res.status(403).json({ error: "Só é possível gerenciar contas e permissões dentro do seu próprio acesso." });
    }
    const grants = next.permissions;
    const monitorChanged = ["interveneCalls", "managePauses", "releaseExpiredPauses"].some(key =>
      (grants[key] ?? (key === "managePauses" && grants.interveneCalls)) !==
      (existing.permissions?.[key] ?? (key === "managePauses" && existing.permissions?.interveneCalls))) ||
      next.role !== existing.role || grants.menus?.status !== existing.permissions?.menus?.status ||
      JSON.stringify(next.allowedExtensions) !== JSON.stringify(existing.allowedExtensions || []) ||
      JSON.stringify(next.departments) !== JSON.stringify(existing.departments || []);
    if (monitorChanged && next.role !== "admin" && (grants.interveneCalls === true || grants.managePauses === true || grants.releaseExpiredPauses === true)) {
      if (grants.menus?.status !== true) return res.status(400).json({ error: "Libere o Monitor de Filas para autorizar ações de supervisão." });
      const restricted = next.allowedExtensions.length || next.departments.length;
      if (restricted && grants.interveneCalls !== true && grants.menus?.audios === true && !config.extensions.some(e => next.allowedExtensions.includes(String(e.number)) || (e.department && next.departments.includes(e.department)))) {
        return res.status(400).json({ error: "A seleção de ramais e setores não corresponde a nenhum ramal cadastrado para " + username + "." });
      }
    }
    const providedPassword = String(item.password || "").trim();
    if (providedPassword && !isStrongPassword(providedPassword)) {
      const error = new Error(`A senha do usuario ${username} precisa ter 8 caracteres, maiuscula, minuscula e numero`);
      error.status = 400;
      throw error;
    }
    if (providedPassword) next.passwordHash = await bcrypt.hash(providedPassword, 12);
    if (!next.passwordHash) {
      const error = new Error(`Informe uma senha inicial para o usuario ${username}`);
      error.status = 400;
      throw error;
    }
    nextUsers.push(next);
  }

  if (!nextUsers.some((user) => user.username === "admin")) {
    const admin = currentByUsername.get("admin");
    if (admin) nextUsers.unshift(admin);
  }
  await saveUsers({ users: nextUsers });
  const publicBeforeUsers = (current.users || []).map(publicUser);
  const publicAfterUsers = nextUsers.map(publicUser);
  await writeSystemAuditEvent(req, "users-update", {
    label: "Atualizou usuarios",
    summary: `${nextUsers.length} usuario(s) salvos`,
    before: publicBeforeUsers,
    after: publicAfterUsers,
    changes: auditDiff({ users: publicBeforeUsers }, { users: publicAfterUsers }, ["users"]).concat(auditTrail.protectedChanges({users:current.users},{users:nextUsers})),
    details: `Usuarios: ${nextUsers.map((user) => user.username).join(", ")}`
  });
  res.json({ users: nextUsers.filter(u => canManageAccount(req, u)).map(publicUser) });
});

// Compatibility for tabs opened before UI telemetry was removed. Never records an event.
app.post("/api/audit/activity", (_req,res) => res.status(204).end());

app.get("/api/audit", requireAuth, requireAdmin, async (req, res) => {
  if (req.query.mode === "extensions") {
    try {
      return res.json(await require("./src/extension-audit").history(req.query));
    } catch (err) {
      console.error("[audit] Histórico de ramais", err.code || err.name);
      return res.status(503).json({error:"Não foi possível consultar o histórico de ramais. Tente novamente."});
    }
  }
  const result = await readAuditPage(req.query);
  res.json({...result, events:sanitizeAuditValue(result.events)});
});

app.get("/api/config", requireAuth, async (req, res) => {
  const config = await getConfig();
  res.json(withConfigRevision(configForUser(config, req), config));
});

app.get("/api/pause-limits", requireAuth, requireAdmin, async (req, res) => {
  res.json({ limits: await readPauseLimits() });
});
app.put("/api/pause-limits", requireAuth, requireAdmin, async (req, res) => {
  const limits = req.body?.limits;
  if (!limits || typeof limits !== "object" || Array.isArray(limits) ||
      Object.keys(limits).length !== pauseReasons.size ||
      [...pauseReasons].some(reason => !Number.isInteger(limits[reason]) || limits[reason] < 0 || limits[reason] > 1440)) {
    return res.status(400).json({ error: "Informe de 0 a 1440 minutos para cada motivo." });
  }
  const beforeLimits = await readPauseLimits();
  const temp = pauseLimitsFile + "." + require("node:crypto").randomUUID();
  await fs.writeJson(temp, limits);
  await fs.rename(temp, pauseLimitsFile);
  await writeSystemAuditEvent(req, "pause-limits", { summary: "Limites de pausa atualizados", before: beforeLimits, after: limits });
  res.json({ limits });
});

app.get("/api/monitor/sip", requireAuth, requireSupervisor, async (req, res) => {
  if (!userCanListenLiveCalls(req)) return res.status(403).json({ error: "Você não tem permissão para escutar chamadas ao vivo. Peça ao gestor para habilitar Intervir nas chamadas." });
  res.json({
    sip: monitorSipSettings(req),
    allowedModes: userCanInterveneLiveCalls(req) ? ["listen", "whisper", "barge"] : ["listen"]
  });
});

async function applyAsteriskConfig(config, existingFiles = null) {
  const generatedFiles = existingFiles || await generateAsteriskConfigs(config);
  const result = { generatedFiles, copied: false, reloaded: false, output: "" };
  if (process.env.ASTERISK_APPLY_CMD) {
    let stdout;
    let stderr;
    try {
      ({ stdout, stderr } = await execAsync(process.env.ASTERISK_APPLY_CMD));
    } catch (cause) {
      const error = new Error("A configuracao nao foi aplicada ao Asterisk. Os dados anteriores foram preservados; tente novamente ou consulte os logs do sistema.");
      error.status = 503;
      error.expose = true;
      error.cause = cause;
      throw error;
    }
    result.output = `${stdout || ""}${stderr || ""}`.trim();
    result.copied = /PBX_APPLY_CHANGED=1/.test(result.output) || !/PBX_APPLY_CHANGED=0/.test(result.output);
    result.reloaded = /PBX_APPLY_RELOADED=1/.test(result.output) || !/PBX_APPLY_RELOADED=0/.test(result.output);
  } else {
    if (process.env.ASTERISK_CONFIG_DIR) {
      await fs.ensureDir(process.env.ASTERISK_CONFIG_DIR);
      await Promise.all(
        generatedFiles
          .filter((file) => file.endsWith(".conf"))
          .map((file) => fs.copy(file, path.join(process.env.ASTERISK_CONFIG_DIR, path.basename(file))))
      );
      result.copied = true;
    }
    if (process.env.ASTERISK_RELOAD_CMD) {
      const { stdout, stderr } = await execAsync(process.env.ASTERISK_RELOAD_CMD);
      result.reloaded = true;
      result.output = `${stdout || ""}${stderr || ""}`.trim();
    }
  }
  result.syncedPauses = await syncStoredQueuePauses();
  return result;
}

function configUpdateAudit(req, previous, saved, incoming) {
  const sections = Object.keys(incoming).filter((key) => JSON.stringify(previous?.[key]) !== JSON.stringify(saved?.[key]));
  return writeSystemAuditEvent(req, "config-update", {
    label: "Atualizou configuracao",
    summary: sections.length ? `Secoes alteradas: ${sections.join(", ")}` : "Nenhuma alteracao detectada",
    sections,
    before: Object.fromEntries(sections.map((key) => [key, previous?.[key] ?? null])),
    after: Object.fromEntries(sections.map((key) => [key, saved?.[key] ?? null])),
    changes: auditDiff(previous, saved, sections)
  });
}

function assertSectionRevisions(previous, keys, expectedRevision, expectedSections = {}) {
  const currentRevision = configRevision(previous);
  if (expectedRevision === currentRevision) return;

  const currentSections = configSectionRevisions(previous);
  const conflicts = keys.filter((key) => !expectedSections[key] || expectedSections[key] !== currentSections[key]);
  if (!conflicts.length) return;

  const error = new Error(`Os modulos ${conflicts.join(", ")} mudaram em outra sessao. Recarregue os dados antes de salvar novamente.`);
  error.status = 409;
  error.conflicts = conflicts;
  throw error;
}

async function saveAndApplyConfig(req, previous, incoming) {
  if (incoming.roster?.audio && !(await listIvrAudios()).some(item => item.playback === incoming.roster.audio)) {
    throw Object.assign(new Error("Escolha um áudio disponível em Escalas."), {status:400, expose:true});
  }
  incoming = require("./src/extension-memberships").reconcileExtensionMemberships(previous, incoming);
  const startedAt = Date.now();
  const files = await generateAsteriskConfigs(incoming);
  let saved = null;
  try {
    saved = await saveConfig(incoming, previous);
    const applied = await applyAsteriskConfig(saved, files);
    await configUpdateAudit(req, previous, saved, incoming);
    pbxStatusCache = { revision: "", expiresAt: 0, value: null, pending: null };
    return {
      config: withConfigRevision(configForUser(saved, req), saved),
      ...applied,
      durationMs: Date.now() - startedAt
    };
  } catch (error) {
    if (saved) {
      await saveConfig(previous).catch(() => null);
      await applyAsteriskConfig(previous).catch(() => null);
    } else {
      await generateAsteriskConfigs(previous).catch(() => null);
    }
    throw error;
  }
}

app.put("/api/config", requireAuth, requireAdmin, async (req, res) => {
  const response = await withConfigMutationLock(async () => {
    const previous = await getConfig();
    const expectedRevision = String(req.body?._revision || "");
    const incoming = require("./src/extension-memberships").reconcileExtensionMemberships(previous, stripConfigMetadata(req.body));
    incoming.roster ??= previous.roster;
    if (expectedRevision && expectedRevision !== configRevision(previous)) {
      const error = new Error("A configuracao mudou em outra sessao. Recarregue a pagina antes de salvar novamente.");
      error.status = 409;
      throw error;
    }
    validateConfig(incoming);
    const files = await generateAsteriskConfigs(incoming);
    const saved = await saveConfig(incoming, previous);
    await configUpdateAudit(req, previous, saved, incoming);
    return { config: withConfigRevision(saved), generatedFiles: files };
  });
  res.json(response);
});

app.post("/api/apply", requireAuth, requireAdmin, async (_req, res) => {
  const result = await withConfigMutationLock(async () => applyAsteriskConfig(await getConfig()));
  res.json(result);
});

app.put("/api/config/apply", requireAuth, requireAdmin, async (req, res) => {
  const response = await withConfigMutationLock(async () => {
    const previous = await getConfig();
    const expectedRevision = String(req.body?._revision || "");
    const incoming = stripConfigMetadata(req.body);
    incoming.roster ??= previous.roster;
    if (expectedRevision && expectedRevision !== configRevision(previous)) {
      const error = new Error("A configuracao mudou em outra sessao. Recarregue a pagina antes de salvar novamente.");
      error.status = 409;
      throw error;
    }
    validateConfig(incoming);
    return saveAndApplyConfig(req, previous, incoming);
  });
  res.json(response);
});

app.patch("/api/config/apply", requireAuth, requireAdmin, async (req, res) => {
  const response = await withConfigMutationLock(async () => {
    const previous = await getConfig();
    const expectedRevision = String(req.body?._revision || "");
    const expectedSections = req.body?._sectionRevisions || {};
    const { config: incoming, keys } = mergeConfigSections(previous, delegatedSections(req, previous, req.body?.sections));
    if (!keys.length) return { config: withConfigRevision(configForUser(previous, req), previous), copied: false, reloaded: false, unchanged: true, durationMs: 0 };
    assertSectionRevisions(previous, keys, expectedRevision, expectedSections);
    validateConfig(incoming);
    return saveAndApplyConfig(req, previous, incoming);
  });
  res.json(response);
});

app.get("/api/pbx/reports/calls", requireAuth, async (req, res) => {
  const requestedPage = Math.max(1, Math.floor(Number(req.query.page)) || 1);
  const pageSize = Math.min(200, Math.max(10, Number(req.query.pageSize) || 25));
  const sortBy = String(req.query.sortBy || "startedAt");
  const sortDir = String(req.query.sortDir || "desc") === "asc" ? "asc" : "desc";
  const { scope, filters, calls } = await reportDataForRequest(req, { readOnly: true });
  const sorted = sortReportCalls(calls, sortBy, sortDir);
  const pages = Math.max(1, Math.ceil(sorted.length / pageSize));
  const page = Math.min(requestedPage, pages);
  const offset = (page - 1) * pageSize;
  const pageCalls = sorted.slice(offset, offset + pageSize).map((call) => {
    const { recordingPath, ...safeCall } = call;
    safeCall.recordingDownloadName = recordingDownloadName(call);
    return safeCall;
  });

  res.json({
    data: pageCalls,
    ...(req.query.summary === "1" ? {dashboard: buildDashboard(calls), charts: buildChartData(calls), queues: reportQueueSummary(calls), noQueueLabels:reportOrigin.labels} : {}),
    meta: {
      page,
      pageSize,
      total: sorted.length,
      pages,
      sortBy,
      sortDir,
      filters,
      permissions: {
        role: scope.role,
        canListenRecordings: scope.canListen,
        canDownloadRecordings: scope.canDownload
      }
    }
  });
});

app.get("/api/pbx/reports/calls/:id", requireAuth, async (req, res) => {
  const { calls, scope } = await reportDataForRequest(req);
  const call = calls.find((item) => item.id === req.params.id || item.uniqueId === req.params.id);
  if (!call) return res.status(404).json({ error: "Chamada nao encontrada" });
  const { recordingPath, ...safeCall } = call;
  safeCall.recordingDownloadName = recordingDownloadName(call);
  safeCall.timeline = [
    { label: "Início", at: safeCall.startedAt, description: `Origem: ${safeCall.source || "não registrada"}` },
    safeCall.status === "answered" && safeCall.answeredAt ? { label: "Atendimento", at: safeCall.answeredAt, description: `Atendida após ${safeCall.waitsecLabel}` } : null,
    safeCall.endedAt ? { label: "Fim", at: safeCall.endedAt, description: `Status final: ${safeCall.statusLabel}` } : null
  ].filter(Boolean);
  safeCall.recording = {
    available: Boolean(call.recordingExists),
    playable: Boolean(call.recordingPlayable && scope.canListen),
    canListen: Boolean(scope.canListen),
    canDownload: Boolean(scope.canDownload),
    playUrl: call.recordingExists && scope.canListen ? `/api/pbx/recordings/${encodeURIComponent(call.uniqueId)}/play` : "",
    downloadUrl: call.recordingExists && scope.canDownload ? `/api/pbx/recordings/${encodeURIComponent(call.uniqueId)}/download` : ""
  };
  res.json({ call: safeCall });
});

app.get("/api/pbx/reports/dashboard", requireAuth, async (req, res) => {
  const { calls, filters } = await reportDataForRequest(req);
  res.json({ dashboard: buildDashboard(calls), filters });
});

app.get("/api/pbx/reports/charts", requireAuth, async (req, res) => {
  const { calls, filters } = await reportDataForRequest(req);
  res.json({ charts: buildChartData(calls), filters });
});

app.get("/api/pbx/reports/idle", requireAuth, async (req, res) => {
  if (!hasMenuAccess(req, "reports")) return res.status(403).json({error:"Acesso restrito a Relatórios."});
  const today = idleReport.dayOf(Date.now());
  const {from = today, to = today, extension = ""} = req.query;
  const validDay = day => typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    !isNaN(Date.parse(day)) && new Date(day).toISOString().slice(0,10) === day;
  if (!validDay(from) || !validDay(to) || from > to) return res.status(400).json({error:"Confira as datas do período."});
  const fullConfig = await getConfig();
  const config = configForStaffReport(fullConfig, userReportScope(req, fullConfig), {queue: String(req.query.queue || ""), extensionState:"active"});
  const extensions = config.extensions.filter(e => e.active !== false && (!extension || String(e.number) === extension));
  res.json(idleReport.getLedger().report(extensions, from, to));
});

app.get("/api/pbx/reports/presence", requireAuth, async (req, res) => {
  const config = await getConfig();
  const scope = userReportScope(req, config);
  const filters = parseReportFilters(req.query || {});
  const summary = await presenceSummaryForFilters(configForStaffReport(config, scope, filters), filters);
  res.json({ summary, filters });
});

app.get("/api/pbx/reports/pauses", requireAuth, async (req, res) => {
  const config = await getConfig();
  const scope = userReportScope(req, config);
  const filters = parseReportFilters(req.query || {});
  const result = await pauseSummaryForFilters(configForStaffReport(config, scope, filters), filters, scope.all && !filters.queue && filters.extensionState !== "active");
  res.json({ ...result, filters });
});

const { requestQueueCapture } = require("./src/queue-capture");

function captureQueueAllowed(req, config, queue) {
  return Boolean(queue) && userCanInterveneLiveCalls(req);
}

app.post("/api/pbx/monitor/action", requireAuth, requireSupervisor, async (req, res) => {
  const config = await getConfig();
  const action = String(req.body?.action || "");
  const channel = String(req.body?.channel || "").trim();
  const target = String(req.body?.target || "").trim();
  const listener = String(req.body?.listener || "").replace(/[^\d]/g, "");
  const mode = String(req.body?.mode || "listen").trim().toLowerCase();

  if (["spy", "spy-browser", "hangup-monitor-spy"].includes(action)) {
    if (!userCanListenLiveCalls(req)) return res.status(403).json({ error: "Você não tem permissão para escutar chamadas ao vivo. Peça ao gestor para habilitar Intervir nas chamadas." });
  }
  if (action === "spy-browser" && !["listen", "whisper", "barge"].includes(mode)) {
    return res.status(400).json({ error: "Modo de monitoramento invalido" });
  }

  if (action === "pause-agent" || action === "resume-agent") {
    const pausing = action === "pause-agent";
    if (pausing ? !userCanManagePauses(req) : !userCanManagePauses(req) && !userCanReleaseExpiredPauses(req)) {
      return res.status(403).json({ error: "Você não tem permissão para gerenciar a pausa deste ramal." });
    }
    if (!config.extensions.some(ext => String(ext.number) === target)) {
      return res.status(404).json({ error: "Ramal não encontrado." });
    }
    const reason = req.body.reason;
    if (pausing && !pauseReasons.has(reason)) return res.status(400).json({ error: "Escolha um motivo de pausa." });
    let expiredPauseReleased = false;
    let releaseDetails = null;
    try {
      expiredPauseReleased = !pausing && pauseExpired((await readExtensionPauses())[target]);
      if (!pausing && !userCanResumePause(req, expiredPauseReleased)) {
        return res.status(403).json({ error: "Você não tem permissão para liberar esta pausa. Peça a um gestor autorizado." });
      }
      const result = await updateExtensionPause(target, pausing, pausing ? reason : "", { requireAvailable: pausing, adminRelease: userCanReleaseExpiredPauses(req),
        expectedPauseId: pausing ? undefined : String(req.body.pauseId || "") });
      if (!pausing) releaseDetails = auditTrail.pauseReleaseDetails(result?.previousPause, result?.changedAt);
      if (releaseDetails) expiredPauseReleased = releaseDetails.overdueSeconds > 0;
    } catch (error) {
      if (error.status === 409) return res.status(409).json({ error: error.message });
      console.error("Falha na pausa pelo monitor:", error.message);
      return res.status(503).json({ error: "Não foi possível confirmar a pausa. Confira o estado do ramal." });
    }
    await writeSystemAuditEvent(req, pausing ? "monitor-pause-agent" : "monitor-resume-agent", {
      label: pausing ? "Pausou atendente pelo monitor" : expiredPauseReleased ? "Liberou pausa vencida pelo monitor" : "Retomou atendimento pelo monitor",
      summary: pausing ? `Ramal ${target} · ${reason}` : `Ramal ${target}`, target, after: { extension:target, extensionName:config.extensions.find(e=>String(e.number)===target)?.name || "", paused: pausing, ...(pausing ? { reason } : {...releaseDetails, expiredPauseReleased}) }
    });
    return res.json({ ok: true });
  }

  try {
    if (action === "transfer-waiting") {
      if (!userCanInterveneLiveCalls(req)) return res.status(403).json({ error: "Sem permissao para intervir em chamadas" });
      const queue = (config.queues || []).find((item) => item.id === req.body.queue);
      if (!queue || !channel || !(config.extensions || []).some((e) => e.active !== false && e.number === target)) {
        return res.status(400).json({ error: "Selecione uma chamada em espera e um ramal válido." });
      }
      if (!captureQueueAllowed(req, config, queue) || !userCanMonitorExtension(req, config, target)) {
        return res.status(403).json({ error: "Você precisa de permissão para encaminhar esta chamada ao ramal." });
      }
      const status = await readPbxStatus(config, { fresh: true });
      if (!status.waitingCalls.some((call) => call.channel === channel && call.queue === queue.id)) {
        return res.status(409).json({ error: "Esta chamada já saiu da fila." });
      }
      if (!status.extensions.some((e) => e.number === target && e.captureReady)) {
        return res.status(409).json({ error: "Esse ramal deixou de estar disponível. Escolha outro." });
      }
      const waiting = status.waitingCalls.find(call => call.channel === channel && call.queue === queue.id);
      const result = await requestQueueCapture(waiting?.actualQueue || queue.id, channel, target).catch(() => "unavailable");
      if (result === "gone") return res.status(409).json({ error: "Esta chamada já foi capturada ou saiu da fila." });
      if (result !== "requested") return res.status(503).json({ error: "Não foi possível confirmar o encaminhamento. Atualize o monitor antes de tentar novamente." });
      await writeSystemAuditEvent(req, "monitor-transfer-waiting", {
        label: "Encaminhou chamada em espera", summary: `Fila ${queue.name || queue.id} → ramal ${target}`,
        channel, target, after: { queue: queue.id, channel, target }
      });
      return res.json({ ok: true });
    }

    if (action === "hangup-channel") {
      if (!userCanInterveneLiveCalls(req)) return res.status(403).json({ error: "Sem permissao para intervir em chamadas" });
      if (!target || !userCanMonitorExtension(req, config, target)) {
        return res.status(403).json({ error: "Ramal fora do escopo permitido para este supervisor" });
      }
      const status = await readPbxStatus(config);
      const requestedChannel = String(channel || "").trim();
      const activeChannel = ownedChannelForRequest(status, config, target, requestedChannel);
      if (requestedChannel && !activeChannel) return res.status(403).json({ error: "Canal fora da chamada ativa do ramal informado" });
      const relatedChannels = channelsOwnedByExtension(status, config, target);
      const channelToHangup = String(activeChannel?.channel || relatedChannels[0]?.channel || "").trim();
      const outputs = [];
      const channelsToHangup = relatedChannels.length ? relatedChannels.map((item) => item.channel) : channelToHangup ? [channelToHangup] : [];
      if (channelsToHangup.length) {
        for (const itemChannel of channelsToHangup) {
          outputs.push(await runAsteriskControl("hangup-admin", "00", { channel: itemChannel }).catch((error) => error.message));
        }
      } else if (target) {
        outputs.push(await runAsteriskControl("hangup", target, { channel: "" }).catch((error) => error.message));
      } else {
        return res.status(400).json({ error: "Nenhuma chamada ativa encontrada para desconectar" });
      }
      if (outputs.length && outputs.every(asteriskCommandFailed)) {
        return res.status(409).json({ error: "O Asterisk nao confirmou o encerramento da chamada", detail: outputs.join("\n"), channels: channelsToHangup });
      }
      await writeSystemAuditEvent(req, "monitor-hangup-channel", {
        label: "Desconectou chamada pelo monitor",
        summary: channelsToHangup.length
          ? `Canal ${channelsToHangup.join(", ")} desconectado${target ? ` do ramal ${target}` : ""}`
          : `Solicitado encerramento das chamadas do ramal ${target}`,
        channel: channelToHangup,
        target,
        output: outputs.join("\n"),
        before: relatedChannels.length ? relatedChannels : activeChannel || { channel: channelToHangup, target },
        after: { disconnected: true, channels: channelsToHangup, target }
      });
      return res.json({ ok: true, output: outputs.join("\n"), channel: channelToHangup, channels: channelsToHangup });
    }

    if (action === "spy-browser") {
      const targetExtension = (config.extensions || []).find((item) => String(item.number) === target);
      if (!targetExtension || targetExtension.active === false) return res.status(400).json({ error: "Informe o ramal monitorado" });
      if (!userCanMonitorExtension(req, config, target)) {
        return res.status(403).json({ error: "Ramal fora do escopo permitido para este supervisor" });
      }
      if (mode !== "listen" && !userCanInterveneLiveCalls(req)) {
        return res.status(403).json({ error: "Sem permissao para intervir em chamadas" });
      }
      const status = await readPbxStatus(config, { fresh: true });
      const activeChannel = (status.activeChannels || []).find(item => new RegExp(`^PJSIP/(?:web-)?${target}-[a-f0-9]+$`, "i").test(item.channel || ""));
      if (!activeChannel?.channel) {
        return res.status(409).json({ error: "O ramal nao esta em uma chamada ativa" });
      }
      const targetEndpoint = activeChannel.channel.replace(/^PJSIP\//, "");
      const listenerEndpoint = process.env.PBX_MONITOR_SIP_USER || "monitor-admin";
      const contact = String(req.body.contact || "");
      if (!/^[a-zA-Z0-9]{8,32}$/.test(contact)) return res.status(400).json({ error: "Atualize a pagina para registrar este navegador no monitor" });
      const hasMonitor = (status.activeChannels || []).some(item => String(item.channel || "").startsWith(`PJSIP/${listenerEndpoint}-`));
      if (monitorSpyOwner?.starting || hasMonitor) return res.status(409).json({ error: "Ja existe um monitoramento ativo. Encerre-o antes de iniciar outro." });
      monitorSpyOwner = { sessionId: req.sessionID, starting: true };
      let output;
      try {
        output = await runAsteriskControl("spy-browser", "00", { targetEndpoint, listenerEndpoint, mode, contact });
      } finally {
        if (monitorSpyOwner?.sessionId === req.sessionID) monitorSpyOwner.starting = false;
      }
      if (asteriskCommandFailed(output)) {
        return res.status(409).json({ error: "O Asterisk nao conseguiu abrir o monitoramento no navegador", detail: output, targetEndpoint });
      }
      const auditByMode = {
        listen: { event: "monitor-spy", label: "Iniciou escuta no navegador", summary: "escutando" },
        whisper: { event: "monitor-whisper", label: "Iniciou sussurro ao operador", summary: "falando com o operador" },
        barge: { event: "monitor-barge", label: "Iniciou intervencao na chamada", summary: "falando com operador e cliente" }
      };
      const audit = auditByMode[mode];
      await writeSystemAuditEvent(req, audit.event, {
        label: audit.label,
        summary: `Monitor ${audit.summary} no ramal ${target} (${targetEndpoint})`,
        target,
        output,
        after: { listenerEndpoint, target, targetEndpoint, mode, activeChannel: activeChannel.channel }
      });
      return res.json({ ok: true, output, listenerEndpoint, target, targetEndpoint, mode });
    }

    if (action === "hangup-monitor-spy") {
      if (monitorSpyOwner?.sessionId !== req.sessionID) return res.json({ ok: true, channels: [] });
      if (monitorSpyOwner.starting) return res.status(409).json({ error: "Aguarde a conexao do monitor terminar" });
      const listenerEndpoint = process.env.PBX_MONITOR_SIP_USER || "monitor-admin";
      const status = await readPbxStatus(config, { fresh: true });
      const monitorChannels = (status.activeChannels || []).filter((item) => {
        return String(item.channel || "").startsWith(`PJSIP/${listenerEndpoint}-`);
      });
      const outputs = [];
      for (const item of monitorChannels) {
        outputs.push(await runAsteriskControl("hangup-admin", "00", { channel: item.channel }).catch((error) => error.message));
      }
      return res.json({ ok: true, channels: monitorChannels.map((item) => item.channel), output: outputs.join("\n") });
    }

    if (action === "spy") {
      const targetExtension = (config.extensions || []).find((item) => String(item.number) === target);
      const listenerExtension = (config.extensions || []).find((item) => String(item.number) === listener);
      if (!targetExtension || !listenerExtension) return res.status(400).json({ error: "Informe ramal monitorado e ramal que vai escutar" });
      if (!userCanMonitorExtension(req, config, target)) {
        return res.status(403).json({ error: "Ramal fora do escopo permitido para este supervisor" });
      }
      monitorSpyOwner = null;
      const status = await readPbxStatus(config);
      const targetEndpoint = spyEndpointForMonitor(status, target);
      const output = await runAsteriskControl("spy", listener, { targetEndpoint });
      await writeSystemAuditEvent(req, "monitor-spy", {
        label: "Iniciou escuta em tempo real",
        summary: `Ramal ${listener} escutando ramal ${target} (${targetEndpoint})`,
        target,
        output,
        after: { listener, target, targetEndpoint }
      });
      return res.json({ ok: true, output, listener, target, targetEndpoint });
    }

    return res.status(400).json({ error: "Acao invalida" });
  } catch (error) {
    return res.status(503).json({ error: "Comando indisponivel no host Asterisk", detail: error.message });
  }
});

app.get("/api/pbx/recordings/:uniqueid/exists", requireAuth, async (req, res) => {
  const { calls, scope } = await reportDataForRequest(req);
  const call = calls.find((item) => item.uniqueId === req.params.uniqueid || item.id === req.params.uniqueid);
  if (!call) return res.status(404).json({ error: "Chamada nao encontrada" });
  res.json({
    exists: Boolean(call.recordingExists),
    playable: Boolean(call.recordingPlayable && scope.canListen),
    canListen: Boolean(scope.canListen),
    canDownload: Boolean(scope.canDownload)
  });
});

app.get("/api/pbx/recordings/:uniqueid/play", requireAuth, async (req, res) => {
  const { calls, scope } = await reportDataForRequest(req);
  const call = calls.find((item) => item.uniqueId === req.params.uniqueid || item.id === req.params.uniqueid);
  if (!call) return res.status(404).json({ error: "Chamada nao encontrada" });
  if (!scope.canListen) return res.status(403).json({ error: "Sem permissao para escutar gravacoes" });
  if (!call.recordingPath || !(await fs.pathExists(call.recordingPath))) return res.status(404).json({ error: "Gravacao nao encontrada" });
  const audioPath = await unifiedRecording(call.recordingPath, path.join(__dirname, "data", "recording-mixes"));
  await writeAuditEvent(req, call, "listen");
  res.type(path.extname(audioPath).toLowerCase() === ".mp3" ? "audio/mpeg" : "audio/wav");
  res.sendFile(audioPath);
});

app.get("/api/pbx/recordings/:uniqueid/download", requireAuth, async (req, res) => {
  const { calls, scope } = await reportDataForRequest(req);
  const call = calls.find((item) => item.uniqueId === req.params.uniqueid || item.id === req.params.uniqueid);
  if (!call) return res.status(404).json({ error: "Chamada nao encontrada" });
  if (!scope.canDownload) return res.status(403).json({ error: "Sem permissao para baixar gravacoes" });
  if (!call.recordingPath || !(await fs.pathExists(call.recordingPath))) return res.status(404).json({ error: "Gravacao nao encontrada" });
  const audioPath = await unifiedRecording(call.recordingPath, path.join(__dirname, "data", "recording-mixes"));
  await writeAuditEvent(req, call, "download");
  const downloadName = audioPath === call.recordingPath ? recordingDownloadName(call) : recordingDownloadName({ ...call, recordingPath: audioPath });
  res.download(audioPath, downloadName);
});

app.get("/api/pbx/reports/export/csv", requireAuth, async (req, res) => {
  const { calls } = await reportDataForRequest(req);
  const rows = callExportRows(sortReportCalls(calls, String(req.query.sortBy || "startedAt"), String(req.query.sortDir || "desc")));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="relatorios-pbx-${Date.now()}.csv"`);
  res.send(`\ufeff${rowsToCsv(rows)}`);
});

app.get("/api/pbx/reports/export/xlsx", requireAuth, async (req, res) => {
  const { calls } = await reportDataForRequest(req);
  const rows = callExportRows(sortReportCalls(calls, String(req.query.sortBy || "startedAt"), String(req.query.sortDir || "desc")));
  res.setHeader("Content-Type", "application/vnd.ms-excel; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="relatorios-pbx-${Date.now()}.xls"`);
  res.send(rowsToExcelXml(rows));
});

app.get("/api/pbx/reports/export/pdf", requireAuth, async (req, res) => {
  const { config, filters, calls } = await reportDataForRequest(req);
  const dashboard = buildDashboard(calls);
  const sortedCalls = sortReportCalls(calls, String(req.query.sortBy || "startedAt"), String(req.query.sortDir || "desc"));
  const pdf = await buildReportPdf({
    calls: sortedCalls,
    dashboard,
    companyName: config.company?.name || "PBX Empresarial",
    filters,
    requestedBy: req.session.user?.username || "Usuario",
    roleLabel: userRole(req.session.user) === "admin" ? "Administrador" : "Usuario"
  });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="relatorios-pbx-${Date.now()}.pdf"`);
  res.send(pdf);
});

app.get("/api/reports", requireAuth, async (req, res) => {
  const config = await getConfig();
  const scope = userReportScope(req, config);
  res.json({ calls: applyReportScope(await readReports(config), scope) });
});

app.get("/api/inbound-calls", requireAuth, async (req, res) => {
  const config = await getConfig();
  res.json(await readInboundCallLogs(config, userReportScope(req, config)));
});

app.get("/api/pbx-status", requireAuth, async (req, res) => {
  const config = await getConfig();
  const status = await readPbxStatus(config);
  const scoped = pbxStatusForScope(status, config, userReportScope(req, config));
  const intervene = userCanInterveneLiveCalls(req);
  const availableTargets = intervene ? scoped.extensions.filter(e => e.captureReady && userCanMonitorExtension(req, config, e.number))
    .map(({ number, name }) => ({ number, name })) : [];
  // Both pause grants are global and independent of call-listening scope.
  const pauseScope = userCanManagePauses(req) || userCanReleaseExpiredPauses(req) ? scoped.extensions : [];
  res.json({ ...scoped, serverTime: Date.now(),
    pauseTargets: userCanManagePauses(req) ? pauseScope.filter(e => e.captureReady).map(e => String(e.number)) : [],
    resumeTargets: Object.fromEntries(pauseScope.filter(e => e.paused && e.pauseId && userCanResumePause(req, e.pauseExpired)).map(e => [e.number, e.pauseId])),
    captureQueues: intervene ? config.queues.filter((q) => captureQueueAllowed(req, config, q)).map((q) => q.id) : [],
    captureTargets: availableTargets
  });
});

app.get("/api/registration-logs", requireAuth, requireAdmin, async (_req, res) => {
  res.json({ logs: await readRegistrationLogs() });
});

app.get("/api/outbound-diagnostics", requireAuth, requireAdmin, async (req, res) => {
  const config = await getConfig();
  const extensionNumber = String(req.query.ext || config.extensions?.[0]?.number || "201");
  const rawNumber = String(req.query.number || "");
  res.json(await readOutboundDiagnostics(config, extensionNumber, rawNumber));
});

app.get("/api/generated/:file", requireAuth, requireAdmin, async (req, res) => {
  const file = path.basename(req.params.file);
  const filePath = path.join(generatedDir, file);
  if (!(await fs.pathExists(filePath))) return res.status(404).json({ error: "Arquivo nao encontrado" });
  res.type("text/plain").send(await fs.readFile(filePath, "utf8"));
});

app.get("/api/ivr-audios", requireAuth, requireAdmin, async (_req, res) => {
  res.json({ audios: await listIvrAudios() });
});

app.get("/api/ivr-audios/file/:file", requireAuth, requireAdmin, async (req, res) => {
  const file = path.basename(req.params.file);
  const filePath = path.join(ivrAudioDir, file);
  if (!(await fs.pathExists(filePath))) return res.status(404).json({ error: "Audio nao encontrado" });
  res.sendFile(filePath);
});

app.delete("/api/ivr-audios/:file", requireAuth, requireAdmin, async (req, res) => {
  const file = path.basename(req.params.file || "");
  const extension = path.extname(file).toLowerCase();
  if (!file || !playbackAudioExtensions.has(extension)) return res.status(400).json({ error: "Audio invalido." });

  const filePath = path.join(ivrAudioDir, file);
  if (!(await fs.pathExists(filePath))) return res.status(404).json({ error: "Audio nao encontrado" });

  const playback = playbackNameFromFilename(file);
  const { saved, clearedReferences } = await withConfigMutationLock(async () => {
    const config = await getConfig();
    if (config.roster?.audio === playback) throw Object.assign(new Error("Troque primeiro o áudio usado em Escalas."), {status:409, expose:true});
    const references = clearDeletedIvrAudioReferences(config, playback);
    await fs.remove(filePath);
    const next = references ? await saveConfig(config) : config;
    if (references) await generateAsteriskConfigs(next);
    return { saved: next, clearedReferences: references };
  });

  await writeSystemAuditEvent(req, "ivr-audio-delete", {
    label: "Excluiu audio da URA",
    summary: `Audio ${file} removido`,
    file,
    playback,
    clearedReferences,
    before: { file, playback, references: clearedReferences },
    after: { deleted: true, file, playback }
  });

  res.json({
    ok: true,
    file,
    playback,
    clearedReferences,
    config: withConfigRevision(saved),
    audios: await listIvrAudios(),
    message: clearedReferences
      ? "Audio excluido e referencias removidas. Clique em Salvar e aplicar para atualizar o Asterisk."
      : "Audio excluido."
  });
});

app.post("/api/ivr-audios", requireAuth, requireAdmin, upload.single("audio"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Envie um arquivo de audio." });
  const extension = path.extname(req.file.filename || "").toLowerCase();
  if (!playbackAudioExtensions.has(extension)) {
    await fs.remove(req.file.path);
    return res.status(400).json({ error: "Formato invalido. Use wav, gsm, ulaw, alaw, sln16 ou mp3." });
  }
  res.json({
    ok: true,
    audio: {
      file: req.file.filename,
      label: req.file.filename,
      playback: playbackNameFromFilename(req.file.filename),
      url: `/api/ivr-audios/file/${encodeURIComponent(req.file.filename)}`
    },
    audios: await listIvrAudios(),
    message: "Audio enviado. Clique em Salvar e aplicar para copiar para o Asterisk."
  });
});

const readBillingQr = require("./src/billing-whatsapp-qr").billingQrReader(() => billingDialer.settings());
app.get("/api/trunks/whatsapp-cobranca/qr", requireAuth, requireAdmin, async (req, res) => {
  res.set({"Cache-Control":"private, no-store","Content-Security-Policy":"default-src 'none'; sandbox","X-Content-Type-Options":"nosniff"});
  if(!billingDialer) return res.sendStatus(404);
  try {
    const svg = await readBillingQr();
    if (!svg) return res.status(204).end();
    res.type("image/svg+xml").send(svg);
  } catch { res.status(503).json({error:"O WhatsApp da Cobrança não disponibilizou um código agora."}); }
});
app.get("/api/trunks/registrations", requireAuth, requireAdmin, async (_req, res) => {
  const config = await getConfig();
  const registrations = parseRegistrationsOutput(await runAsteriskRead("registrations"));
  await Promise.all(whatsappGateways.map(gateway => gateway.status()));
  res.json({ whatsapps: visibleWhatsAppTrunks(), whatsapp: whatsappTrunk(whatsappDialer.cachedStatus), states: trunkRegistrationStates(config, registrations), checkedAt: new Date().toISOString() });
});

app.put('/api/crm-manual-route', requireAuth, requireAdmin, async (req, res) => {
  const route = req.body?.route;
  if (route !== 'sip' && !crmWhatsAppAllowed(route, billingRoute))
    return res.status(400).json({error:'Selecione uma saída permitida para o Uai Campanhas. O WhatsApp da Cobrança é exclusivo do Discador do PBX.'});
  if (route !== 'sip' && !matchesWhatsAppTrunk({trunkIds:[route]}, await whatsappDialer.status(true)))
    return res.status(400).json({error:'Selecione a linha normal ou uma conta de WhatsApp conectada.'});
  const before = await readCrmRoute();
  const temp = crmRouteFile + '.' + crypto.randomUUID();
  await fs.writeJson(temp, {route}, {mode:0o600});
  await fs.rename(temp, crmRouteFile);
  await writeSystemAuditEvent(req, 'crm-manual-route', {label:'Alterou a saída do botão Discar do Campanhas', before:{route:before}, after:{route}});
  res.json({route});
});

app.get("/api/dialer/mailings",requireAuth,requireAdmin,async (_req,res)=>{
  res.json({mailings:await crmDialer.request("mailings")});
});

app.get("/api/dialer/campaigns", requireAuth, requireAdmin, async (req, res) => {
  const [config, campaigns, audios] = await Promise.all([getConfig(), readDialerCampaigns(), listIvrAudios()]);
  // Registration health must not hold up the campaign list.
  void dialerTrunkHealth(config).catch(() => {});
  void Promise.all(whatsappGateways.map(gateway => gateway.status())).catch(() => {});
  res.json({
    campaigns: campaigns.map(publicDialerCampaign),
    destinations: dialerDestinationOptions(config),
    trunks: [...configTrunks(config), ...visibleWhatsAppTrunks()],
    trunkHealth: dialerTrunkHealthCache.values || {},
    audios: hasMenuAccess(req, "ivrAudios") ? audios : audios.map(({ file, label, playback }) => ({ file, label, playback })),
    crmManualTrunks: crmWhatsAppChoices(visibleWhatsAppTrunks(), billingRoute),
    crmManualRoute: await readCrmRoute(),
    whatsapp: whatsappDialer.cachedStatus
  });
});

app.get("/api/dialer/campaigns/:id/report", requireAuth, requireAdmin, async (req, res) => {
  const campaign = (await readDialerCampaigns()).find((item) => item.id === req.params.id);
  if (!campaign) return res.status(404).json({ error: "Campanha nao encontrada." });
  res.json(dialerCampaignReport(campaign));
});

app.get("/api/dialer/campaigns/:id/report.csv", requireAuth, requireAdmin, async (req, res) => {
  const campaign = (await readDialerCampaigns()).find((item) => item.id === req.params.id);
  if (!campaign) return res.status(404).json({ error: "Campanha nao encontrada." });
  const columns = ["Numero", "Status", "Tentativas", "Motivo", "Tronco", "Ultima tentativa"];
  const rows = (campaign.numbers || []).map((lead) => [lead.number, dialerLeadStatusLabel(lead.status, campaign.transport, lead.attemptMode || answerFlow.mode(campaign)), lead.attempts, dialerLeadReasonLabel(lead, campaign.transport, lead.attemptMode || answerFlow.mode(campaign)), lead.trunkId, lead.lastAttemptAt]);
  const csv = [columns, ...rows].map((row) => row.map(csvEscape).join(";")).join("\r\n");
  res.set("Content-Type", "text/csv; charset=utf-8");
  res.set("Content-Disposition", `attachment; filename="campanha-${campaign.id}.csv"`);
  res.send(`\uFEFF${csv}`);
});

app.post("/api/dialer/campaigns", requireAuth, requireAdmin, async (req, res) => {
  const config = await getConfig();
  const audios = await listIvrAudios();
  const id = safeDialerText(req.body?.id || "", 50);
  let savedCampaign = null;
  let previousCampaign = null;
  const mailingId=String(req.body?.crmMailingId || "");
  if(mailingId && !crmDialer.uuid.test(mailingId)) throw new Error("Lista de contatos inválida.");
  const mailing=mailingId && !id ? await crmDialer.request("mailings/"+mailingId) : null;
  if(mailing && !mailing.contacts.length) throw new Error("Esta lista não tem contatos pendentes com telefone disponível.");

  await updateDialerCampaigns(async (campaigns) => {
    const previous = id ? campaigns.find((item) => item.id === id) : null;
    previousCampaign = previous || null;
    if (previous && previous.status === "running") {
      const error = new Error("Pause a campanha e aguarde as chamadas em andamento antes de editar.");
      error.status = 409;
      throw error;
    }
    if(id && !previous) throw new Error("Campanha não encontrada.");
    if(previous && mailingId && previous.crmMailingId!==mailingId) throw new Error("Crie uma nova campanha para escolher outra lista.");
    const numbers=mailing ? mailing.contacts.map(l=>l.phone) : previous?.crmMailingId ? previous.numbers.map(l=>l.number) : req.body.numbers;
    const campaign = normalizeDialerCampaign({...req.body,numbers}, previous, config);
    if (previous?.numbers?.some(l => l.status === "queued")) {
      // Only change the limit while existing calls finish. Keep their exact attempt records.
      const baseline = normalizeDialerCampaign({},previous,config);
      const sameSettings = Object.keys(campaign).every(k => {
        if (["maxConcurrent","numbers","updatedAt"].includes(k)) return true;
        return JSON.stringify(campaign[k]) === JSON.stringify(baseline[k]);
      }) && JSON.stringify(campaign.numbers.map(l=>l.number)) === JSON.stringify(previous.numbers.map(l=>l.number));
      if (previous.status !== "paused" || !sameSettings) throw Object.assign(new Error("Aguarde as chamadas em andamento para alterar outros campos da campanha."), {status:409});
      savedCampaign = {...previous,maxConcurrent:campaign.maxConcurrent,updatedAt:campaign.updatedAt};
      return campaigns.map(item => item.id === previous.id ? savedCampaign : item);
    }
    if(mailing) {
      campaign.crmMailingId=mailingId;
      campaign.crmMailingName=mailing.name;
      const leadIds=new Map(mailing.contacts.map(l=>[l.phone,l.lead_id]));
      for(const lead of campaign.numbers) lead.crmLeadId=leadIds.get(lead.number);
    }
    if (answerFlow.needsAudio(campaign) && campaign.audio && !audios.some((audio) => audio.playback === campaign.audio)) throw new Error("Selecione um audio valido para a campanha.");
    if (campaign.fallbackQueue === campaign.destination) campaign.fallbackQueue = "";
    if (campaign.fallbackQueue && !dialerDestinationExists(config, "queue", campaign.fallbackQueue)) throw new Error("Selecione uma segunda fila válida.");
    if (answerFlow.sendsToAgent(campaign) && !dialerDestinationExists(config, campaign.destinationType, campaign.destination)) throw new Error("Selecione uma fila ou ramal valido para receber os atendimentos.");
    if (campaign.transport !== "whatsapp" && !campaign.trunkIds.length) throw new Error("Selecione pelo menos um tronco ativo para a campanha.");
    if (campaign.transport === "whatsapp" && !matchesWhatsAppTrunk(campaign, await gatewayForRoute(campaign.trunkIds?.[0]).status(true))) throw Object.assign(new Error("Selecione o tronco da conta de WhatsApp conectada."), { status: 409 });
    if (campaign.transport === "whatsapp") campaign.numbers.forEach((lead) => whatsappNumber(lead.number));
    if (!campaign.numbers.length) throw new Error("Adicione pelo menos um numero para discar.");
    savedCampaign = campaign;
    return previous ? campaigns.map((item) => (item.id === previous.id ? campaign : item)) : [campaign, ...campaigns];
  });

  await writeSystemAuditEvent(req, previousCampaign ? "dialer-campaign-update" : "dialer-campaign-create", {
    label: previousCampaign ? "Atualizou campanha do discador" : "Criou campanha do discador",
    summary: `${savedCampaign.name}: ${(savedCampaign.numbers || []).length} numero(s)`,
    before: dialerAuditSnapshot(previousCampaign),
    after: dialerAuditSnapshot(savedCampaign)
  });

  res.json({ campaign: publicDialerCampaign(savedCampaign), campaigns: (await readDialerCampaigns()).map(publicDialerCampaign) });
});

app.post("/api/dialer/campaigns/:id/start", requireAuth, requireAdmin, async (req, res) => {
  const config = await getConfig();
  const audios = await listIvrAudios();
  const selected = (await readDialerCampaigns()).find((item) => item.id === req.params.id);
  const health = selected?.transport === "whatsapp" ? {} : await dialerTrunkHealth(config);
  if (selected?.transport === "whatsapp" && !matchesWhatsAppTrunk(selected, await gatewayForRoute(selected.trunkIds?.[0]).status(true))) throw Object.assign(new Error("Confira a conexão e selecione o tronco do WhatsApp vinculado antes de iniciar."), { status: 409 });
  let campaign = null;
  await updateDialerCampaigns(async (campaigns) =>
    campaigns.map((item) => {
      if (item.id !== req.params.id) return item;
      if (answerFlow.needsAudio(item) && (!item.audio || !audios.some((audio) => audio.playback === item.audio))) throw new Error("Audio da campanha nao encontrado.");
      if (answerFlow.sendsToAgent(item) && !dialerDestinationExists(config, item.destinationType, item.destination)) throw new Error("Destino da campanha nao encontrado.");
      if (item.transport !== "whatsapp" && !(item.trunkIds || []).some((id) => configTrunks(config).some((trunk) => trunk.id === id))) throw new Error("Nenhum tronco ativo selecionado para esta campanha.");
      if (item.transport !== "whatsapp" && !(item.trunkIds || []).some((id) => health[id] === "registered")) throw new Error("Nenhum tronco selecionado esta registrado. Verifique os troncos antes de iniciar.");
      campaign = { ...item, status: "running", nextDialAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      return campaign;
    })
  );
  if (!campaign) return res.status(404).json({ error: "Campanha nao encontrada." });
  await writeSystemAuditEvent(req, "dialer-campaign-start", {
    label: "Iniciou campanha do discador",
    summary: campaign.name,
    after: dialerAuditSnapshot(campaign)
  });
  res.json({ campaign: publicDialerCampaign(campaign), campaigns: (await readDialerCampaigns()).map(publicDialerCampaign) });
});

app.post("/api/dialer/campaigns/:id/pause", requireAuth, requireAdmin, async (req, res) => {
  let campaign = null;
  await updateDialerCampaigns(async (campaigns) =>
    campaigns.map((item) => {
      if (item.id !== req.params.id) return item;
      campaign = { ...item, status: "paused", updatedAt: new Date().toISOString() };
      return campaign;
    })
  );
  if (!campaign) return res.status(404).json({ error: "Campanha nao encontrada." });
  await writeSystemAuditEvent(req, "dialer-campaign-pause", {
    label: "Pausou campanha do discador",
    summary: campaign.name,
    after: dialerAuditSnapshot(campaign)
  });
  res.json({ campaign: publicDialerCampaign(campaign), campaigns: (await readDialerCampaigns()).map(publicDialerCampaign) });
});

app.post("/api/dialer/campaigns/:id/retry", requireAuth, requireAdmin, async (req, res) => {
  const config = await getConfig();
  const campaigns = await updateDialerCampaigns(async (all) => {
    const source = all.find((c) => c.id === req.params.id);
    if (!source) throw Object.assign(new Error("Campanha não encontrada."), { status: 404 });
    if (source.status === "running" || source.numbers.some((l) => l.status === "queued")) {
      throw Object.assign(new Error("Pause a campanha e aguarde as ligações terminarem."), { status: 409 });
    }
    const retry = source.numbers.filter((l) => ["busy","failed","no_answer"].includes(l.status) && !isRecentUnconfirmedDialerLead(l));
    if (!retry.length) throw Object.assign(new Error("Nenhum contato sem sucesso disponível para nova tentativa."), { status: 409 });
    const key = source.id + ":" + crypto.createHash("sha256").update(JSON.stringify(retry.map((l) => [l.number,l.attemptId,l.lastAttemptAt]))).digest("hex");
    if (all.some((c) => c.retrySource === key)) return all;
    const draft = normalizeDialerCampaign({ ...source, id: dialerId(), name: "Nova tentativa · " + source.name, numbers: retry.map((l) => l.number) }, null, config);
    draft.crmMailingId=source.crmMailingId || "";
    draft.crmMailingName=source.crmMailingName || "";
    const leadIds=new Map(retry.map(l=>[l.number,l.crmLeadId]));
    for(const lead of draft.numbers) lead.crmLeadId=leadIds.get(lead.number) || "";
    return [...all, { ...draft, retrySource: key }];
  });
  res.json({ campaigns: campaigns.map(publicDialerCampaign) });
});

app.post("/api/dialer/campaigns/:id/reset", requireAuth, requireAdmin, async (req, res) => {
  let campaign = null;
  await updateDialerCampaigns(async (campaigns) =>
    campaigns.map((item) => {
      if (item.id !== req.params.id) return item;
      if ((item.numbers || []).some((lead) => lead.status === "queued")) {
        const error = new Error("Aguarde as chamadas em andamento terminarem antes de reiniciar a lista.");
        error.status = 409;
        throw error;
      }
      campaign = {
        ...item,
        status: "draft",
        nextDialAt: "",
        updatedAt: new Date().toISOString(),
        numbers: (item.numbers || []).map((lead) => ({ ...lead, agentExtension:"", status: "pending", attempts: 0, lastAttemptAt: "", lastResult: "", trunkId: "", attemptId: "", callFile: "", nextAttemptAt: "", completedAt: "" }))
      };
      return campaign;
    })
  );
  if (!campaign) return res.status(404).json({ error: "Campanha nao encontrada." });
  await writeSystemAuditEvent(req, "dialer-campaign-reset", {
    label: "Reiniciou lista do discador",
    summary: campaign.name,
    after: dialerAuditSnapshot(campaign)
  });
  res.json({ campaign: publicDialerCampaign(campaign), campaigns: (await readDialerCampaigns()).map(publicDialerCampaign) });
});

app.delete("/api/dialer/campaigns/:id", requireAuth, requireAdmin, async (req, res) => {
  let removed = null;
  await updateDialerCampaigns(async (campaigns) => {
    removed = campaigns.find((item) => item.id === req.params.id) || null;
    if (removed && (removed.numbers || []).some((lead) => lead.status === "queued")) {
      const error = new Error("Pause a campanha e aguarde as chamadas em andamento antes de excluir.");
      error.status = 409;
      throw error;
    }
    return campaigns.filter((item) => item.id !== req.params.id);
  });
  if (!removed) return res.status(404).json({ error: "Campanha nao encontrada." });
  await writeSystemAuditEvent(req, "dialer-campaign-delete", {
    label: "Excluiu campanha do discador",
    summary: removed.name,
    before: dialerAuditSnapshot(removed),
    after: { deleted: true, id: removed.id }
  });
  res.json({ ok: true, campaigns: (await readDialerCampaigns()).map(publicDialerCampaign) });
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Rota de API nao encontrada." });
});

app.get(Array.from(spaRoutes), (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.use((_req, res) => {
  res.status(404).json({ error: "Pagina nao encontrada." });
});

app.use((error, req, res, _next) => {
  console.error(`[http] ${req.method} ${req.originalUrl}:`, error);
  if (res.headersSent) return;
  const status = Number(error.status || error.statusCode) || 500;
  res.status(status).json({
    error: status >= 500 && !error.expose ? "Falha interna ao processar a solicitacao" : error.message,
    ...(Array.isArray(error.conflicts) ? { conflicts: error.conflicts } : {}),
    ...(process.env.NODE_ENV === "development" ? { detail: error.message } : {})
  });
});

async function startServer() {
  await ensureStore();
  const config = await getConfig();
  await generateAsteriskConfigs(config);
  await syncStoredQueuePauses();
  if (process.env.PBX_MIGRATION_TEST !== "true") {
    startDialerEngine(); startCrmDelivery();
    idleReport.start(async () => readPbxStatus(await getConfig()));
  }
  if (process.env.PBX_MIGRATION_TEST !== "true") startMaintenanceJobs();
  return app.listen(port, host, () => {
    console.log(`PBX SIP Admin rodando em http://${host}:${port}`);
  });
}

if (require.main === module) {
  startServer().then(server => {
    process.once("SIGTERM", () => {
      const timer=setTimeout(()=>process.exit(1),9000);timer.unref();
      server.close(async()=>{await auditTrail.flushRequestAudit();process.exit(0);});
    });
  }).catch((error) => {
    console.error("Falha ao iniciar PBX SIP Admin:", error);
    process.exit(1);
  });
}

module.exports = {
  app,
  startServer,
  _test: {
    extensionStatusFromPbx,
    parseChannelOutput,
    activeChannelExtensionCandidates,
    channelsOwnedByExtension,
    activeChannelForMonitor,
    activeChannelsForMonitor,
    compactExtensionCall,
    hasMenuAccess,
    canEditConfigSections,
    attachCallProtocolEvents,
    protocolMatchScore,
    collapseReportCallLegs,
    spyEndpointForMonitor,
    configForUser,
    configRevision,
    configSectionRevisions,
    mergeConfigSections,
    assertSectionRevisions,
    requireAdmin,
    requireSupervisor,
    applyReportFilters,
    csvEscape,
    inferReportExtension,
    inferQueue,
    inferReportType,
    parseReportFilters,
    buildDashboard,
    reportQueueSummary,
    attachRecordingState,
    sortReportCalls,
    configForStaffReport,
    pbxStatusForScope,
    trunkRegistrationStates,
    configTrunks,
    normalizeDialerTrunkIds,
    previewOutboundDial,
    recordingDownloadName,
    sanitizeAuditValue,
    userCanInterveneLiveCalls,
    userCanListenLiveCalls,
    userCanManagePauses,
    userCanReleaseExpiredPauses,
    userCanResumePause,
    canManageAccount,
    captureQueueAllowed,
    pauseExpired,
    userCanMonitorExtension,
    userReportScope,
    ownedChannelForRequest,
    userRole,
    dialerAttemptId,
    dialerAuditSnapshot,
    applyLateDialerResults,
    isRecentUnconfirmedDialerLead,
    dialerCampaignReport,
    dialerLeadStatusLabel,
    dialerLeadReasonLabel,
    dialerCallFileContent,
    dialerResultFromReport,
    dialerStats,
    publicDialerCampaign,
    finishDialerLead,
    normalizeDialerNumbers,
    normalizeDialerCampaign,
    parseDialerArchiveStatus,
    reportMatchesDialerAttempt,
    dialerReportForAttempt,
    recentReportCalls,
    mapDbCdrRow,
    normalizeReportTrunk,
    buildChartData,
    parseIvrOutcome,
    spaRoutes
  }
};
