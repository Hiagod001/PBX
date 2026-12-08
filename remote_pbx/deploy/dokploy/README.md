# PBX no Dokploy

Produção: `https://uaipbx.uaitelecom.com.br`, servidor `131.0.112.27`.
Projeto Dokploy: **PBX Uai - Producao**, app `pbx-validation-jlmjrm`.

`compose.yaml` reproduz a configuração publicada em 26/11/2026. O projeto usa
PostgreSQL 16, Asterisk 20, painel Node.js e proxy Nginx. O serviço WhatsApp roda
separadamente no mesmo servidor, no app `whatsapp-lab-8t46fo`; mantenha seus dados
de sessão e segredos próprios.

## Dados persistentes

- `/etc/dokploy/pbx-validation/data/app`: protocolos, política do histórico e estado do painel.
- `/etc/dokploy/pbx-validation/data/asterisk-config`: configuração de telefonia.
- `/etc/dokploy/pbx-validation/data/spool`: arquivos de chamada.
- `/etc/dokploy/pbx-validation/data/generated`: arquivos gerados pelo painel.
- Volume `pbx-validation-db`: banco, configurações, usuários, sessões e campanhas.
- Volumes `pbx-validation-sounds`, `pbx-validation-ast-data` e `pbx-validation-logs`: áudios e dados do Asterisk.
- Volume **local** `pbx-recordings-local-20261126`: todas as gravações, compartilhado pelo Asterisk e pelo painel.

As gravações não usam mais NFS nem dependem da VM `131.0.112.23`. A cópia antiga
continua preservada. O servidor antigo também atende outros sistemas: esta
migração não autoriza desligá-lo nem remover seus serviços.

Os caminhos `/etc/dokploy` e `/home/dokploy` apontam para os mesmos dados neste host.
Os arquivos `private/web.env` e `private/postgres.env` permanecem somente no
servidor; não os inclua no Git. Preserve os segredos existentes para manter as
sessões, autenticação e integração WhatsApp.

## Publicação e recuperação

O Compose bruto está salvo no banco do Dokploy e em
`/etc/dokploy/compose/pbx-validation-jlmjrm/code/docker-compose.yml`.
A cópia operacional fica em `/home/dokploy/pbx-validation/compose.yaml`.
Atualize essas definições juntas para uma publicação posterior não restaurar
volumes antigos. Valide com `docker compose config --quiet`; a saída completa de
`docker compose config` pode conter segredos expandidos dos arquivos de ambiente.

As imagens `uai-pbx-web:20261127-auto-update` e
`uai-pbx-asterisk:20261113-fixes2` estão no Docker deste servidor, com
`pull_policy: never`. Preserve/exporte essas imagens ao recuperar em outro host.
O código utilizado na publicação está em `/home/dokploy/pbx-validation/source`.
As redes e volumes externos devem existir antes de subir o Compose.

O Asterisk usa a rede do host. Não mantenha duas instâncias ativas no mesmo host.
O discador tem um único processo; não escale o serviço `web` com réplicas.
Antes de recriar o Asterisk, pare o painel e confirme que não há chamadas ativas.
Os serviços têm `restart: unless-stopped`, health checks e dependências de início.
O proxy preserva HTTPS, WebSocket SIP e a restrição de rede do escritório.

Backup da migração: `/home/dokploy/pbx-validation/backups/migration-local-20261126`.
Inclui dump PostgreSQL validado, configurações, Compose anterior e lista dos
734 arquivos copiados. A comparação de conteúdo da origem com o destino não
encontrou diferenças antes da troca. Os 365.827.956 bytes permaneceram no novo
volume; as permissões permitem gravação pelo Asterisk e leitura pelo painel.
O dump do banco sozinho não contém os arquivos de áudio.

## Histórico e protocolos

O início de produção foi fixado em `2026-11-26T03:00:00Z` (meia-noite de São Paulo)
em `data/app/call-history-policy.json`. Essa política impede que arquivos CSV
antigos repovoem o histórico após uma reimportação. Foram removidas 70.751 linhas
anteriores ao corte, mantendo os registros do dia, gravações e a sequência dos
protocolos. O backup anterior está em
`/home/dokploy/pbx-validation/backups/protocol-history-20261126`.

