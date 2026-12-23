const state = {
  extension: null,
  serverUrl: "",
  audioDevicesReady: false,
  portal: null,
  ua: null,
  registerer: null,
  registrationStatus: "offline",
  softphoneStarting: null,
  sipGeneration: 0,
  stoppingSoftphone: false,
  updateInstalling: false,
  session: null,
  incoming: false,
  autoAnswerNext: false,
  callPending: false,
  endingCall: false,
  protocolPending: false,
  currentNumber: "",
  currentDirection: "saida",
  currentProtocol: "",
  callStatus: "",
  callStartedAt: null
};

const settingsBtn = document.querySelector("#settingsBtn");
const settingsPanel = document.querySelector("#settingsPanel");
const closeSettingsBtn = document.querySelector("#closeSettingsBtn");
const loginView = document.querySelector("#loginView");
const phoneView = document.querySelector("#phoneView");
const loginForm = document.querySelector("#loginForm");
const extensionInput = document.querySelector("#extensionInput");
const passwordInput = document.querySelector("#passwordInput");
const loginBtn = document.querySelector("#loginBtn");
const loginTestRingBtn = document.querySelector("#loginTestRingBtn");
const loginMessage = document.querySelector("#loginMessage");
const logoutBtn = document.querySelector("#logoutBtn");
const extensionLabel = document.querySelector("#extensionLabel");
const registrationBadge = document.querySelector("#registrationBadge");
const numberInput = document.querySelector("#numberInput");
const activeCallPanel = document.querySelector("#activeCallPanel");
const activeCallKind = document.querySelector("#activeCallKind");
const activeCallNumber = document.querySelector("#activeCallNumber");
const activeCallStatus = document.querySelector("#activeCallStatus");
const activeCallDuration = document.querySelector("#activeCallDuration");
const activeCallExtension = document.querySelector("#activeCallExtension");
const activeCallProtocol = document.querySelector("#activeCallProtocol");
const activeAnswerBtn = document.querySelector("#activeAnswerBtn");
const activeSpeakerBtn = document.querySelector("#activeSpeakerBtn");
const activeMuteBtn = document.querySelector("#activeMuteBtn");
const activeHangupBtn = document.querySelector("#activeHangupBtn");
const callBtn = document.querySelector("#callBtn");
const clearBtn = document.querySelector("#clearBtn");
const callMessage = document.querySelector("#callMessage");
const pauseBtn = document.querySelector("#pauseBtn");
const transferBtn = document.querySelector("#transferBtn");
const historyBtn = document.querySelector("#historyBtn");
const transferPanel = document.querySelector("#transferPanel");
const transferTargetInput = document.querySelector("#transferTargetInput");
const confirmTransferBtn = document.querySelector("#confirmTransferBtn");
const completeTransferBtn = document.querySelector("#completeTransferBtn");
const cancelTransferBtn = document.querySelector("#cancelTransferBtn");
const transferStatus = document.querySelector("#transferStatus");
const assistedTransfer = window.AssistedTransfer.create({
  SIP: window.SIP,
  getSession: () => state.session,
  getAgent: () => state.ua,
  getMuted: () => micMuted,
  getDomain: () => state.portal?.sip?.domain || SIP.UserAgent.makeURI(state.portal?.sip?.uri)?.host,
  constraints: () => ({ audio: audioConstraints(), video: false }),
  audio: attachRemoteAudio,
  report: error => setError(error, "Não foi possível voltar ao cliente. Tente novamente."),
  changed: ({ phase, target, busy }) => {
    const active = phase !== "idle";
    transferTargetInput.disabled = active;
    confirmTransferBtn.disabled = busy || active;
    completeTransferBtn.classList.toggle("hidden", !active);
    completeTransferBtn.disabled = busy || phase !== "consulting";
    cancelTransferBtn.classList.toggle("hidden", !active);
    cancelTransferBtn.disabled = busy;
    transferStatus.textContent = ({ holding: "Colocando cliente em espera…", calling: `Chamando ${target}. Cliente em espera.`, consulting: `Conversando com ${target}. Cliente em espera.`, completing: "Concluindo transferência…", returning: "Voltando ao cliente…", held: "Cliente em espera. Clique em Voltar ao cliente." })[phase] || "";
    if (active) transferPanel.classList.remove("hidden");
  }
});
const pauseReasonPanel = document.querySelector("#pauseReasonPanel");
const cancelPauseReasonBtn = document.querySelector("#cancelPauseReasonBtn");
const volumeSlider = document.querySelector("#volumeSlider");
const muteSpeakerBtn = document.querySelector("#muteSpeakerBtn");
const muteMicBtn = document.querySelector("#muteMicBtn");
const historyPanel = document.querySelector("#historyPanel");
const refreshHistoryBtn = document.querySelector("#refreshHistoryBtn");
const historyList = document.querySelector("#historyList");
const pauseOverlay = document.querySelector("#pauseOverlay");
const pauseOverlayReason = document.querySelector("#pauseOverlayReason");
const pauseOverlayTime = document.querySelector("#pauseOverlayTime");
const resumeOverlayBtn = document.querySelector("#resumeOverlayBtn");
const ringDeviceSelect = document.querySelector("#ringDeviceSelect");
const callDeviceSelect = document.querySelector("#callDeviceSelect");
const micDeviceSelect = document.querySelector("#micDeviceSelect");
const refreshDevicesBtn = document.querySelector("#refreshDevicesBtn");
const testRingBtn = document.querySelector("#testRingBtn");
const testRingbackBtn = document.querySelector("#testRingbackBtn");
const remoteAudio = document.querySelector("#remoteAudio");
const callProtocols = CallControl.protocolTracker({
  request: payload => window.pbxAPI.protocol(payload),
  createId: () => crypto.randomUUID(),
  retry: () => Boolean(state.portal?.features?.protocolIdempotency),
  apply(protocol) { state.currentProtocol = protocol; state.protocolPending = false; renderActiveCallPanel(); },
  failed(error) { state.protocolPending = false; sipLog(`protocol unavailable: ${error.message || "unknown"}`); renderActiveCallPanel(); }
});

let paused = false;
let speakerMuted = false;
let micMuted = false;
let pauseStartedAt = null;
let pauseReason = "Cafezinho";
let pauseTimer = null;
let callTimer = null;
let pendingCallTimeout = null;
let ringtoneAudio = null;
let ringingAudio = null;
let toneAssetUrls = null;
let toneAudioContext = null;
let toneTestToken = 0;
let activeTone = "";
const synthTones = new Map();
let statusInFlight = false;
let pauseInFlight = false;
let pauseRevision = 0;
let statusTimer = null;
let webRtcWarmup = null;

