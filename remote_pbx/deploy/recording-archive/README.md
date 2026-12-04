# Arquivo de gravações no TrueNAS

O serviço copia gravações concluídas para uma conta FTP exclusiva, pela rede interna. Não modifica o Asterisk, não monta o NAS no caminho de gravação e nunca remove arquivos locais. A reprodução e os protocolos continuam usando os arquivos locais.

Arquivos abertos pelo processo de telefonia ou alterados nos últimos 120 segundos são ignorados. O envio usa arquivo temporário, leitura de volta com SHA-256 e renomeação após conferir. Um índice SQLite registra apenas as cópias verificadas. Uma falha de rede não afeta ligações; o timer tenta novamente. Arquivos com conteúdo alterado recebem outro nome, preservando a versão anterior no NAS. A estrutura de subpastas, incluindo faixas de supervisão, é mantida.

Instalar archive.py em /opt/pbx-recording-archive, os units em /etc/systemd/system e a configuração privada em /etc/pbx-recording-archive/config.json (root:root, 0600). Campos: host, port, username, password, source, state, remote_root, min_age_seconds, max_files, max_run_seconds, max_bytes_per_second. Nunca versionar a configuração com credenciais.

Verificação: systemctl status pbx-recording-archive.timer; journalctl -u pbx-recording-archive.service; /var/lib/pbx-recording-archive/status.json. O índice state.sqlite associa o caminho original, tamanho, hash e caminho remoto. Os nomes remotos incluem parte do hash para preservar versões. Retenção/exclusão local não foi habilitada.

Para suspender o envio: systemctl disable --now pbx-recording-archive.timer; systemctl stop pbx-recording-archive.service. Isso não interrompe a telefonia nem remove gravações.

O NAS também recebe gravacoes/index.json com nome original, caminho remoto, tamanho e SHA-256 para recuperação independente da VM. A pasta .supervision é preservada; marcadores técnicos .end não são áudios e não entram no arquivo.