O importador interpreta os horários locais do Asterisk com `ASTERISK_CDR_TIMEZONE`
ou `TZ` (padrão `America/Sao_Paulo`) antes de gravar instantes no PostgreSQL.
O vínculo de protocolos considera o horário original do identificador Asterisk
para distinguir chamadas repetidas mesmo quando o CDR final tem horários iguais.

## Desempenho e aplicativo dos ramais

O painel mantém um cache de configuração por processo de até 1 segundo
(`PBX_CONFIG_CACHE_MS`), com cópia independente para cada leitor e invalidação
imediata ao salvar pela aplicação. Alterações diretas no banco aparecem após
esse intervalo. Usuários e sessões continuam com sua validação própria.
A inicialização do PostgreSQL é compartilhada e o esquema só recebe DDL quando
o hash de `src/postgres-schema.sql` muda. O marcador `pbx_schema_version` é
atualizado dentro de uma transação com trava de migração.

Neste host, `private/web.env` define `PBX_WEBRTC_ICE_SERVERS=[]` e
`PBX_WEBRTC_ICE_PERMIT=131.0.112.27/32`. Isso usa o caminho de mídia direto
validado na rede dos atendentes e remove candidatos de interfaces Docker sem
rota. Preserve essas definições ao regenerar `rtp.conf`. Outros ambientes devem
validar STUN/TURN e suas próprias redes antes de reutilizar os valores.
Não altera as portas RTP nem a restrição de acesso ao WebSocket.

O instalador 1.0.11 fica em `data/app/desktop-releases/UAI-PBX-Ramal-Setup.exe`.
O manifesto `latest.json` contém versão, SHA-256, tamanho e data de publicação.
A aplicação serve `/downloads/UAI-PBX-Ramal-Setup.exe` e `/api/desktop-release`
sem uma sessão administrativa; os arquivos distribuídos não incluem credenciais.
A publicação é manual e não instala atualizações automaticamente nas estações.

Backup desta manutenção: `/home/dokploy/pbx-validation/backups/launcher-performance-20261126`.
Inclui os arquivos de ambiente, Compose, RTP, dump e dados anteriores aos testes.
Para recuperar somente o painel, use a imagem e o Compose anteriores desse
backup; para desfazer a configuração de mídia, restaure também o ambiente e
`rtp.conf`, recarregando apenas `res_rtp_asterisk.so` quando não houver chamadas.
Não restaure o banco inteiro para desfazer uma atualização de interface.

## Aplicação de filas e preparação de áudios

O helper do contêiner sincroniza os áudios somente em
`/usr/share/asterisk/sounds/custom`, volume persistente compartilhado com o
Asterisk. O `astdatadir` deste ambiente é `/usr/share/asterisk`. As cópias antigas
em diretórios alternativos não são necessárias para os áudios `custom/...` e
uma delas era refeita dentro do contêiner a cada recriação do painel, causando
conversões de MP3 durante o primeiro salvamento de uma fila.

`Dockerfile.queue-apply` deriva da imagem anterior e executa
`prepare-apply-helper.cjs` sobre o helper específico do contêiner. O ajuste
preserva suas regras de permissões, trava, backup, rollback e recarga seletiva.
O build falha se encontrar uma lista de diretórios diferente da esperada.
O helper para instalações Linux fora do Dokploy permanece independente.

Validação em 26/11/2026: o aplicador em contêiner recém-criado passou de
11,035 s para 0,176 s. A recarga efetiva de `queues.conf` em produção levou
0,243 s, mantendo os cadastros e parâmetros da fila de Suporte. Um áudio novo
foi convertido nos quatro formatos de telefonia, e os arquivos temporários do
teste foram removidos. Esses tempos medem o aplicador, não o clique completo
no navegador. Backup: `data/backups/queue-apply-20261126`.

## Salvamento por módulo e permissões de áudio

O servidor passa a configuração anterior, lida sob a trava de alterações, ao
salvamento do banco. Apenas as tabelas dos módulos modificados são regravadas.
Filhos são removidos antes de seus pais e tudo permanece na mesma transação,
incluindo o snapshot. A gravação completa continua disponível para migrações e
rollback. As leituras usam uma transação somente de leitura com snapshot
consistente, sem misturar módulos de duas versões durante uma gravação.

