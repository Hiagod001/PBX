// UI intentions supplement the authoritative server audit. No field values or passwords are collected.
(function () {
  let queue=[],timer=null,sending=false;
  const authenticated=()=>typeof state!=='undefined' && (state.user||state.extensionSession);
  async function flush() {
    clearTimeout(timer);timer=null;
    if(sending||!queue.length||!authenticated())return;
    const entries=queue.splice(0,20);sending=true;
    try {await fetch('/api/audit/activity',{method:'POST',credentials:'same-origin',keepalive:true,headers:{'Content-Type':'application/json'},body:JSON.stringify({entries})});}
    catch { /* Server-side action auditing remains authoritative if the browser is offline. */ }
    finally {sending=false;if(queue.length)timer=setTimeout(flush,300);}
  }
  function enqueue(kind,label) {
    if(!authenticated()||!label)return;
    queue.push({kind,label:String(label).replace(/\s+/g,' ').trim().slice(0,160),page:location.pathname.slice(0,100)});
    if(queue.length>=20)flush();else if(!timer)timer=setTimeout(flush,500);
  }
  document.addEventListener('click',event=>{
    if(!event.isTrusted)return;
    const control=event.target.closest('button,a[href]');if(!control)return;
    enqueue(control.hasAttribute('data-tab')?'navigation':'click',control.getAttribute('aria-label')||control.getAttribute('title')||control.textContent);
  },true);
  document.addEventListener('change',event=>{
    if(!event.isTrusted||!event.target.matches('input,select,textarea'))return;
    const control=event.target;
    const field=control.dataset.field||control.dataset.key||control.dataset.userField||control.dataset.userPermission||control.dataset.userMenu||control.name||control.id||'Campo';
    enqueue('change',`Editou campo (rascunho): ${/password|secret|senha|token/i.test(field)||control.type==='password'?'Credencial protegida':field}`);
  },true);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flush()});
  window.addEventListener('pbx:audit-navigation',event=>enqueue('navigation','Abriu menu: '+event.detail));
  window.addEventListener('pagehide',flush);
})();
