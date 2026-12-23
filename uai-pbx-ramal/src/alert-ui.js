const connectionBanner = document.querySelector("#connectionBanner");
const acknowledgeAlert = document.querySelector("#acknowledgeAlert");

let alertAudio;
let alertGeneration = 0;
let testTimer, fallbackLoop;
function stopConnectionSound() {
  alertGeneration++;
  clearTimeout(testTimer);
  clearInterval(fallbackLoop);
  alertAudio?.pause();
  alertAudio = null;
  window.pbxAPI.stopTone("alert").catch(()=>{});
}

async function soundConnectionAlert(test = false) {
  if (state.session || state.callPending) return;
  stopConnectionSound();
  const generation = ++alertGeneration;
  if (test) testTimer = setTimeout(stopConnectionSound, 8000);
  const active = () => generation === alertGeneration && !state.session && !state.callPending && (test || !connectionBanner.hidden);
  sipLog(test ? "alert test requested" : "connection alert requested");
  const device = localStorage.getItem("uai:ringDevice") || audioPrefs().call;
  if (device && device !== "default") {
    try {
      const audio = new Audio(await window.pbxAPI.assetUrl("connection-alert.wav"));
      audio.loop = true;
      await audio.setSinkId(device);
      if (!active()) return;
      alertAudio?.pause();
      alertAudio = audio;
      await audio.play();
      sipLog("alert playing on selected output");
      return;
    } catch { sipLog("alert selected output unavailable"); }
  }
  if (!active()) return;
  const result = await window.pbxAPI.startTone("alert").catch(()=>null);
  if (result?.ok || !active()) return;
  sipLog("alert native output unavailable");
  const ctx = await ensureToneContext();
  if (!active()) return;
  function beep() {
    if (!active()) return;
    for (const [delay,hz] of [[0,780],[.23,520],[.52,780]]) {
    const start = ctx.currentTime + delay;
    const tone = ctx.createOscillator();
    const gain = ctx.createGain();
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0,start);
    gain.gain.linearRampToValueAtTime(.35,start+.015);
    gain.gain.linearRampToValueAtTime(0,start+.18);
    tone.connect(gain).connect(ctx.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(start);
    tone.stop(start+.2);
    }
  }
  beep();
  fallbackLoop = setInterval(beep, 950);
}

const connectionAlert = ConnectionAlert.create({
  busy: () => Boolean(state.session || state.callPending),
  render(info) {
    connectionBanner.hidden = !info;
    if (!info) return;
    const time = new Date().toLocaleTimeString("pt-BR",{hour:"2-digit",minute:"2-digit"});
    connectionBanner.querySelector("strong").textContent = info.title;
    connectionBanner.querySelector("p").textContent =
      "Você pode ficar sem receber chamadas. Avise o NOC e informe o ramal " + (info.number || "") + " e o horário (" + time + ").";
    acknowledgeAlert.hidden = info.acknowledged;
  },
  notify(kind) {
    window.pbxAPI.connectionAlert(kind);
    if (kind) soundConnectionAlert().catch(()=>sipLog("alert sound unavailable"));
    else stopConnectionSound();
  }
});
acknowledgeAlert.onclick = () => {
  connectionAlert.acknowledge();
  acknowledgeAlert.hidden=true;
};
document.querySelectorAll("[data-test-alert]").forEach(button => {
  button.onclick = async () => {
    if (state.session || state.callPending) return;
    const testing = connectionBanner.hidden || acknowledgeAlert.hidden;
    button.disabled = true;
    try { await soundConnectionAlert(testing); }
    catch { sipLog("alert test failed"); }
    finally { setTimeout(()=>{button.disabled=false;},8000); }
  };
});