Na comparação de três alterações reais por módulo em banco descartável no
mesmo PostgreSQL, a mediana da gravação passou de 845 para 21 ms em Ramais, de
795 para 11 ms em Troncos e de 1070 para 33 ms em Filas. URAs, Rotas, Sistema,
Segurança e Usuários também foram conferidos. Esses números não incluem o tempo
de rede e da interface. As recargas do Asterisk medidas separadamente ficaram
em 441 ms para Ramais, 407 ms para Troncos e 266 ms para URAs/Rotas.

`permissions.menus.audios` mantém o acesso às gravações de chamadas.
`permissions.menus.ivrAudios` controla a biblioteca de áudios da URA, em
`/audios-ura`. A nova permissão não é concedida automaticamente a usuários
antigos. Administradores continuam com acesso total. O acesso a Relatórios
não libera a reprodução ou o download de gravações sem a permissão Gravações.
O Discador pode selecionar os áudios existentes para campanhas, mas seu botão
de envio e as operações da biblioteca exigem a permissão Áudios da URA.

Os títulos Telefonia e Administração somem quando todos os seus itens estão
ocultos. O painel de usuários apresenta as duas permissões separadamente.
Recarregue a página após publicar para carregar o novo menu.
Backups e medições: `data/backups/menu-save-20261126`.

## Reconexão dos ramais

O launcher 1.0.12 e o telefone do navegador usam `sip-recovery.js`. Quando o
WebSocket cai, reconectam o mesmo agente SIP e confirmam um novo registro,
preservando as sessões de chamada existentes. As tentativas continuam com
esperas crescentes até aproximadamente 30 segundos, com pequena variação
entre estações. O retorno da rede ou do computador antecipa a tentativa.

Uma verificação a cada cinco segundos detecta estados desconectados; a cada
45 segundos, um novo REGISTER precisa receber confirmação do servidor. Isso
também detecta conexões que parecem abertas, mas pararam de responder. Somente
essa confirmação permite indicar Online. O transporte mantém o keepalive de
20 segundos. Sair do ramal cancela as tentativas e invalida respostas antigas;
uma sessão expirada ainda exige autenticação, preservando o controle de acesso.

Validação em 26/11/2026: 24 testes do launcher e 188 testes do servidor passaram
(três integrações condicionais não foram executadas). Nove testes do controlador
também passaram na imagem Linux. O executável Windows empacotado passou pelos
13 cenários de chamadas internas, incluindo recuperação durante conversa,
RTP nos dois sentidos, pausa, transferência assistida e logout. O navegador
passou pelos testes de desconexão, retorno da rede, recuperação durante chamada
e saída, com ramais temporários 9971–9973, sem chamadas externas. Esses cenários
validam a recuperação; não provam a causa de toda interrupção de rede.

Instale a versão 1.0.12 nas estações para receber a correção no aplicativo.
O instalador não substitui aplicativos que já estão abertos. Backups e logs
da publicação: `data/backups/ramal-reconnect-20261126`.

## Atualização automática do aplicativo

A versão 1.0.13 acrescenta o atualizador do launcher. É necessário instalar
essa versão uma vez nas estações que usam 1.0.12 ou anteriores. Depois, o
aplicativo verifica novas versões cerca de 30 segundos após abrir e a cada
duas horas. Baixa em segundo plano e aguarda um minuto sem chamada antes de
instalar e abrir novamente. Uma falha de rede mantém o telefone disponível
e agenda outra verificação em 15 minutos. Também há uma opção de verificação
manual nas configurações.

A instalação exige atividade recente da janela, ausência de chamadas no
servidor e uma última confirmação do telefone. A janela então bloqueia novas
chamadas e desregistra SIP antes da instalação. Não usa instalação automática
ao fechar o Windows. Uma sessão válida pode ser retomada após a atualização,
usando o cookie existente: o marcador local contém apenas versão, horário
e uma indicação de sessão, sem senha. Fechar e abrir normalmente mantém o
comportamento anterior de pedir login.

O feed público é `/updates/latest.yml`. Instaladores e blockmaps ficam em
`/updates/<versao>/UAI-PBX-Ramal-Setup.exe` e `.exe.blockmap`, com cache por
versão. O feed não é armazenado em cache. Downloads aceitam Range; o cliente
confere SHA-512 e não permite downgrade. A publicação também verifica
SHA-256, tamanho e imutabilidade de uma versão já existente.

Para as próximas correções:

1. Incremente a versão do launcher e execute `npm run dist`.
2. Transfira o conteúdo de `dist-installer/updates` para um diretório privado
   de staging no volume de backups do PBX, legível pelo usuário 1001.