function warmWebRtc() {
  if (webRtcWarmup) return webRtcWarmup;
  webRtcWarmup = (async () => {
    const started = performance.now();
    const peer = new RTCPeerConnection({ iceServers: [] });
    try {
      peer.addTransceiver("audio", { direction: "sendrecv" });
      await peer.createOffer();
    } finally {
      peer.close();
    }
    sipLog(`media engine ready durationMs=${Math.round(performance.now() - started)}`);
  })().catch(error => {
    webRtcWarmup = null;
    sipLog(`media warmup unavailable: ${error.message || "unknown"}`);
  });
  return webRtcWarmup;
}

function sipLog(message) {
  window.pbxAPI.sipLog?.(String(message || "")).catch(() => null);
}

function isSipRegistered() {
  return Boolean(
    state.registerer
    && state.ua
    && window.SIP
    && state.registerer.state === SIP.RegistererState.Registered
    && state.ua.transport.state === SIP.TransportState.Connected
  );
}

function renderStatusBadge() {
  const display = PhoneState.displayStatus(state, paused);
  registrationBadge.textContent = display.label;
  for (const tone of ["connecting", "offline", "paused", "busy", "ringing"]) {
    registrationBadge.classList.toggle(`is-${tone}`, display.tone === tone);
  }
}

function setRegistrationStatus(nextStatus) {
  const status = ["online", "connecting", "offline"].includes(nextStatus) ? nextStatus : "offline";
  state.registrationStatus = status;
  connectionAlert.status(status, state.stoppingSoftphone ? null : state.extension?.number);
  renderStatusBadge();
  if (!state.session && !state.callPending) callBtn.disabled = status !== "online";
}

const sipRecovery = SipRecovery.create({
  enabled: () => Boolean(state.extension && !state.stoppingSoftphone),
  healthy: isSipRegistered,
  connect: connectSoftphone,
  status: setRegistrationStatus,
  log: sipLog
});

function scheduleSipReconnect(reason = "conexão indisponível") {
  sipRecovery.schedule(reason);
}

function assertSoftphoneAttemptActive() {
  if (state.stoppingSoftphone || !state.extension) throw new Error("Registro SIP cancelado");
}

function showLogin(message = "") {
  clearTimeout(statusTimer);
  statusTimer = null;
  setPaused(false);
  state.stoppingSoftphone = true;
  state.extension = null;
  sipRecovery.stop();
  setRegistrationStatus("offline");
  stopCallTimer();
  setActiveCallVisible(false);
  loginView.classList.remove("hidden");
  phoneView.classList.add("hidden");
  settingsPanel.classList.add("hidden");
  logoutBtn.classList.add("hidden");
  loginMessage.textContent = message;
  loginBtn.disabled = false;
  loginBtn.textContent = "Entrar no ramal";
  extensionInput.focus();
}

async function showPhone(extension) {
  connectionAlert.status("offline", null);
  state.extension = extension;
  state.stoppingSoftphone = false;
  setRegistrationStatus("connecting");
  loginView.classList.add("hidden");
  phoneView.classList.remove("hidden");
  logoutBtn.classList.remove("hidden");
  extensionLabel.textContent = `${extension.number || "Ramal"} ${extension.name || ""}`.trim();
  activeCallExtension.textContent = extension.number || "-";
  setMessage("", true);
  scheduleStatusRefresh(0);
  await startSoftphone().catch((error) => {
    setError(error, "Não foi possível conectar o telefone. Tente entrar novamente.");
  });
  numberInput.focus();
}

