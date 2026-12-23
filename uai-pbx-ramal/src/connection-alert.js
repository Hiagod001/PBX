(function(root) {
  const messages = {
    offline: "Ramal sem conexão",
    rejected: "Registro do telefone recusado",
    expired: "Sessão encerrada. Entre novamente.",
    login: "Acesso ao ramal recusado",
    unavailable: "Não foi possível conectar ao servidor"
  };
  function create({render, notify, busy, setTimer=setTimeout, clearTimer=clearTimeout}) {
    let timer, repeat, incident, connected=false, acknowledged=false;
    function reset() {
      clearTimer(timer);
      clearTimer(repeat);
      timer=repeat=null;
      if (incident) { render(null); notify(null); }
      incident=null;
      acknowledged=false;
    }
    function ring() {
      if (!incident || acknowledged) return;
      if (!busy()) notify(incident);
      repeat=setTimer(ring,60000);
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
        clearTimer(repeat);
        notify(null);
      }
    };
  }
  root.ConnectionAlert={create,messages};
  if (typeof module!=="undefined") module.exports=root.ConnectionAlert;
})(typeof window!=="undefined" ? window : {});
