function auditNavigation(active) {
  return `<nav class="report-switch" aria-label="Tipo de auditoria">
    <button type="button" data-audit-mode="general" aria-pressed="${!active}"><i data-lucide="history"></i>Atividades</button>
    <button type="button" data-audit-mode="extensions" aria-pressed="${active}"><i data-lucide="phone"></i>Autenticação dos ramais</button>
  </nav>`;
}

function renderExtensionAudit(view) {
  const f = view.filters;
  const meta = state.auditMeta || {};
  const descriptions = {
    login:["Logou no aplicativo ou navegador","log-in","ok"],
    logout:["Deslogou do aplicativo ou navegador","log-out","info"],
    failed:["Tentativa de login sem sucesso","alert-circle","warn"],
    online:["Ficou online no PBX","wifi","ok"],
    offline:["Ficou offline no PBX","wifi-off","warn"],
    sip:["Autenticações SIP no dia","shield-check","ok"]
  };
  const date = new Intl.DateTimeFormat("pt-BR",{timeZone:"America/Sao_Paulo",dateStyle:"short",timeStyle:"medium"});
  const stamp = value => escapeHtml(date.format(new Date(value)));
  const rows = state.auditEvents.map(event => {
    const [label,icon,tone] = descriptions[event.kind];
    return `<article class="audit-event-row">
      <div class="audit-event-icon ${tone}"><i data-lucide="${icon}"></i></div>
      <div class="audit-event-content"><div class="audit-event-heading"><strong>Ramal ${escapeHtml(event.num || "não identificado")} · ${label}</strong></div>
        <div class="audit-event-byline"><span><i data-lucide="clock-3"></i>${event.kind==="sip" ? "Primeira às " : ""}${stamp(event.at)}</span>
        ${event.kind==="sip" ? `<span>Última às ${stamp(event.last)}</span><span>${event.count} evento(s)</span>` : ""}</div>
        ${event.ip ? `<details class="audit-technical-details"><summary>Informações de segurança</summary>IP de acesso · ${escapeHtml(event.ip)}</details>` : ""}
      </div></article>`;
  }).join("");
  const page = meta.page || 1;
  view.page = page;
  pages.audit.innerHTML = `<div class="governance-shell audit-shell">${auditNavigation(true)}
    <section class="panel audit-filter-panel">
      <div class="panel-header"><div><h3>Autenticação dos ramais</h3>
      <p class="table-meta">Desde 18/12/2026 · Horário de Brasília. O login abre uma sessão. Online e offline indicam a presença detectada pelo PBX. Fechar o aplicativo pode não registrar uma saída.</p></div>
      <button id="reloadAuditBtn" class="icon-btn" type="button" aria-label="Atualizar histórico"><i data-lucide="rotate-cw"></i></button></div>
      <div class="audit-filter-grid">
        <label>Ramal<input data-audit-filter="user" inputmode="numeric" maxlength="8" placeholder="Todos" value="${escapeHtml(f.user||"")}"></label>
        <label class="wide">Evento<select data-audit-filter="kind">${option("",f.kind||"","Todos os acessos e mudanças de presença")}${Object.entries(descriptions).map(([key,[label]])=>option(key,f.kind,label)).join("")}</select></label>
        <label>Data inicial<input type="date" min="2026-12-18" data-audit-filter="dateStart" value="${escapeHtml(f.dateStart||"")}"></label>
        <label>Data final<input type="date" min="2026-12-18" data-audit-filter="dateEnd" value="${escapeHtml(f.dateEnd||"")}"></label>
      </div>
      <div class="filter-actions"><button id="applyAuditFiltersBtn" class="primary-btn" type="button">Aplicar filtros</button>
      <button id="clearAuditFiltersBtn" class="secondary-btn" type="button">Limpar</button></div>
    </section>
    <section class="panel audit-events-panel"><div class="panel-header"><h3>Histórico · ${meta.total || 0} registro(s)</h3></div>
      ${meta.warning ? `<p class="table-meta">${escapeHtml(meta.warning)}</p>` : ""}
      <div class="audit-event-list">${rows || '<p class="governance-empty">Nenhum registro encontrado para estes filtros.</p>'}</div>
      <div class="pagination"><button class="secondary-btn" data-audit-page="${page-1}" ${page<=1?"disabled":""}>Anterior</button>
      <span>Página ${page} de ${meta.pages || 1}</span>
      <button class="secondary-btn" data-audit-page="${page+1}" ${page>=meta.pages?"disabled":""}>Próxima</button></div>
    </section></div>`;
}