function callDurationLabel(startedAt, endedAt = Date.now()) {
  if (!startedAt) return "0s";
  const totalSeconds = Math.max(0, Math.round((endedAt - startedAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes ? `${minutes}m ${String(seconds).padStart(2, "0")}s` : `${seconds}s`;
}

function setActiveCallVisible(visible) {
  phoneView.classList.toggle("in-call", Boolean(visible));
  activeCallPanel.classList.toggle("hidden", !visible);
}

function startCallTimer() {
  if (!callTimer) callTimer = setInterval(renderActiveCallPanel, 1000);
}

function stopCallTimer() {
  if (callTimer) {
    clearInterval(callTimer);
    callTimer = null;
  }
}

function clearPendingCallTimeout() {
  if (pendingCallTimeout) {
    clearTimeout(pendingCallTimeout);
    pendingCallTimeout = null;
  }
}

function incomingContactLabel(contact, direction, number) {
  const phone = String(number || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "").replace(/^0(?=\d{10,11}$)/, "");
  if (direction !== "entrada" || !contact || contact.phone !== phone) return "";
  if (contact.shared) return "IXC · Telefone compartilhado por mais de um cliente";
  const cpf = String(contact.cpf || "").replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");
  return ["IXC", contact.name, cpf && "CPF " + cpf].filter(Boolean).join(" · ");
}

function renderActiveCallPanel() {
  renderStatusBadge();
  const active = Boolean(state.session || state.callPending);
  setActiveCallVisible(active);
  if (!active) return;

  const contact = document.querySelector("#incomingContact");
  contact.textContent = incomingContactLabel(state.ixcContact, state.currentDirection, state.currentNumber);
  contact.hidden = !contact.textContent;
  activeCallKind.textContent = state.currentDirection === "entrada" ? "Chamada de entrada" : "Chamada de saida";
  activeCallNumber.textContent = normalizeCallerNumber(state.currentNumber) || cleanNumber(numberInput.value) || "-";
  activeCallStatus.textContent = state.callStatus || (state.session ? "Em chamada" : "Conectando");
  activeCallDuration.textContent = state.callStartedAt ? callDurationLabel(state.callStartedAt) : "0s";
  activeCallExtension.textContent = state.extension?.number || "-";
  activeCallProtocol.textContent = state.currentProtocol || (state.protocolPending ? "Gerando…" : "-");
  activeAnswerBtn.classList.toggle("hidden", !(state.incoming && state.session));
  activeSpeakerBtn.classList.toggle("warn", speakerMuted);
  activeSpeakerBtn.textContent = speakerMuted ? "Som off" : "Som";
  activeMuteBtn.classList.toggle("warn", micMuted);
  activeMuteBtn.textContent = micMuted ? "Mic off" : "Mic";
}

function stopRingtone() {
  if (activeTone === "ringtone") activeTone = "";
  stopSynthTone("ringtone");
  window.pbxAPI.stopTone?.("ringtone").catch(() => null);
  if (!ringtoneAudio) return;
  ringtoneAudio.pause();
  ringtoneAudio.currentTime = 0;
}

function stopRingback() {
  if (activeTone === "ringing") activeTone = "";
  stopSynthTone("ringing");
  window.pbxAPI.stopTone?.("ringing").catch(() => null);
  if (!ringingAudio) return;
  ringingAudio.pause();
  ringingAudio.currentTime = 0;
}

async function prepareToneAudio(audio, sinkId = "") {
  if (!audio) return;
  audio.loop = true;
  audio.volume = Math.max(0.35, Number(volumeSlider.value || 85) / 100);
  if (typeof audio.setSinkId === "function") await audio.setSinkId(sinkId || "").catch(() => null);
}

function toneVolume() {
  return Math.max(0.35, Number(volumeSlider.value || 85) / 100);
}

async function ensureToneContext() {
  if (!toneAudioContext) {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error("AudioContext indisponivel");
    toneAudioContext = new AudioContextClass();
  }
  if (toneAudioContext.state === "suspended") await toneAudioContext.resume();
  return toneAudioContext;
}

async function startSynthTone(kind) {
  stopSynthTone(kind);
  const ctx = await ensureToneContext();
  const gain = ctx.createGain();
  const low = ctx.createOscillator();
  const high = ctx.createOscillator();
  low.type = kind === "ringing" ? "sine" : "square";
  high.type = kind === "ringing" ? "sine" : "triangle";
  low.frequency.value = kind === "ringing" ? 425 : 880;
  high.frequency.value = kind === "ringing" ? 425 : 660;
  low.connect(gain);
  high.connect(gain);
  gain.connect(ctx.destination);
  gain.gain.value = 0;
  low.start();
  high.start();

  const pulse = () => {
    const now = ctx.currentTime;
    gain.gain.cancelScheduledValues(now);
    if (kind === "ringtone") {
      gain.gain.setValueAtTime(Math.min(1, toneVolume() + 0.15), now);
      return;
    }
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(toneVolume(), now + 0.03);
    gain.gain.setValueAtTime(toneVolume(), now + 0.75);
    gain.gain.linearRampToValueAtTime(0, now + 0.85);
  };
  pulse();
  const interval = window.setInterval(pulse, kind === "ringing" ? 2500 : 1000);
  synthTones.set(kind, { gain, low, high, interval });
}

function stopSynthTone(kind) {
  const tone = synthTones.get(kind);
  if (!tone) return;
  synthTones.delete(kind);
  window.clearInterval(tone.interval);
  const now = toneAudioContext?.currentTime || 0;
  try {
    tone.gain.gain.cancelScheduledValues(now);
    tone.gain.gain.setValueAtTime(0, now);
    tone.low.stop(now + 0.02);
    tone.high.stop(now + 0.02);
  } catch (_) {
    // Oscillators can only be stopped once.
  }
  tone.low.disconnect();
  tone.high.disconnect();
  tone.gain.disconnect();
}

async function ensureTonePlayers() {
  if (!toneAssetUrls) {
    toneAssetUrls = {
      ringtone: await window.pbxAPI.assetUrl("uai-user-ringtone-mono-loud.wav").catch(() => "../assets/uai-user-ringtone-mono-loud.wav"),
      ringing: await window.pbxAPI.assetUrl("uai-audible-ringback.wav").catch(() => "../assets/uai-audible-ringback.wav")
    };
  }
  if (!ringtoneAudio) ringtoneAudio = new Audio(toneAssetUrls.ringtone);
  if (!ringingAudio) ringingAudio = new Audio(toneAssetUrls.ringing);
  const prefs = audioPrefs();
  await prepareToneAudio(ringtoneAudio, prefs.ring);
  await prepareToneAudio(ringingAudio, prefs.ring);
}

function playTone(audio, label) {
  if (!audio) return;
  audio.currentTime = 0;
  audio.play().catch((error) => {
    setError(error, "Não foi possível reproduzir o som. Confira o dispositivo de áudio selecionado.");
  });
}

function startNativeTone(kind, label) {
  if (activeTone === kind) return;
  activeTone = kind;
  window.pbxAPI.startTone?.(kind).catch((error) => {
    if (activeTone === kind) activeTone = "";
    setError(error, "Não foi possível reproduzir o som. Confira o dispositivo de áudio selecionado.");
  });
}

function startRingtone() {
  if (activeTone === "ringtone") return;
  stopRingtone();
  stopRingback();
  startNativeTone("ringtone", "toque");
}

function startRingback() {
  if (activeTone === "ringing") return;
  stopRingback();
  stopRingtone();
  startNativeTone("ringing", "retorno");
}

function testTone(kind) {
  toneTestToken += 1;
  const token = toneTestToken;
  const isRingback = kind === "ringing";
  [loginTestRingBtn, testRingBtn, testRingbackBtn].forEach((button) => {
    if (button) button.disabled = true;
  });
  if (isRingback) startRingback();
  else startRingtone();
  setMessage(isRingback ? "Teste de chamando tocando..." : "Teste de toque tocando...", true);
  setTimeout(() => {
    if (token !== toneTestToken) return;
    if (isRingback) stopRingback();
    else stopRingtone();
    [loginTestRingBtn, testRingBtn, testRingbackBtn].forEach((button) => {
      if (button) button.disabled = false;
    });
  }, 10000);
}

function audioPrefs() {
  return {
    ring: "",
    call: localStorage.getItem("uai:callDevice") || "",
    mic: localStorage.getItem("uai:micDevice") || ""
  };
}

function saveAudioPrefs() {
  localStorage.setItem("uai:ringDevice", ringDeviceSelect.value);
  localStorage.setItem("uai:callDevice", callDeviceSelect.value);
  localStorage.setItem("uai:micDevice", micDeviceSelect.value);
  applyAudioDevices();
  if (state.extension) setMessage("Dispositivos de audio salvos.", true);
}

function deviceOption(device, index) {
  const option = document.createElement("option");
  option.value = device.deviceId;
  option.textContent = device.label || `Dispositivo ${index + 1}`;
  return option;
}

function fillDeviceSelect(select, devices, selectedValue, fallbackLabel) {
  select.innerHTML = "";
  const defaultOption = document.createElement("option");
  defaultOption.value = "";
  defaultOption.textContent = fallbackLabel;
  select.append(defaultOption);
  devices.forEach((device, index) => select.append(deviceOption(device, index)));
  select.value = [...select.options].some((option) => option.value === selectedValue) ? selectedValue : "";
}

async function loadAudioDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    if (!state.audioDevicesReady && navigator.mediaDevices.getUserMedia) {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
      stream?.getTracks().forEach((track) => track.stop());
      state.audioDevicesReady = true;
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    const outputs = devices.filter((device) => device.kind === "audiooutput");
    const inputs = devices.filter((device) => device.kind === "audioinput");
    const prefs = audioPrefs();
    fillDeviceSelect(ringDeviceSelect, outputs, prefs.ring, "Padrao do Windows");
    fillDeviceSelect(callDeviceSelect, outputs, prefs.call, "Padrao do Windows");
    fillDeviceSelect(micDeviceSelect, inputs, prefs.mic, "Padrao do Windows");
  } catch (_error) {
    fillDeviceSelect(ringDeviceSelect, [], "", "Padrao do Windows");
    fillDeviceSelect(callDeviceSelect, [], "", "Padrao do Windows");
    fillDeviceSelect(micDeviceSelect, [], "", "Padrao do Windows");
  }
}

async function applyAudioDevices() {
  const prefs = audioPrefs();
  if (remoteAudio && typeof remoteAudio.setSinkId === "function") {
    await remoteAudio.setSinkId(prefs.call || "").catch(() => null);
  }
  remoteAudio.volume = speakerMuted ? 0 : Number(volumeSlider.value || 85) / 100;
  await ensureTonePlayers().catch(() => null);
}

function audioConstraints() {
  const mic = audioPrefs().mic;
  return mic ? { deviceId: { exact: mic } } : true;
}

function waitForSipLibrary(timeoutMs = 9000) {
  if (window.SIP) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (window.SIP) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Biblioteca SIP nao carregou"));
      }
    }, 100);
  });
}

