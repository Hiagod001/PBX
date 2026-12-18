function reportQueueChoices(labels) {
  const choices = (state.config.queues || []).map((q, i) =>
    [String(q.id || q.number || queueLabel(q,i)), queueLabel(q,i)]);
  if (labels) choices.push(["__any__", "Com passagem por fila"], ["__none__", "Sem fila registrada · todas"],
    ...Object.entries(labels).map(([key,label]) => [key, "Sem fila · " + label]));
  return choices;
}

function reportQueueCaption(value, choices) {
  const ids = value ? value.split(",") : [];
  const names = new Map(choices);
  return !ids.length ? "Todas as filas" : ids.length === 1 ? names.get(value) || value : ids.length + " selecionadas";
}

function reportQueuePicker(value = "", labels) {
  const caption = reportQueueCaption(value, reportQueueChoices(labels));
  return `<label class="rq-picker">${labels ? "Filas" : "Filas atuais"}
    <input type="hidden" ${labels ? 'data-report-filter="queue"' : 'name="queue"'} value="${escapeHtml(value)}">
    <button type="button" data-rq-open aria-haspopup="dialog"><span>${escapeHtml(caption)}</span>⌄</button>
  </label>`;
}

document.addEventListener("click", event => {
  const opener = event.target.closest("[data-rq-open]");
  if (!opener) return;
  const input = opener.parentElement.querySelector("input[type=hidden]");
  const options = reportQueueChoices(input.hasAttribute("data-report-filter") ? state.pbxReports.noQueueLabels || {} : null);
  const selected = new Set(input.value.split(",").filter(Boolean));
  const dialog = document.createElement("dialog");
  dialog.className = "rq-dialog";
  dialog.setAttribute("aria-labelledby","rq-title");
  dialog.innerHTML = `<h3 id="rq-title">Selecionar filas</h3>
    <p>Marque uma ou mais opções. Deixe todas desmarcadas para consultar todas as filas.</p>
    <input type="search" autofocus placeholder="Buscar por nome ou número" aria-label="Buscar fila">
    <div class="rq-line"><strong aria-live="polite"></strong><button type="button" class="secondary-btn">Limpar seleção</button></div>
    <div class="rq-list">${options.map(([id,name]) =>
      `<label><input type="checkbox" value="${escapeHtml(id)}" ${selected.has(id) ? "checked" : ""}><span>${escapeHtml(name)}</span></label>`).join("")}
      <p hidden>Nenhuma fila encontrada.</p></div>
    <div class="rq-line"><button type="button" class="secondary-btn">Cancelar</button>
    <button type="button" class="primary-btn">Confirmar seleção</button></div>`;
  document.body.append(dialog);
  const boxes = [...dialog.querySelectorAll("input[type=checkbox]")];
  const [clear,cancel,confirm] = dialog.querySelectorAll("button");
  const value = () => boxes.filter(box => box.checked).map(box => box.value).join(",");
  const update = () => { dialog.querySelector("strong").textContent = reportQueueCaption(value(), options); };
  const normalize = text => text.normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim().toLowerCase();
  dialog.querySelector("input[type=search]").oninput = e => {
    const query = normalize(e.target.value);
    for (const box of boxes) box.parentElement.hidden = !normalize(box.parentElement.textContent).includes(query);
    dialog.querySelector(".rq-list p").hidden = boxes.some(box => !box.parentElement.hidden);
  };
  dialog.onchange = update;
  clear.onclick = () => { boxes.forEach(box => box.checked = false); update(); };
  cancel.onclick = () => dialog.close();
  confirm.onclick = () => {
    input.value = value();
    opener.querySelector("span").textContent = reportQueueCaption(input.value, options);
    dialog.close();
  };
  dialog.onclose = () => dialog.remove();
  update();
  dialog.showModal();
});
