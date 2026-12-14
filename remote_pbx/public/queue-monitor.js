/* Presentation for the live queue monitor. Actions stay in the PBX's delegated handlers. */
const QueueMonitor = (() => {
  const collapsed = new Set();
  const priority = { unavailable: 0, available: 1, paused: 2, ringing: 3, busy: 4, campanhas: 5 };
  const icon = name => `<i data-lucide="${name}" aria-hidden="true"></i>`;
  const count = value => String(Number(value) || 0).padStart(2, "0");
  const empty = text => `<p class="qm-empty">${text}</p>`;

  function canListen(number, department) {
    if (!allowedMonitorSpyModes().includes("listen")) return false;
    const user = state.user;
    if (user.role === "admin" || user.permissions?.interveneCalls === true) return true;
    const numbers = user.allowedExtensions || [];
    const sectors = user.departments || [];
    return (!numbers.length && !sectors.length) || numbers.some(n => String(n) === number)
      || Boolean(department && sectors.includes(department));
  }

  function agentCard({ agent, tone, queues, extension }, fields) {
    const n = String(agent.number);
    const expired = tone === "paused" && (agent.pauseExpired || Date.parse(agent.pauseDeadline) <= monitorPauseNow());
    const status = expired ? "Pausa vencida" : queueBoardStates[tone];
    const duration = {
      available: fields.idle && [agent.idleTime, "Disponível há"],
      busy: fields.duration && [agent.duration, "Em ligação"],
      ringing: fields.duration && [agent.duration, "Tocando"],
      paused: fields.pause && [agent.pauseDurationLabel, "Em pausa"],
      campanhas: fields.duration && agent.channel && [agent.duration, "Em ligação"]
    }[tone];
    const details = [];
    if (fields.number && agent.currentNumber && agent.currentNumber !== "-") details.push(agent.currentNumber);
    if (fields.calls) details.push(compactAgentCallPair(agent) + " feitas/recebidas");
    if (fields.online && agent.onlineDurationLabel && agent.onlineDurationLabel !== "-") details.push("Online há " + agent.onlineDurationLabel);
    const listen = (agent.channel || tone === "busy" || tone === "ringing") && canListen(n, extension?.department);
    return `<article class="qm-agent qm-${expired ? "expired" : tone}" aria-label="Ramal ${escapeHtml(n)}">
      <div class="qm-person"><strong>${escapeHtml(agent.name || n)}</strong>
        <div class="qm-identifiers"><small>Ramal ${escapeHtml(n)}</small>
          ${duration && duration[0] && duration[0] !== "-" ? `<span class="qm-time"><small>${duration[1]}</small> <b>${escapeHtml(duration[0])}</b></span>` : ""}
        </div></div>
      <div class="qm-memberships"><span>${queues.size === 1 ? "Fila" : `Filas (${queues.size})`}</span>
        <ul aria-label="Filas do ramal ${escapeHtml(n)}">${Array.from(queues.values(), ({ title, number }) =>
          `<li>${escapeHtml(title)}${/^\d+$/.test(number) && String(number) !== String(title) ? ` <small>${escapeHtml(number)}</small>` : ""}</li>`).join("")}</ul>
      </div>
      <div class="qm-row"><strong class="qm-status"><i></i>${status}${tone === "paused" && fields.pause && agent.pauseReason ? " · " + escapeHtml(agent.pauseReason) : ""}</strong>
      <div class="qm-actions">${listen ? `<button type="button" class="secondary-btn compact" data-monitor-spy="${escapeHtml(n)}" aria-label="Escutar ligação do ramal ${escapeHtml(n)}">${icon("headphones")}Escutar</button>` : ""}${monitorPauseButton(agent, true)}</div></div>
      <div class="qm-agent-meta">${monitorPauseNotice(agent, tone)}${details.length ? `<small class="qm-detail">${escapeHtml(details.join(" · "))}</small>` : ""}</div>
    </article>`;
  }

  function render(queues, waitingCalls, totals, lastReadLabel, trunkStatus) {
    const prefs = state.monitorCompact;
    const query = queueSearchKey(prefs.queueSearch || "");
    const visible = visibleCompactQueues(queues);
    const configured = new Map((state.config?.queues || []).map(q => [String(q.id), q]));
    const extensions = new Map((state.pbxStatus?.extensions || []).map(e => [String(e.number), e]));
    const waiting = new Map();
    for (const call of waitingCalls) {
      const key = String(call.queue);
      if (!waiting.has(key)) waiting.set(key, []);
      waiting.get(key).push(call);
    }
    const people = new Map();
    const queueCards = [];
    let waitCount = 0;
    for (const queue of visible) {
      const id = String(queue.id);
      const title = queue.name || id;
      const number = queue.number || configured.get(id)?.number || id;
      const matches = queueSearchKey([title, number, id].join(" ")).includes(query);
      const calls = waiting.get(id) || [];
      const inQueue = Math.max(Number(queue.callsWaiting) || 0, calls.length);
      waitCount += inQueue;
      let agentMatch = false;
      for (const agent of queue.agents || []) {
        if (!agent.number) continue;
        const n = String(agent.number);
        const tone = monitorStatusTone(agent.statusTone || agent.status);
        if (!people.has(n)) people.set(n, { agent, tone, queues: new Map(), matches: false, extension: extensions.get(n) });
        const person = people.get(n);
        if (priority[tone] > priority[person.tone]) Object.assign(person, { agent, tone });
        person.queues.set(id, { title, number });
        if (matches || queueSearchKey([agent.name, n].join(" ")).includes(query)) {
          person.matches = true;
          agentMatch = true;
        }
      }
      if (!inQueue || (!matches && !agentMatch)) continue;
      const open = !collapsed.has(id);
      queueCards.push(`<article class="qm-queue"><button class="qm-queue-head" type="button" data-qm-queue="${escapeHtml(id)}" aria-expanded="${open}"><span><strong>${escapeHtml(title)}</strong><small>Fila ${escapeHtml(number)}</small></span>
        <b class="qm-waiting">${count(inQueue)}</b>${icon("chevron-down")}</button>
        ${open ? `<div class="qm-waits">${calls.length ? renderWaitingCalls(calls) : empty("Aguardando os dados das chamadas.")}</div>` : ""}</article>`);
    }
    const all = [...people.values()];
    const isOnline = p => p.extension?.registered ?? p.agent.registered ?? p.tone !== "unavailable";
    const shown = all.filter(p => p.matches && prefs.statuses?.[p.tone] !== false);
    const online = shown.filter(isOnline);
    const offline = shown.filter(p => !isOnline(p));
    const byName = (a, b) => String(a.agent.name || a.agent.number).localeCompare(String(b.agent.name || b.agent.number), "pt-BR", { numeric: true });
    const cards = list => list.sort(byName).map(p => agentCard(p, prefs.fields)).join("");
    const isLive = Boolean(state.pbxStatus?.checkedAt);
    const excludedPauses = new Set(shown.filter(p => p.tone === "paused").map(p => String(p.agent.number)));
    return `<div class="qm-board">
      <header class="qm-banner"><div class="qm-brand"><img src="/assets/queue-monitor-uai.png" alt="Uai Telecom"><div><small>Central de operações</small><h2>Monitor de filas e ramais</h2></div></div>
        <div class="qm-banner-end"><div><strong>${isLive ? "Última leitura" : "Carregando"}</strong><time>${isLive ? escapeHtml(new Date(state.pbxStatus.checkedAt).toLocaleTimeString("pt-BR")) : "—"}</time></div>
        <button class="icon-btn" type="button" data-qm-expand aria-label="Alternar tela cheia" title="Alternar tela cheia">${icon("maximize-2")}</button></div></header>
      <div class="qm-stats">${[
        ["Em espera", waitCount, "clock-3", "wait"], ["Em ligação", all.filter(p => p.tone === "busy" || (p.tone === "campanhas" && p.agent.channel)).length, "phone-call", "call"],
        ["Logados", all.filter(isOnline).length, "users", "total"], ["Disponíveis", all.filter(p => p.tone === "available" && isOnline(p)).length, "user-round-check", "ready"]
      ].map(([label, value, glyph, key]) => `<article class="qm-stat qm-kpi-${key}"><div><span>${label}</span><b>${isLive ? count(value) : "—"}</b></div>${icon(glyph)}</article>`).join("")}</div>
      <div class="qm-tools"><div class="qm-search">${icon("search")}<input type="search" data-compact-search aria-label="Buscar fila ou ramal" placeholder="Buscar fila ou ramal" value="${escapeHtml(prefs.queueSearch || "")}"><button type="button" class="help-icon" aria-label="Sobre a busca" data-help="Busque pelo nome da fila, do agente ou pelo número do ramal.">${icon("info")}</button></div>
        <button class="secondary-btn compact" id="monitorCompactSettingsBtn" type="button">${icon("sliders-horizontal")}Personalizar</button>
        <button class="secondary-btn compact" id="monitorViewToggleBtn" type="button">${icon("table-2")}Detalhes</button>
        ${state.user?.role === "admin" ? '<button class="secondary-btn compact" type="button" data-pause-policy>Limites de pausa</button>' : ""}
        <button class="icon-btn" id="refreshPbxStatusBtn" type="button" aria-label="Atualizar agora" title="Atualizar agora">${icon("rotate-cw")}</button></div>
      <div class="qm-columns">${queueCards.length ? `<section class="qm-panel"><header><h3>Filas com chamadas em espera</h3><span>${queueCards.length}</span></header>
        <div class="qm-queues">${queueCards.join("")}</div></section>` : ""}
        <section class="qm-panel qm-team"><header><h3>Agentes logados</h3><span>${online.length} online</span></header>
        <div class="qm-people">${cards(online) || empty("Nenhum ramal online nesta seleção.")}</div>
        ${offline.length ? `<button class="qm-offline-toggle" type="button" data-qm-offline aria-expanded="${showOffline}">Ramais offline (${offline.length}) ${icon("chevron-down")}</button>
          ${showOffline ? `<div class="qm-people">${cards(offline)}</div>` : ""}` : ""}</section></div>
      ${renderPausedExtensions(excludedPauses)}
      <footer class="qm-footer"><span>Tronco · ${escapeHtml(trunkStatus === "Registered" ? "Registrado" : trunkStatus)}</span><span>Hoje, em todas as filas · ${monitorNumber(totals.completed)} atendidas · ${monitorNumber(totals.abandoned)} perdidas</span>
      ${canAccessTab("reports") ? '<button type="button" data-monitor-loss>Ver chamadas perdidas</button>' : ""}</footer>
    </div>`;
  }

  let showOffline = false;
  document.addEventListener("click", async event => {
    const button = event.target.closest("[data-qm-queue], [data-qm-offline], [data-qm-expand]");
    if (!button) return;
    if (button.hasAttribute("data-qm-expand")) {
      const root = document.getElementById("tab-status");
      if (document.fullscreenElement) await document.exitFullscreen();
      else if (root.classList.contains("qm-expanded")) root.classList.remove("qm-expanded");
      else { try { await root.requestFullscreen(); } catch { root.classList.add("qm-expanded"); } }
      return;
    }
    if (button.hasAttribute("data-qm-offline")) showOffline = !showOffline;
    else {
      const key = button.dataset.qmQueue;
      if (collapsed.has(key)) collapsed.delete(key);
      else collapsed.add(key);
    }
    renderStatus();
    iconRefresh();
    const selector = button.hasAttribute("data-qm-offline") ? "[data-qm-offline]" : `[data-qm-queue="${CSS.escape(button.dataset.qmQueue)}"]`;
    document.querySelector(selector)?.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") document.getElementById("tab-status")?.classList.remove("qm-expanded");
  });
  return { render };
})();