function setCallSession(session) {
  if (session) { connectionAlert.suspend(); stopConnectionSound(); }
  state.callPending = false;
  state.session = session;
  state.callStatus = "Conectando";
  renderActiveCallPanel();
  startCallTimer();
  watchSipSession(session);
}

function attachRemoteAudio(session) {
  const stream = session?.sessionDescriptionHandler?.remoteMediaStream;
  if (!remoteAudio || !stream) return;
  if (remoteAudio.srcObject !== stream) {
    remoteAudio.srcObject = stream;
    stream.onaddtrack = () => {
      if (remoteAudio.srcObject !== stream) return;
      if (remoteAudio.readyState === 0) remoteAudio.srcObject = stream;
      remoteAudio.play().catch(error => sipLog("remote audio playback", error));
    };
  }
  applyAudioDevices();
  if (stream.active) remoteAudio.play().catch(error => sipLog("remote audio playback", error));
}

async function terminateSipSession(session) {
  if (!session) return;
  const action = PhoneState.terminationAction(session, SIP.SessionState);
  if (action) await session[action]();
}

function finishSipCall(message = "Chamada encerrada.") {
  micMuted = false;
  muteMicBtn.classList.remove("warn");
  muteMicBtn.textContent = "Mic";
  activeMuteBtn.classList.remove("warn");
  activeMuteBtn.textContent = "Mic";
  transferPanel.classList.add("hidden");
  transferTargetInput.value = "";
  callProtocols.clear();
  state.protocolPending = false;
  assistedTransfer.dispose().catch(error => sipLog("transfer cleanup", error));
  clearPendingCallTimeout();
  stopRingtone();
  stopRingback();
  state.session = null;
  state.incoming = false;
  state.autoAnswerNext = false;
  state.callPending = false;
  state.callStartedAt = null;
  state.callStatus = "";
  state.currentNumber = "";
  state.currentProtocol = "";
  stopCallTimer();
  renderActiveCallPanel();
  if (state.ua) setMessage(message, true);
  callBtn.textContent = "Ligar";
  callBtn.classList.remove("warn");
  callBtn.disabled = !isSipRegistered();
  remoteAudio.pause();
  remoteAudio.srcObject = null;
  transferBtn.disabled = true;
  setPaused(paused);
}

async function hangupCurrentCall(message = "Chamada encerrada.") {
  clearPendingCallTimeout();
  stopRingtone();
  stopRingback();
  const session = state.session;
  const wasPending = state.callPending;
  if (!session && !wasPending) return;
  if (state.endingCall) return;
  state.endingCall = true;
  state.autoAnswerNext = false;
  state.callStatus = "Encerrando";
  renderActiveCallPanel();

  try {
    const ended = session ? await finishSipOperation("terminate call", terminateSipSession(session), 1000) : false;
    if (!ended && ((!session && state.callPending) || (state.session === session && session?.state !== SIP.SessionState.Terminated))) {
      await finishSipOperation("hangup server fallback", window.pbxAPI.hangup?.({}), 3000);
    }
  } finally {
    if (state.session === session || (!session && !state.session)) finishSipCall(message);
    state.endingCall = false;
  }
}

function watchSipSession(session) {
  const sessionState = window.SIP?.SessionState || {};
  session.delegate = {
    ...(session.delegate || {}),
    onBye() {
      if (state.session !== session) return;
      stopRingtone();
      stopRingback();
      finishSipCall("Chamada encerrada pela outra ponta.");
    },
    onCancel() {
      if (state.session !== session) return;
      stopRingtone();
      stopRingback();
      finishSipCall("Chamada cancelada.");
    }
  };
  session.stateChange?.addListener?.((nextState) => {
    if (state.session !== session) return;
    if (nextState === sessionState.Establishing) {
      state.callStatus = "Chamando";
      setMessage("Chamando...", true);
      renderActiveCallPanel();
    }
    if (nextState === sessionState.Established) {
      stopRingtone();
      stopRingback();
      state.incoming = false;
      state.callStartedAt = Date.now();
      state.callStatus = "Em chamada";
      callBtn.textContent = "Encerrar";
      callBtn.classList.add("warn");
      setMessage("Chamada em andamento.", true);
      attachRemoteAudio(session);
      transferBtn.disabled = false;
      renderActiveCallPanel();
      startCallTimer();
    }
    if (nextState === sessionState.Terminated) {
      finishSipCall("Chamada encerrada.");
    }
  });
}

const acceptSipCall = CallControl.singleFlight(async session => {
  if (!session?.accept || state.session !== session) return;
  const started = performance.now();
  stopRingtone();
  stopRingback();
  state.incoming = false;
  state.callStatus = "Atendendo";
  renderActiveCallPanel();
  try {
    await session.accept({ sessionDescriptionHandlerOptions: { constraints: { audio: audioConstraints(), video: false } } });
    sipLog(`answer completed durationMs=${Math.round(performance.now() - started)}`);
  } catch (error) {
    if (state.session === session && session.state === SIP.SessionState.Initial) {
      state.incoming = true;
      state.callStatus = "Recebendo chamada";
      renderActiveCallPanel();
    }
    throw error;
  }
});

function answerSipCall(session) {
  if (!session) return Promise.resolve();
  return acceptSipCall(session);
}

async function loadPortal() {
  if (state.portal) return state.portal;
  const result = await window.pbxAPI.portal();
  state.portal = result.portal;
  return state.portal;
}

