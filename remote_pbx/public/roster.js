const renderRoster = (() => {
  const {time, coverage, gaps, validShift} = RosterCore;
  const today = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo'}).format(new Date());
  let date = today();
  let queueId = '';
  let editing = '';
  const pad = n => String(n).padStart(2,'0');
  const label = ranges => ranges.map(([a,b]) => time(a) + '–' + time(b)).join(' · ');
  const format = (d, opts) => new Date(d + 'T12:00:00Z').toLocaleDateString('pt-BR',opts);
  function render() {
    if (!canAccessTab('roster') || !state.config) return;
    const page = pages.roster;
    const config = state.config;
    const roster = config.roster?.days ? config.roster : {days:{},queues:[],audio:''};
    const queues = config.queues.filter(q => roster.queues.includes(q.id));
    const group = queues.find(q => q.id === queueId);
    const people = RosterCore.calendarPeople(config,roster,group);
    const numbers = people.filter(e => e.inQueue).map(e => e.number);
    const [year,month] = date.split('-').map(Number);
    const monthStart = date.slice(0,8);
    const offset = (new Date(year,month-1,1).getDay()+6)%7;
    const length = new Date(year,month,0).getDate();
    const day = roster.days[date];
    const ranges = day ? coverage(day,numbers) : [];
    const ordered = Object.keys(roster.days).sort();
    const dirty = JSON.stringify(roster) !== JSON.stringify(state.configBaseline?.roster) && config.roster?.days;
    const current = today();
    const cells = Array.from({length},(_,i) => {
      const d = monthStart + pad(i+1);
      const shifts = roster.days[d];
      const duty = shifts ? coverage(shifts,numbers) : [];
      const team = people.filter(e => shifts?.[e.number]);
      const count = team.length;
      const weekend = (offset+i)%7 >= 5;
      const names = team.map(e => escapeHtml(e.name));
      const detail = names.length <= 2 ? names.join(' · ') : '';
      const bars = duty.map(([a,b]) => '<i style="left:'+a/14.4+'%;width:'+(b-a)/14.4+'%"></i>').join('');
      const text = !shifts ? 'Sem escala' : count ? count + (count===1?' pessoa':' pessoas') : 'Fechado';
      return `<button type="button" data-day="${d}" title="${names.join(' · ')}" aria-pressed="${date===d}" class="rc-day ${weekend?'rc-weekend':''} ${!shifts?'rc-blank':count?'':'rc-off'}">
        <strong>${i+1}</strong>${current===d?'<small>Hoje</small>':''}
        <span>${text}${detail?'<em>'+detail+'</em>':''}</span><b>${bars}</b></button>`;
    }).join('');
    const employee = people.find(e => e.number===editing);
    const currentHours = day?.[editing] || [[480,720],[780,1080]];
    const fields = [['Entrada',currentHours[0][0]],['Saída',currentHours.at(-1)[1]],['Início do intervalo',currentHours.length===2?currentHours[0][1]:null],['Volta do intervalo',currentHours[1]?.[0]]];
    const editor = employee ? `<form class="rc-form"><strong>${escapeHtml(employee.name)} · ${editing}</strong>
      ${fields.map(([name,m],i)=>`<label>${name}<input type="time" name="t${i}" ${i<2?'required':''} value="${m==null?'':time(m)}"></label>`).join('')}
      <small>Para turno contínuo, deixe os dois campos de intervalo vazios.</small>
      <div><button class="rc-main">Confirmar</button> <button type="button" data-rc="off">Folga</button> <button type="button" data-rc="cancel">Cancelar</button></div>
      <output role="alert"></output></form>` : '';
    const staff = [...people].sort((a,b)=>Number(!!day?.[b.number])-Number(!!day?.[a.number]));
    const slots = staff.map(e => {
      const shift = day?.[e.number];
      return `<button class="rc-person" data-person="${e.number}" type="button">
        <span><strong>${escapeHtml(e.name)}</strong> · ${e.number}${e.inQueue?'':' · Sem fila'}<small>${shift?label(shift):'Sem turno'}</small></span>
        <span>${shift?'Editar':'+ Turno'}</span></button>`;
    }).join('');
    page.innerHTML = `<section class="rc">
      <div class="rc-tools"><div><button data-rc="prev" aria-label="Mês anterior">‹</button>
        <h2>${format(date,{month:'long',year:'numeric'})}</h2>
        <button data-rc="next" aria-label="Próximo mês">›</button><button data-rc="today">Hoje</button></div>
        <select aria-label="Filtrar por fila" data-filter>${option('',queueId,'Todos os escalados')}${queues.map(q=>option(q.id,queueId,q.name)).join('')}</select>
        <button data-rc="save" class="rc-main" ${dirty?'':'disabled'}>Salvar e aplicar</button></div>
      <div class="rc-layout"><article>
        <div class="rc-grid">${['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'].map(s=>'<span>'+s+'</span>').join('')}
        ${'<div></div>'.repeat(offset)}${cells}</div>
        <p>A contagem inclui ramais sem fila na visão geral. As barras mostram apenas a cobertura das filas, das 00h às 24h.</p>
        <details><summary>Filas e áudio fora do horário</summary>
          <label>Mensagem da URA<select data-audio>${audioChoices(roster.audio)}</select></label>
          <div class="rc-checks">${config.queues.filter(q=>q.id!==roster.onCallQueue).map(q=>`<label><input type="checkbox" value="${escapeHtml(q.id)}" ${roster.queues.includes(q.id)?'checked':''}>${escapeHtml(q.name)}</label>`).join('')}</div>
          <p>A URA prioriza a equipe escalada. Se a fila estiver fechada, o plantão assume dentro dos horários configurados.</p>
        </details>
      </article>
      <aside><h3>${format(date,{weekday:'long',day:'numeric',month:'long'})}</h3>
        ${day?`<div class="rc-summary"><small>Cobertura das filas antes do plantão</small><strong>${label(ranges)||'Fechado o dia todo'}</strong>
        <small>Sem cobertura</small>${label(gaps(ranges))||'Nenhum intervalo'}</div>`:
        '<p>Dia sem escala. A URA segue as rotas habituais. Ao cadastrar um turno, todas as filas marcadas passam a seguir esta data.</p>'}
        <div class="rc-actions"><button data-rc="copy">Copiar de outra data</button> <button data-rc="close">Fechar dia</button></div>
        ${editor}<div class="rc-people">${slots}</div>
      </aside></div>
      <footer>${ordered.length?ordered.length+' dias configurados até '+format(ordered.at(-1),{dateStyle:'short'}):'Nenhum dia configurado'} · Horário de Brasília ${dirty?' · Alterações pendentes':''}</footer>
      </section>`;
    function change() {
      config.roster = roster;
      editing = '';
      render();
    }
    page.onchange = event => {
      const input = event.target;
      if (input.matches('[data-filter]')) {
        queueId = input.value;
        editing = '';
        render();
      } else if (input.matches('[data-audio]')) {
        roster.audio = input.value;
        change();
      } else if (input.matches('.rc-checks input')) {
        roster.queues = [...page.querySelectorAll('.rc-checks input:checked')].map(i=>i.value);
        queueId = '';
        change();
        page.querySelector('details').open = true;
      }
    };
    page.onsubmit = event => {
      event.preventDefault();
      const form = event.target;
      const [a,b,x,y] = fields.map((_,i)=>form.elements['t'+i].valueAsNumber/60000);
      const shift = Number.isNaN(x) && Number.isNaN(y) ? [[a,b]] : [[a,x],[y,b]];
      if (!validShift(shift)) {
        form.querySelector('output').textContent = 'Confira a ordem dos horários e os dois campos do intervalo.';
        return;
      }
      roster.days[date] = {...day,[editing]:shift};
      change();
    };
    page.onclick = async event => {
      const button = event.target.closest('button');
      if (!button || button.type==='submit' && button.form) return;
      const {rc,person,day:selected} = button.dataset;
      if (rc==='save') {
        if (!roster.audio) return setMessage('Escolha a mensagem de fora do horário.', 'error');
        page.inert = true;
        try { await saveConfig('roster'); render(); }
        catch (e) { setMessage(e.message,'error'); }
        finally { page.inert = false; }
        return;
      }
      if (rc==='off') {
        if (day) delete day[editing];
        return change();
      }
      if (rc==='close' || rc==='copy') {
        let source = {};
        if (rc==='copy') {
          const from = prompt('Copiar todos os turnos de qual dia? Use DD/MM/AAAA.');
          if (!from) return;
          source = roster.days[from.trim().split('/').reverse().join('-')];
          if (!source) return setMessage('Data sem escala. Confira o dia, mês e ano.', 'error');
        }
        if (!confirm('Substituir os turnos de todas as filas em '+format(date,{dateStyle:'short'})+'?')) return;
        roster.days[date] = structuredClone(source);
        return change();
      }
      if (selected) date = selected;
      if (rc==='today') date = today();
      if (rc==='prev'||rc==='next') date = new Date(Date.UTC(year,month-1+(rc==='prev'?-1:1),1)).toISOString().slice(0,10);
      editing = person || '';
      render();
      page.querySelector('.rc-form input')?.focus({preventScroll:true});
    };
  }
  return render;
})();