3. No contêiner web, como `1001:1001`, execute
   `node scripts/publish-desktop-release.js <diretorio-de-staging>`.
4. Confira `/api/desktop-release`, `/updates/latest.yml` e o download da
   versão. Os arquivos são preparados antes de o feed mudar. Não reutilize
   uma versão para um executável diferente e preserve as versões anteriores
   para os downloads diferenciais.

Esse fluxo de publicação não recarrega o Asterisk nem altera configurações,
usuários ou chamadas. Backups desta implantação ficam em
`data/backups/auto-update-20261127`.
### Redes SIP permitidas no aplicativo e no navegador

O roteador WebSocket do Traefik lê a lista de redes salva em **Segurança → Redes SIP permitidas**. O serviço do host `pbx-sip-wss.service` normaliza IPs e redes IPv4/IPv6 e publica a configuração de `/ws` por substituição atômica no provedor de arquivos do Traefik. Uma lista vazia bloqueia novas conexões. Alterações valem para novas conexões e reconexões. As portas SIP nativas continuam sob as regras de firewall do host.

Na instalação do host Dokploy, a partir deste diretório, execute:

```sh
install -D -m 644 sync-sip-wss.py /usr/local/lib/uai-pbx/sync-sip-wss.py
install -m 644 pbx-sip-wss.{path,service} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now pbx-sip-wss.path pbx-sip-wss.service
```

O arquivo `/etc/dokploy/traefik/dynamic/pbx-sip-networks.yml` contém apenas as redes e a definição do roteador. O contêiner web não precisa de acesso de escrita às configurações do Traefik.

### Captura de chamadas em espera

No host Dokploy, execute `bash install-queue-capture.sh` a partir deste diretório durante a instalação. O script cria a conta local do Asterisk e habilita o socket privado usado pelo painel. O serviço recebe apenas a fila, o canal em espera e o ramal de destino. O dialplan gerado por esta versão precisa estar aplicado para que o ramal toque e a chamada retorne à fila se ele não atender.

Para conferir o serviço no host, use `systemctl status pbx-queue-capture.socket`. Para conferir o destino no Asterisk, use `dialplan show 723@pbx-capture-target`, substituindo 723 pelo ramal cadastrado.

### Publicação dos cadastros simplificados — 30/11/2026

A versão `uai-pbx-web:20261130-cadastros` altera somente `public/app.js`, `public/index.html` e `public/workspace.css`. Esses arquivos foram publicados com substituição atômica no contêiner existente e conferidos por hash na URL pública, sem reiniciar serviços durante as chamadas. A imagem completa ficou configurada nos dois arquivos Compose e no Dokploy para as próximas recriações.

Até a próxima recriação, a identificação da imagem do contêiner continua indicando `20261130-auditoria-v2`, mas seus arquivos públicos correspondem à versão `cadastros`. Confira também a imagem desejada no Compose e os hashes dos arquivos antes de preparar outra publicação. O registro e o caminho do backup estão em `/home/dokploy/pbx-validation/releases/cadastros-20261130/PUBLICATION.txt`.

### Permissão global de pausas — 30/11/2026

`Pausar e retomar atendentes` autoriza todos os ramais no Monitor de Filas, inclusive novos ramais. As seleções de ramais e setores continuam limitando apenas intervenção e escuta de chamadas. O acesso ao menu Monitor de Filas permanece obrigatório. Pausas vencidas continuam exigindo administrador; as proteções contra pausa durante ligação e retomada de uma pausa desatualizada permanecem ativas.

A imagem `uai-pbx-web:20261130-pausa-global` parte de `cadastros` e inclui `server.js`, `public/app.js` e `public/index.html`. A publicação recria somente o serviço web, após verificar ausência de chamadas ativas, mantendo o Asterisk em execução. Os testes de regressão estão em `tests/global-pause-permission.test.js`.

### Supervisão global e liberação delegada de pausa vencida — 30/11/2026

A versão `uai-pbx-web:20261130-supervisao-global` substitui `pausa-global`. A permissão `releaseExpiredPauses` permite liberar pausas que ultrapassaram o limite, independentemente de `managePauses`, para qualquer ramal. Ela exige acesso ao Monitor de Filas e fica desabilitada por padrão para usuários não administradores. Administradores mantêm o acesso. A liberação exige o identificador da pausa atual; alterações concorrentes continuam rejeitadas. O evento de auditoria identifica a liberação de pausa vencida.

