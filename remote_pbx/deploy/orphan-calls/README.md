# Proteção contra chamadas residuais

`pbx-orphan-calls.service` protege ramais SIP desconectados com mídia parada.
`pbx-whatsapp-calls.service` trata pontes AudioSocket cujo **mesmo job** do
WhatsApp já foi encerrado. Ambos funcionam fora do processo web.

O segundo serviço consulta o arquivo de resultados do gateway, somente leitura,
a cada 15 segundos. Exige encerramento há pelo menos 15 segundos, duas
observações, o mesmo canal e UniqueID e uma nova confirmação antes do hangup.
Não encerra chamadas por duração, silêncio, erro de leitura ou registro ausente.
Não modifica fichas, pausas ou disponibilidade gerencial do Uai Campanhas.

Instalar `guard.py` e `whatsapp_guard.py` em `/opt/pbx-orphan-calls/`.
O serviço usa UID 100 (dono do socket Asterisk), sem root nem acesso ao Docker.
O diretório do gateway deve permitir **somente travessia** ao UID 100 por ACL
(equivalente a `setfacl -m u:100:--x /home/dokploy/whatsapp-lab/data`).
`gateway-calls.json` é publicado atomicamente com modo 0644 pelo gateway;
o bind deve ser do diretório, pois um bind do arquivo perderia atualizações.
Não alterar o dono nem tornar o diretório público. A unit restringe o mount a
somente leitura e o acesso de rede a sockets Unix.

Verificar: `systemctl status pbx-whatsapp-calls` e
`journalctl -u pbx-whatsapp-calls`. Cada recuperação identifica canal,
UniqueID e solicitação; erros suspendem decisões até uma leitura válida.
Rollback: parar/desabilitar somente esta unit e restaurar a ACL anterior.

Testes: `python -m unittest discover -s deploy/orphan-calls -p 'test*.py'`.
