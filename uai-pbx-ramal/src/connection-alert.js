(function(root) {
  const messages = {
    offline: "Ramal sem conexão",
    rejected: "Registro do telefone recusado",
    expired: "Sessão encerrada. Entre novamente.",
    login: "Acesso ao ramal recusado",
    unavailable: "Não foi possível conectar ao servidor"
  };
  function create({render, notify, busy, setTimer=setTimeout, clearTimer=clearTimeout}) {
    let timer, repeat, incident, connected=false, acknowledged=false, sounding=false;
    function reset() {
      clearTimer(timer);
      clearTimer(repeat);
      timer=repeat=null;
      if (incident) { render(null); notify(null); }
      incident=null;
      sounding=false;
      acknowledged=false;
    }
    function ring() {
      if (!incident || acknowledged) return;
      const allowed = !busy();
      if (allowed !== sounding) {
        sounding = allowed;
        notify(allowed ? incident : null);
      }
      repeat=setTimer(ring,1000);
    }
    function alert(kind, number) {
      if (!messages[kind]) return;
      clearTimer(timer);
      timer=null;
      const first=!incident;
      if (incident === kind) return;
      incident=kind;
      render({title:messages[kind], number, acknowledged});
      if (first) ring();
    }
    return {
      alert,
      status(status,number) {
        if (!number || status==="online") {
          connected=Boolean(number);
          reset();
        } else if (!incident && timer==null) {
          timer=setTimer(()=>alert("offline",number),connected ? 4000 : 12000);
        }
      },
      acknowledge() {
        acknowledged=true;
        sounding=false;
        clearTimer(repeat);
        notify(null);
      },
      suspend() {
        sounding=false;
      }
    };
  }
  root.ConnectionAlert={create,messages};
  if (typeof module!=="undefined") module.exports=root.ConnectionAlert;
})(typeof window!=="undefined" ? window : {});