async function finishSipOperation(label, operation, timeoutMs = 3000) {
  let timer = null;
  try {
    const finished = await Promise.race([
      Promise.resolve(operation).then(() => true),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      })
    ]);
    if (!finished) sipLog(`${label} timed out after ${timeoutMs}ms`);
    return finished;
  } catch (error) {
    sipLog(`${label} failed error=${error.message || "unknown"}`);
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function disposeSipStack(unregister = false) {
  const registerer = state.registerer;
  const userAgent = state.ua;
  state.sipGeneration += 1;
  state.registerer = null;
  state.ua = null;
  if (unregister && registerer && registerer.state !== "Terminated") await finishSipOperation("unregister", registerer.unregister());
  if (userAgent) await finishSipOperation("userAgent.stop", userAgent.stop());
}

async function startSoftphone() {
  return sipRecovery.start();
}

async function connectSoftphone({ force, valid }) {
  if (state.softphoneStarting) return state.softphoneStarting;

  state.softphoneStarting = (async () => {
    if (!valid()) throw new Error("Registro SIP cancelado");
    if (state.ua && state.registerer) {
      const userAgent = state.ua;
      await SipRecovery.restoreTransport(userAgent, { force, valid });
      if (state.registerer.state === SIP.RegistererState.Terminated) {
        state.registerer = new SIP.Registerer(userAgent, { expires: 300 });
      }
      await SipRecovery.registerConfirmed(state.registerer, { valid });
      return;
    }
    setRegistrationStatus("connecting");
    sipLog(`registration starting extension=${state.extension?.number || "unknown"}`);
    if (state.ua || state.registerer) await disposeSipStack(false);
    assertSoftphoneAttemptActive();

    const portal = await loadPortal();
    await waitForSipLibrary();
    await warmWebRtc();
    if (!valid()) throw new Error("Registro SIP cancelado");
    assertSoftphoneAttemptActive();
    const sip = portal.sip;
    const userAgent = new SIP.UserAgent({
      uri: SIP.UserAgent.makeURI(sip.uri),
      authorizationUsername: sip.authorizationUsername,
      authorizationPassword: sip.password,
      displayName: sip.displayName,
      logConfiguration: false,
      logLevel: "error",
      reconnectionAttempts: 0,
      transportOptions: {
        server: sip.wsServer,
        connectionTimeout: 10,
        keepAliveInterval: 20,
        keepAliveDebounce: 10
      },
      sessionDescriptionHandlerFactoryOptions: {
        constraints: { audio: audioConstraints(), video: false },
        iceGatheringTimeout: Number(sip.iceGatheringTimeout) || 750,
        ...(Array.isArray(sip.iceServers) ? { peerConnectionConfiguration: { iceServers: sip.iceServers } } : {})
      }
    });

    const generation = state.sipGeneration + 1;
    state.sipGeneration = generation;
    userAgent.delegate = {
      onDisconnect(error) {
        if (generation === state.sipGeneration && !state.stoppingSoftphone) sipLog(`transport disconnected reason=${error?.message || "connection closed"}`);
      },
      async onInvite(invitation) {
        if (PhoneState.rejectInvitation({ paused: paused || pauseInFlight, busy: Boolean(state.session), stopping: state.endingCall || state.stoppingSoftphone || generation !== state.sipGeneration, callback: state.autoAnswerNext && state.callPending })) {
          await invitation.reject({ statusCode: 486 }).catch(() => null);
          return;
        }
        setCallSession(invitation);
        if (state.autoAnswerNext) {
          state.autoAnswerNext = false;
          setMessage("Conectando chamada...", true);
          await answerSipCall(invitation).catch((error) => setError(error, "Não foi possível atender a chamada. Tente novamente."));
          return;
        }
        state.currentDirection = "entrada";
        state.incoming = true;
        state.currentNumber = normalizeCallerNumber(invitation.remoteIdentity?.uri?.user || invitation.remoteIdentity?.displayName || "entrada");
        state.currentProtocol = "";
        state.callStatus = "Recebendo chamada";
        setMessage("Chamada recebida.", true);
        startRingtone();
        window.pbxAPI?.incomingCall?.({ number: state.currentNumber, extension: state.extension?.number || "" }).catch(() => null);
        renderActiveCallPanel();
        void assignCallProtocol("entrada", state.currentNumber);
      }
    };

    const registerer = new SIP.Registerer(userAgent, { expires: 300 });
    state.ua = userAgent;
    state.registerer = registerer;

    userAgent.transport.stateChange.addListener((nextState) => {
      if (generation !== state.sipGeneration || state.stoppingSoftphone) return;
      sipLog(`transport state=${nextState}`);
      if (nextState === SIP.TransportState.Connecting) setRegistrationStatus("connecting");
      if (nextState === SIP.TransportState.Disconnected) {
        setRegistrationStatus("offline");
        scheduleSipReconnect("websocket desconectado");
      }
    });

    registerer.stateChange.addListener((nextState) => {
      if (generation !== state.sipGeneration || state.stoppingSoftphone) return;
      sipLog(`registerer state=${nextState}`);
      if (nextState === SIP.RegistererState.Registered) {
        if (isSipRegistered()) setRegistrationStatus("online");
      } else if (nextState === SIP.RegistererState.Unregistered || nextState === SIP.RegistererState.Terminated) {
        setRegistrationStatus("offline");
        scheduleSipReconnect(`registro ${nextState}`);
      }
    });

    await SipRecovery.restoreTransport(userAgent, { force, valid });
    await SipRecovery.registerConfirmed(registerer, { valid });
    sipLog("registration confirmed");
  })().catch((error) => {
    if (valid() && /recusou o registro/i.test(error.message)) connectionAlert.alert("rejected",state.extension.number);
    throw error;
  }).finally(() => {
    state.softphoneStarting = null;
  });

  return state.softphoneStarting;
}

async function stopSoftphone() {
  stopConnectionSound();
  state.stoppingSoftphone = true;
  sipRecovery.stop();
  callProtocols.clear();
  state.protocolPending = false;
  await assistedTransfer.dispose();
  clearPendingCallTimeout();
  stopRingtone();
  stopRingback();
  await finishSipOperation("terminate on logout", terminateSipSession(state.session));
  state.session = null;
  await disposeSipStack(true);
  setRegistrationStatus("offline");
  state.portal = null;
  state.incoming = false;
  state.autoAnswerNext = false;
  state.callPending = false;
  state.callStatus = "";
  state.currentProtocol = "";
  stopCallTimer();
  renderActiveCallPanel();
}

async function assignCallProtocol(direction, number) {
  if (state.currentProtocol) return state.currentProtocol;
  state.protocolPending = true;
  renderActiveCallPanel();
  return callProtocols.start({ direction, number });
}

function setBusy(button, busy, label) {
  button.disabled = busy;
  if (label) button.textContent = label;
}

function cleanNumber(value) {
  return String(value || "").replace(/\D+/g, "");
}

function normalizeCallerNumber(value) {
  const text = String(value || "").trim();
  const angleMatch = text.match(/<\s*([^>]+)\s*>/);
  const raw = angleMatch ? angleMatch[1] : text;
  const quotedDigits = [...text.matchAll(/"([^"]+)"/g)]
    .map((match) => cleanNumber(match[1]))
    .find(Boolean);
  const digits = cleanNumber(raw) || quotedDigits || cleanNumber(text);
  return digits || text.replace(/^"|"$/g, "");
}

function friendlyError(error, fallback) {
  sipLog(`Operation failed: ${error?.message || String(error || "Unknown error")}`);
  return PhoneErrors.message(error, fallback);
}

function setError(error, fallback) {
  setMessage(friendlyError(error, fallback));
}

function reportUnexpectedError(error) {
  const message = friendlyError(error);
  if (state.extension) setMessage(message);
  else loginMessage.textContent = message;
}

window.addEventListener("error", event => {
  if (!event.error && !event.message) return;
  reportUnexpectedError(event.error || event.message);
  event.preventDefault();
});
window.addEventListener("unhandledrejection", event => {
  reportUnexpectedError(event.reason);
  event.preventDefault();
});

function setMessage(text, ok = false) {
  callMessage.textContent = text;
  callMessage.classList.toggle("ok", ok);
  document.querySelector("#pauseMessage").textContent = paused && !ok ? text : "";
}

function setPaused(nextPaused) {
  paused = Boolean(nextPaused);
  if (paused && !pauseStartedAt) pauseStartedAt = Date.now();
  if (!paused) pauseStartedAt = null;
  pauseBtn.classList.toggle("active", paused);
  pauseBtn.textContent = paused ? "Voltar" : "Pausa";
  pauseOverlay.classList.toggle("hidden", !paused || Boolean(state.session || state.callPending));
  pauseOverlayReason.textContent = pauseReason || "Pausa";
  setRegistrationStatus(state.registrationStatus);
  updatePauseClock();
  if (paused && !pauseTimer) pauseTimer = setInterval(updatePauseClock, 1000);
  if (!paused && pauseTimer) {
    clearInterval(pauseTimer);
    pauseTimer = null;
  }
}

function updatePauseClock() {
  if (!paused || !pauseStartedAt) {
    pauseOverlayTime.textContent = "0s";
    return;
  }
  const totalSeconds = Math.max(0, Math.round((Date.now() - pauseStartedAt) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  pauseOverlayTime.textContent = minutes ? `${minutes}m ${seconds}s` : `${seconds}s`;
}

function renderHistory(calls = []) {
  if (!calls.length) {
    historyList.innerHTML = `<div class="history-item"><strong>Sem chamadas</strong><span>Nenhum registro recente encontrado.</span></div>`;
    return;
  }
  historyList.innerHTML = calls.slice(0, 20).map((call) => {
    const date = call.startedAt ? new Date(call.startedAt).toLocaleString("pt-BR") : "-";
    const number = displayHistoryNumber(call);
    const status = call.statusLabel || call.disposition || call.status || "-";
    const protocol = call.protocol || "Sem protocolo";
    return `
      <article class="history-item">
        <strong>${escapeHtml(number)} - ${escapeHtml(status)}</strong>
        <span>${escapeHtml(date)} | ${escapeHtml(call.typeLabel || call.type || "-")}</span>
        <span>Protocolo: ${escapeHtml(protocol)}</span>
        <span>Duracao: ${escapeHtml(call.durationLabel || call.billsecLabel || "-")}</span>
      </article>
    `;
  }).join("");
}

function displayHistoryNumber(call) {
  const type = String(call.type || call.typeLabel || "").toLowerCase();
  const candidates = type.includes("entrada") || type === "inbound"
    ? [call.customerNumber, call.callerId, call.source, call.src, call.trunkDialedNumber, call.originalDestination, call.destination]
    : [call.customerNumber, call.trunkDialedNumber, call.destination, call.originalDestination, call.callerId, call.source];
  return candidates
    .map((value) => normalizeCallerNumber(value))
    .find((value) => value && value.toLowerCase() !== "s") || "-";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

async function refreshStatus() {
  if (!state.extension || statusInFlight) return;
  statusInFlight = true;
  const extension = state.extension;
  const revision = pauseRevision;
  const includeHistory = !historyPanel.classList.contains("hidden");
  try {
    const result = await window.pbxAPI.status({ includeHistory });
    if (state.extension !== extension) return;
    const status = result.status || {};
    state.transferTargets = status.transferTargets || { queues: [], extensions: [] };
    renderTransferTargets();
    state.ixcContact = status.ixcContact || null;
    renderActiveCallPanel();
    if (!pauseInFlight && revision === pauseRevision) {
      const pause = PhoneState.pauseFromStatus(status);
      pauseReason = pause.reason;
      pauseStartedAt = pause.startedAt;
      setPaused(pause.paused);
    }
    if (includeHistory && !historyPanel.classList.contains("hidden")) renderHistory(status.recentCalls || []);
    sipRecovery.check("verificação periódica");
  } catch (_error) {
    setMessage("Sem resposta do servidor. Tentando novamente...");
  } finally {
    statusInFlight = false;
    if (!includeHistory && state.extension === extension && !historyPanel.classList.contains("hidden")) void refreshStatus();
  }
}

function scheduleStatusRefresh(delay = 2000) {
  clearTimeout(statusTimer);
  if (!state.extension) return;
  statusTimer = setTimeout(async () => {
    await refreshStatus();
    scheduleStatusRefresh();
  }, delay);
}

async function startPause(reason) {
  if (PhoneState.callInProgress(state)) {
    pauseReasonPanel.classList.add("hidden");
    setMessage("Encerre a liga\u00e7\u00e3o antes de colocar o ramal em pausa.");
    return;
  }
  if (pauseInFlight) return;
  pauseInFlight = true;
  pauseRevision += 1;
  pauseReason = reason || "Cafezinho";
  pauseStartedAt = Date.now();
  pauseReasonPanel.classList.add("hidden");
  setBusy(pauseBtn, true, "Pausando...");
  try {
    const response = await window.pbxAPI.pause({ paused: true, reason: pauseReason });
    pauseStartedAt = Date.parse(response.result?.pause?.startedAt || "") || Date.now();
    setPaused(true);
    setMessage(`Ramal pausado: ${pauseReason}.`, true);
  } catch (error) {
    setPaused(false);
    setError(error, "Não foi possível pausar o ramal. Tente novamente.");
  } finally {
    pauseInFlight = false;
    pauseRevision += 1;
    pauseBtn.disabled = false;
  }
}

async function resumePause() {
  if (pauseInFlight) return;
  pauseInFlight = true;
  pauseRevision += 1;
  setBusy(pauseBtn, true, "Voltando...");
  try {
    await window.pbxAPI.pause({ paused: false });
    setPaused(false);
    setMessage("Ramal voltou da pausa.", true);
  } catch (error) {
    setError(error, "Não foi possível voltar da pausa. Tente novamente.");
  } finally {
    pauseInFlight = false;
    pauseRevision += 1;
    pauseBtn.disabled = false;
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  loginMessage.textContent = "";
  setBusy(loginBtn, true, "Entrando...");
  try {
    const result = await window.pbxAPI.login({
      extension: extensionInput.value,
      password: passwordInput.value
    });
    passwordInput.value = "";
    localStorage.setItem("uai:lastExtension", extensionInput.value.trim());
    await showPhone(result.extension);
  } catch (error) {
    showLogin(friendlyError(error, "Não foi possível entrar no ramal. Tente novamente."));
    connectionAlert.alert(/ramal ou senha|acesso recusado|inválid|invalid|401|403/i.test(error.message) ? "login" : "unavailable", extensionInput.value);
  }
});

logoutBtn.addEventListener("click", async () => {
  await stopSoftphone().catch(() => null);
  await window.pbxAPI.logout().catch(() => null);
  setPaused(false);
  showLogin();
});

settingsBtn.addEventListener("click", async () => {
  settingsPanel.classList.toggle("hidden");
  if (!settingsPanel.classList.contains("hidden")) await loadAudioDevices();
});

closeSettingsBtn.addEventListener("click", () => {
  settingsPanel.classList.add("hidden");
});

refreshDevicesBtn.addEventListener("click", loadAudioDevices);
testRingBtn.addEventListener("click", () => testTone("ringtone"));
testRingbackBtn.addEventListener("click", () => testTone("ringing"));
loginTestRingBtn.addEventListener("click", () => testTone("ringtone"));

[ringDeviceSelect, callDeviceSelect, micDeviceSelect].forEach((select) => {
  select.addEventListener("change", saveAudioPrefs);
});

document.querySelectorAll("[data-digit]").forEach((button) => {
  button.addEventListener("click", () => {
    numberInput.value = PhoneState.sanitizeNumber(`${numberInput.value || ""}${button.dataset.digit}`);
    numberInput.focus();
  });
});

[[numberInput, 20], [extensionInput, 8]].forEach(([input, limit]) => {
  input.addEventListener("input", () => {
    input.value = PhoneState.sanitizeNumber(input.value, limit);
  });
});

clearBtn.addEventListener("click", () => {
  numberInput.value = "";
  numberInput.focus();
});

numberInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    callBtn.click();
  }
});

callBtn.addEventListener("click", async () => {
  if (state.updateInstalling) return;
  if (state.callPending) {
    setBusy(callBtn, true, "Encerrando...");
    await hangupCurrentCall("Chamada cancelada.");
    setBusy(callBtn, false, "Ligar");
    return;
  }
  if (state.session) {
    setBusy(callBtn, true, "Encerrando...");
    await hangupCurrentCall("Chamada encerrada.");
    setBusy(callBtn, false, "Ligar");
    return;
  }
  let number;
  try { number = PhoneState.validateNumber(numberInput.value); }
  catch (error) { setError(error); numberInput.focus(); return; }
  callMessage.classList.remove("ok");
  if (!number) {
    callMessage.textContent = "Informe o n\u00famero para ligar.";
    return;
  }
  setBusy(callBtn, true, "Ligando...");
  state.dialStarting = true;
  renderStatusBadge();
  setMessage(`Preparando telefone para ${number}...`);
  try {
    await startSoftphone();
    state.currentNumber = number;
    state.currentDirection = "saida";
    state.callStatus = "Conectando";
    state.currentProtocol = "";
    void assignCallProtocol("saida", number);
    state.autoAnswerNext = true;
    connectionAlert.suspend();
    stopConnectionSound();
    state.callPending = true;
    renderActiveCallPanel();
    startCallTimer();
    startRingback();
    setMessage(`Chamando ${number}...`, true);
    const result = await window.pbxAPI.call({ number });
    const target = result.call?.target || number;
    setMessage(`Chamada enviada. Conectando ${target}...`, true);
    callBtn.textContent = "Aguardando...";
    renderActiveCallPanel();
    clearPendingCallTimeout();
    pendingCallTimeout = setTimeout(() => {
      pendingCallTimeout = null;
      if (!state.session && state.callPending) {
        callProtocols.clear();
        state.protocolPending = false;
        stopRingback();
        state.callPending = false;
        state.autoAnswerNext = false;
        state.callStatus = "";
        state.currentProtocol = "";
        stopCallTimer();
        renderActiveCallPanel();
        setBusy(callBtn, false, "Ligar");
        setMessage("Não foi possível conectar a chamada. Tente novamente ou entre novamente com seu ramal.");
      }
    }, 20000);
    refreshStatus();
  } catch (error) {
    clearPendingCallTimeout();
    callProtocols.clear();
    state.protocolPending = false;
    state.autoAnswerNext = false;
    state.callPending = false;
    stopRingback();
    state.callStatus = "";
    state.currentProtocol = "";
    stopCallTimer();
    renderActiveCallPanel();
    setError(error, "Não foi possível iniciar a chamada. Tente novamente.");
  } finally {
    state.dialStarting = false;
    renderStatusBadge();
    if (!state.session && !state.callPending) setBusy(callBtn, false, "Ligar");
    else callBtn.disabled = false;
  }
});

activeHangupBtn.addEventListener("click", () => callBtn.click());

activeAnswerBtn.addEventListener("click", async () => {
  if (!state.session || !state.incoming) return;
  activeAnswerBtn.disabled = true;
  activeAnswerBtn.textContent = "Atendendo...";
  try {
    await answerSipCall(state.session);
  } catch (error) {
    setError(error, "Não foi possível atender a chamada. Tente novamente.");
  } finally {
    activeAnswerBtn.disabled = false;
    activeAnswerBtn.textContent = "Atender";
    renderActiveCallPanel();
  }
});
activeSpeakerBtn.addEventListener("click", () => muteSpeakerBtn.click());
activeMuteBtn.addEventListener("click", () => muteMicBtn.click());

pauseBtn.addEventListener("click", async () => {
  if (paused) {
    await resumePause();
    return;
  }
  if (PhoneState.callInProgress(state)) {
    setMessage("Encerre a liga\u00e7\u00e3o antes de colocar o ramal em pausa.");
    return;
  }
  pauseReasonPanel.classList.toggle("hidden");
});

document.querySelectorAll("[data-pause-reason]").forEach((button) => {
  button.addEventListener("click", () => startPause(button.dataset.pauseReason || "Cafezinho"));
});

cancelPauseReasonBtn.addEventListener("click", () => {
  pauseReasonPanel.classList.add("hidden");
});

resumeOverlayBtn.addEventListener("click", async () => {
  setBusy(resumeOverlayBtn, true, "Voltando...");
  try {
    await resumePause();
  } catch (error) {
    setError(error, "Não foi possível voltar da pausa. Tente novamente.");
  } finally {
    setBusy(resumeOverlayBtn, false, "Voltar da pausa");
  }
});

function renderTransferTargets() {
  if (assistedTransfer.phase !== "idle") return;
  const selected = transferTargetInput.value;
  const targets = state.transferTargets || {};
  const version = JSON.stringify(targets);
  if (transferTargetInput.dataset.targets === version) return;
  transferTargetInput.dataset.targets = version;
  const options = [new Option("Selecione uma fila ou ramal", "")];
  for (const [label, items] of [["Filas com atendentes disponíveis", targets.queues || []], ["Ramais", targets.extensions || []]]) {
    const group = document.createElement("optgroup");
    group.label = label;
    for (const item of items) {
      const text = item.availableCount ? `${item.name} · ${item.availableCount} disponível(is)` : `${item.number} · ${item.name} · ${item.status}`;
      const option = new Option(text, item.number);
      option.disabled = !item.availableCount && !item.available;
      group.append(option);
    }
    if (items.length) options.push(group);
  }
  transferTargetInput.replaceChildren(...options);
  const valid = [...transferTargetInput.options].some(o => o.value === selected && !o.disabled);
  transferTargetInput.value = valid ? selected : "";
}

transferBtn.addEventListener("click", () => {
  transferPanel.classList.toggle("hidden");
  renderTransferTargets();
  void refreshStatus();
  transferTargetInput.focus();
});

confirmTransferBtn.addEventListener("click", async () => {
  const target = transferTargetInput.value.trim();
  setBusy(confirmTransferBtn, true, "Transferindo...");
  try {
    const response = await window.pbxAPI.status({ includeHistory: false });
    state.transferTargets = response.status?.transferTargets || {};
    renderTransferTargets();
    if (!target || transferTargetInput.value !== target) throw new Error("Selecione uma fila ou ramal disponível para transferir.");
    await assistedTransfer.start(target);
  } catch (error) {
    setError(error, "Não foi possível transferir a chamada. Confira o destino e tente novamente.");
  } finally {
    setBusy(confirmTransferBtn, false, "Confirmar transferencia");
    confirmTransferBtn.disabled = assistedTransfer.phase !== "idle";
  }
});

completeTransferBtn.addEventListener("click", async () => {
  try {
    await assistedTransfer.complete();
    transferPanel.classList.add("hidden");
    transferTargetInput.value = "";
    finishSipCall("Transferência concluída.");
  } catch (error) { setError(error, "Não foi possível concluir a transferência. Você pode voltar ao cliente."); }
});
cancelTransferBtn.addEventListener("click", async () => {
  try { await assistedTransfer.cancel(); }
  catch (error) { setError(error, "Não foi possível voltar ao cliente. Tente novamente."); }
});

historyBtn.addEventListener("click", async () => {
  historyPanel.classList.toggle("hidden");
  if (!historyPanel.classList.contains("hidden")) await refreshStatus();
});

refreshHistoryBtn.addEventListener("click", refreshStatus);

muteSpeakerBtn.addEventListener("click", () => {
  speakerMuted = !speakerMuted;
  muteSpeakerBtn.classList.toggle("warn", speakerMuted);
  muteSpeakerBtn.textContent = speakerMuted ? "Som off" : "Som";
  volumeSlider.disabled = speakerMuted;
  applyAudioDevices();
  renderActiveCallPanel();
});

muteMicBtn.addEventListener("click", () => {
  micMuted = !micMuted;
  muteMicBtn.classList.toggle("warn", micMuted);
  muteMicBtn.textContent = micMuted ? "Mic off" : "Mic";
  (assistedTransfer.consult || state.session)?.sessionDescriptionHandler?.peerConnection?.getSenders().forEach((sender) => {
    if (sender.track?.kind === "audio") sender.track.enabled = !micMuted;
  });
  renderActiveCallPanel();
});

volumeSlider.addEventListener("input", applyAudioDevices);

window.addEventListener("DOMContentLoaded", async () => {
  applyAppTheme(localStorage.getItem("uai:theme") || "dark");
  extensionInput.value = localStorage.getItem("uai:lastExtension") || "";
  transferBtn.disabled = true;
  try {
    const info = await window.pbxAPI.server();
    state.serverUrl = info.serverUrl;
    document.querySelector("#appVersion").textContent = info.version ? `Versão ${info.version}` : "";
    await loadAudioDevices();
    if (info.extension) await showPhone(info.extension);
    else showLogin();
  } catch (error) {
    showLogin(friendlyError(error, "Não foi possível preparar o telefone. Feche o aplicativo e tente novamente."));
  }
});

function updateIsBusy() {
  return PhoneState.callInProgress(state) || assistedTransfer.phase !== "idle";
}

function showUpdateStatus(update = {}) {
  const messages = {
    idle: "Atualizações automáticas ativadas.", checking: "Procurando atualizações…",
    current: "O aplicativo está atualizado.", downloading: `Baixando atualização: ${update.percent || 0}%. Você pode continuar atendendo.`,
    ready: "Atualização pronta. Será instalada automaticamente quando o ramal estiver livre.",
    installing: "Instalando atualização. O aplicativo abrirá novamente…",
    error: "Não foi possível verificar agora. O aplicativo tentará novamente.",
    development: "Atualização automática disponível no aplicativo instalado."
  };
  const text = messages[update.phase] || messages.idle;
  document.querySelector("#updateStatus").textContent = text;
  document.querySelector("#updateNoticeText").textContent = text;
  const available = update.phase === "downloading" || update.phase === "ready";
  document.querySelector("#headerUpdateBtn").classList.toggle("hidden", !available);
  if (!available && update.phase !== "installing") document.querySelector("#updateNotice").hidePopover();
  const install = document.querySelector("#installUpdateBtn");
  install.classList.toggle("hidden", update.phase !== "ready");
  install.disabled = updateIsBusy();
}

window.pbxAPI.onUpdateStatus?.(showUpdateStatus);
window.pbxAPI.onPrepareUpdate?.(async () => {
  if (updateIsBusy() || state.updateInstalling) return false;
  state.updateInstalling = true;
  state.stoppingSoftphone = true;
  callBtn.disabled = true;
  await stopSoftphone();
  return true;
});
window.pbxAPI.onCancelUpdate?.(() => {
  if (!state.updateInstalling) return;
  state.updateInstalling = false;
  state.stoppingSoftphone = false;
  if (state.extension) void startSoftphone().catch(() => {});
});
document.querySelector("#checkUpdateBtn").addEventListener("click", async () => {
  showUpdateStatus({ phase: "checking" });
  const update = await window.pbxAPI.checkUpdate().catch(() => ({ phase: "error" }));
  showUpdateStatus(update);
});
document.querySelector("#installUpdateBtn").addEventListener("click", () => window.pbxAPI.installUpdate().catch(() => {}));
window.pbxAPI.updateStatus?.().then(showUpdateStatus).catch(() => {});
setInterval(() => {
  const busy = updateIsBusy() || state.updateInstalling;
  window.pbxAPI.activity?.(busy);
  document.querySelector("#installUpdateBtn").disabled = busy;
}, 1000);

function applyAppTheme(theme) {
  document.documentElement.dataset.theme = theme === "light" ? "light" : "dark";
  localStorage.setItem("uai:theme", document.documentElement.dataset.theme);
  document.querySelector("#themeBtn").innerHTML = `<i data-lucide="${theme === "light" ? "moon" : "sun"}"></i>`;
  window.lucide?.createIcons({ icons: window.lucide.icons });
}
document.querySelector("#themeBtn").addEventListener("click", () => applyAppTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));

window.pbxAPI.onResume?.(() => {
  if (!state.extension) return;
  scheduleStatusRefresh(0);
  sipRecovery.check("computador retomado", true);
});
window.pbxAPI.onSessionExpired?.(async () => {
  await stopSoftphone().catch(() => null);
  const number = state.extension?.number;
  showLogin("Sessão encerrada. Entre novamente no ramal.");
  connectionAlert.alert("expired",number);
});
window.addEventListener("online", () => {
  if (!state.extension) return;
  scheduleStatusRefresh(0);
  sipRecovery.check("rede restabelecida", true);
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) sipRecovery.check("aplicativo retomado", true);
});
