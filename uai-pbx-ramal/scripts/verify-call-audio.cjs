const { app, BrowserWindow } = require("electron");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

async function verifyAudio(attach) {
  const audio = document.querySelector("audio");
  const context = new AudioContext();
  await context.resume();
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

  function tone() {
    const oscillator = context.createOscillator();
    const output = context.createMediaStreamDestination();
    oscillator.connect(output);
    oscillator.start();
    return output.stream.getAudioTracks()[0];
  }

  // SIP.js keeps this stream and dispatches addtrack when the peer negotiates audio.
  const stream = new MediaStream();
  const session = { sessionDescriptionHandler: {
    remoteMediaStream: stream,
    peerConnection: { getReceivers: () => stream.getTracks().map(track => ({ track })) }
  } };
  const addTrack = track => {
    stream.addTrack(track);
    stream.dispatchEvent(new MediaStreamTrackEvent("addtrack", { track }));
  };
  const first = tone(), second = tone();
  try {
    attach(session);
    addTrack(first);
    const deadline = performance.now() + 3000;
    while (audio.readyState < 2 && performance.now() < deadline) await delay(25);
    const started = !audio.paused && audio.readyState >= 2 && audio.srcObject.getTracks().includes(first);
    first.stop();
    stream.removeTrack(first);
    addTrack(second);
    const replaced = audio.srcObject.getTracks().includes(second);
    if (!started || !replaced) return { started, replaced, signal: false };
    const analyser = context.createAnalyser();
    context.createMediaStreamSource(audio.captureStream()).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    for (let attempt = 0; attempt < 40; attempt++) {
      await delay(25);
      analyser.getFloatTimeDomainData(samples);
      if (samples.some(value => Math.abs(value) > 0.1)) return { started, replaced, signal: true };
    }
    return { started, replaced, signal: false };
  } finally {
    audio.pause();
    audio.srcObject = null;
    first.stop();
    second.stop();
    await context.close();
  }
}

async function main() {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  win.webContents.setAudioMuted(true);
  await win.loadURL('data:text/html,<audio id="remoteAudio" autoplay></audio>');
  const root = path.resolve(__dirname, "../..");
  for (const file of ["uai-pbx-ramal/src/renderer.js", "remote_pbx/public/app.js"]) {
    const source = fs.readFileSync(path.join(root, file), "utf8");
    const attach = source.match(/^function attachRemoteAudio\(session\) \{[\s\S]*?^\}/m);
    assert.ok(attach, file);
    const result = await win.webContents.executeJavaScript(`(() => {
      const $ = selector => document.querySelector(selector);
      const remoteAudio = $("#remoteAudio");
      const state = { extensionCall: { volume: 85, speakerMuted: false } };
      const applyAudioDevices = () => {};
      const sipLog = () => {};
      return (${verifyAudio.toString()})(${attach[0]});
    })()`, true);
    assert.deepEqual(result, { started: true, replaced: true, signal: true }, file);
    console.log("Áudio tardio e substituição da faixa verificados em " + file);
  }
}

app.whenReady().then(main).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