`interveneCalls` passa a autorizar todos os ramais e filas, inclusive se houver seleções antigas de ramais ou setores. As seleções permanecem apenas para escuta sem intervenção; quando a intervenção está habilitada, ficam ocultas no editor sem apagar seus valores. O acesso a Gravações continua necessário para a escuta. Gestores de usuários não podem conceder a nova liberação sem possuí-la.

A imagem parte de `pausa-global`, atualiza somente o backend e os arquivos públicos envolvidos, e não exige migração de dados. Recrie somente o serviço web, sem chamadas ativas, e preserve o Asterisk em execução.

### Auditoria de operações, pausas vencidas e gravações — 30/11/2026

A imagem `uai-pbx-web:20261130-auditoria-completa` amplia o registro das operações do PBX:

- Todas as requisições POST/PUT/PATCH/DELETE em `/api` passam por um registrador central, inclusive ações futuras. Operações já registradas com detalhes não geram uma segunda entrada de sucesso. Falhas e acessos negados ficam identificados com método, destino, usuário ou login informado, endereço, resultado e identificador da requisição.
- Login, logout, troca de senha, comandos dos ramais, envio de áudios, aplicação de configurações e novas tentativas de campanha deixam rastros. Exportações, acesso aos áudios e negativas de permissão em consultas também são registrados. Consultas automáticas de atualização não geram um evento por segundo.
- As alterações salvas mantêm valores anteriores/posteriores, incluindo pontuação, posições dos cards, configurações e listas de contatos das campanhas. Mudanças de credenciais são indicadas sem registrar senha, hash, token ou cookie. A auditoria continua protegida pela permissão própria.
- Cliques, navegação e alterações de campos no painel/navegador são eventos declarados pela interface, separados do resultado confirmado no servidor. Valores de rascunhos não são enviados. Esses eventos dependem do navegador conectado; não representam prova de que a operação foi concluída.
- A liberação de pausa usa a pausa efetivamente alterada dentro da exclusão mútua. Registra gestor, ramal/nome, motivo, início, limite, prazo, instante de liberação, duração e segundos excedidos.
- Novas solicitações de escuta/download registram protocolo, identificador da chamada, ramal, origem/destino e nome do arquivo. A auditoria abre o player existente e revalida a permissão de Gravações. Uma solicitação ao arquivo de áudio não prova que ele foi ouvido inteiro; requisições de trechos podem gerar novas entradas.

A consulta agora usa paginação e filtros no PostgreSQL, sem limitar a pesquisa aos últimos 500 eventos. Sem banco disponível, o registrador preserva eventos em `data/audit-journal.ndjson`, serializando as gravações e sem descartar os anteriores. A consulta inclui esse diário local. Se o banco não responder, a tela avisa que está mostrando somente a parte local. O legado `recording-audit.json` é preservado; nenhuma limpeza de auditoria é executada nesta publicação.

A cobertura começa nesta versão; registros históricos não ganham dados que nunca foram coletados. Ações diretas no Linux/PostgreSQL, eventos internos da operadora e comandos SIP que não passam pela API/interface do painel exigem seus próprios logs de infraestrutura/telefonia. Esta camada não é uma garantia de captura de cada interação em qualquer aplicativo externo.

### Auditoria de ações efetivas e identificação SIP — 30/11/2026

A imagem `uai-pbx-web:20261130-auditoria-foco` substitui `auditoria-completa`. Remove a coleta de cliques, abertura de menus e rascunhos. O endpoint antigo de telemetria responde 204 sem gravar, inclusive para abas antigas; os eventos históricos de navegação ficam ocultos na consulta e na contagem, preservados no armazenamento. Operações salvas, pausas, liberações, escuta, downloads e falhas/negativas de operações continuam auditados.

Os eventos SIP passam a identificar contas, ramais do navegador, troncos e IP remoto. Desconexão não é sucesso de registro; autenticação aceita não comprova registro ativo. Falhas internas como `Function IF not registered` são classificadas como telefonia/sistema, sem atribuição fictícia a ramal.

