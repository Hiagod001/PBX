const connectionBanner = document.querySelector("#connectionBanner");
const acknowledgeAlert = document.querySelector("#acknowledgeAlert");

async function soundConnectionAlert() {
  const ctx = await ensureToneContext();
  if (state.session || connectionBanner.hidden) return;
  for (const [delay,hz] of [[0,780],[.23,520],[.52,780]]) {
    const start = ctx.currentTime + delay;
    const tone = ctx.createOscillator();
    const gain = ctx.createGain();
    tone.frequency.value = hz;
    gain.gain.setValueAtTime(0,start);
    gain.gain.linearRampToValueAtTime(.12,start+.015);
    gain.gain.linearRampToValueAtTime(0,start+.18);
    tone.connect(gain).connect(ctx.destination);
    tone.onended = () => { tone.disconnect(); gain.disconnect(); };
    tone.start(start);
    tone.stop(start+.2);
  }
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
  }
});
acknowledgeAlert.onclick = () => {
  connectionAlert.acknowledge();
  acknowledgeAlert.hidden=true;
};