O gerador mantém `func_logic.so` e `res_security_log.so` carregados. O script `enable-sip-logging.py`, específico deste ambiente, faz backup dos arquivos persistentes, habilita o canal `security.log => security` e carrega os módulos sem reiniciar Asterisk. Deve ser executado no host como root ao instalar a correção em um ambiente ainda não ajustado. Os arquivos persistentes ficam em `/etc/dokploy/pbx-validation/data/asterisk-config`; backups em `/home/dokploy/pbx-validation/data/backups/sip-logs-*`. A publicação do web não exige migração de dados.

Validação: testes automatizados de autorização, sanitização, pausa vencida, diferenciação de sucesso/falha, alteração de uma vírgula e filtros SQL; fluxo local com 560 gravações concorrentes, pesquisa histórica, liberação real da pausa na API isolada e reprodução de áudio de teste pela auditoria. Publicação somente do web, sem chamadas ativas e sem reiniciar Asterisk.

### Exclusão imediata de usuários — 01/12/2026

O botão Remover confirma e persiste a exclusão pela API de usuários existente antes de retirar a conta da lista. Em caso de falha, o cadastro permanece visível; não é mais necessário salvar separadamente depois de excluir. Um cadastro novo ainda não salvo é apenas descartado. Durante o salvamento, os controles ficam bloqueados e respostas antigas de carregamento da lista são ignoradas. Autorizações, proteção da conta `admin` e auditoria permanecem no backend existente.

A imagem desejada `uai-pbx-web:20261201-exclusao-usuarios` parte de `20261130-auditoria-foco` e altera apenas `public/app.js` e `public/index.html`. Os arquivos foram publicados atomicamente no web em execução e conferidos por hash na URL pública, sem reiniciar serviços enquanto havia chamadas ativas. Compose canônico, espelho e Dokploy apontam para a nova imagem para futuras recriações. Até a próxima recriação, a identificação do contêiner indica a imagem antiga, mas os arquivos públicos já correspondem à nova versão. Consulte `/home/dokploy/pbx-validation/releases/exclusao-usuarios-20261201/PUBLICATION.txt` para o backup e estado de publicação.

Validação: três testes de regressão para persistência, falha, duplicação e respostas atrasadas; teste local com navegador e API real isolada para cancelar, simular falha, excluir pela lista/editor, recarregar, preservar demais usuários e conferir auditoria. Nenhuma conta real foi excluída como teste.

### Rascunho sem áudio e bloqueio curto de login — 01/12/2026

A imagem `uai-pbx-web:20261201-campanha-rascunho` parte de `exclusao-usuarios`. A API permite salvar campanha SIP com áudio ainda não escolhido, exibe o aviso de áudio pendente no painel e mantém o bloqueio de início quando o áudio não existe. Áudios não vazios inválidos continuam rejeitados no salvamento. A janela dos dois limitadores de login do painel (rede e usuário) foi reduzida de 15 minutos para 60 segundos, mantendo 100 falhas por rede e 20 por usuário, com sucessos excluídos da contagem. Os limitadores do login dos ramais permanecem independentes. A recriação somente do web limpou os bloqueios temporários anteriores, inclusive da conta informada pelo usuário, sem alterar senhas.

A publicação verificou ausência de campanhas em execução e preservou o Asterisk; chamadas em curso continuam sob o processo de telefonia independente. Compose, espelho e Dokploy apontam para a mesma imagem. O backup final é `/home/dokploy/pbx-validation/data/backups/campanha-rascunho-9TEUBqM4`. A imagem candidata foi reconstruída após detectar cache incorreto do arquivo HTML com mesmo tamanho e data; conferir hashes do conteúdo da imagem antes de usar um contexto extraído com timestamps fixos.

Testes de rota verificaram que rascunho sem áudio é salvo, mas não inicia, e que áudio inválido continua rejeitado. Teste HTTP isolado confirmou bloqueio na 21ª tentativa inválida com `Retry-After` de no máximo 60 segundos. A importação integrada ao Uai Campanhas está documentada em `integrations/campanhas/contacts-without-document/README.md`.

## Compressão HTTP

O proxy Nginx (`/etc/dokploy/pbx-validation/nginx.conf`, montado como
`conf.d/default.conf`) deve ter, dentro do bloco `server` do painel, as mesmas
diretivas `gzip` de `deploy/nginx/uaipbx.uaitelecom.com.br.conf`. Elas reduzem o
`app.js`, os CSS e as respostas JSON para cerca de um quinto do tamanho. Valide
com `nginx -t` e aplique com `nginx -s reload`, que não derruba conexões SIP/WSS
abertas.
