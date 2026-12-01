# Contatos sem documento e campanha integrada — 01/12/2026

O Uai Campanhas foi ajustado para guardar contatos identificados por nome e telefone, sem inventar CPF/CNPJ. A migração `0027_contacts_without_document.sql` adiciona o tipo `none`, permite documentos nulos somente nesse tipo e exige nome. As validações de CPF/CNPJ continuam ativas. `frontend.patch` corresponde às mudanças em `src/components/lead-blocks.tsx` e `src/components/lead-editor.tsx` no checkout `C:/Users/Acer Aspire5/Desktop/campanhas/versatil`, que não possui Git próprio. O importador genérico de planilhas com CPF/CNPJ permanece com seu contrato anterior.

A importação solicitada usou somente as colunas Contato, Número do contato e Protocolo. Linhas sem esses dados foram ignoradas. Houve 667 registros preenchidos e 612 telefones distintos. Os protocolos repetidos para o mesmo telefone foram preservados juntos. Foram criados 611 contatos e reaproveitado um cadastro existente, conforme escolha expressa do usuário, sem remover histórico. A criação e o reaproveitamento foram registrados em `audit_logs`. Nenhum dado pessoal da planilha foi incluído neste repositório.

- Campanha CRM: `0ce6724d-d1ad-5b95-a37c-0c728d3c4769`, “Campanha ativa - base filtrada”.
- Campanha PBX: `camp-mx4wkxjq-u2fcs4`, vinculada ao mailing CRM e à fila `63`, Chipeira - Vendas.
- Discador em rascunho, áudio pendente, zero tentativas. Uma chamada por atendente disponível, teto de três simultâneas, uma tentativa por contato. O usuário precisa escolher o áudio antes de iniciar.
- Novos ramais devem integrar a fila 63 e ser vinculados pelos atendentes no Campanhas. A integração existente abre o atendimento ao receber o evento de conexão do PBX.

## Publicação e validação

Imagem CRM `uai-campanhas-web-yl09kg:contacts-20261201`, baseada na imagem efetivamente em execução `disponibilidade-manual`, preservando o backend da integração e os controles existentes. Fontes, frontend compilado e migração foram sincronizados em `/etc/dokploy/applications/uai-campanhas-web-yl09kg/code`. Banco preservado; backup anterior à migração e à importação em `/home/dokploy/pbx-validation/data/backups/campaign-import-GgRyofbf/campanhas.dump`.

A migração foi validada em transação revertida: múltiplos contatos sem documento aceitos; nome ausente e CPF inválido rejeitados. Build do frontend concluído. Navegador em produção confirmou campanha com 612 contatos, ficha com nome/protocolo e documento não informado, e editor compatível. O endpoint de mailing e o armazenamento do PBX confirmaram os mesmos 612 contatos, sem duplicidade, com identificadores CRM e zero tentativas. Nenhuma chamada de teste foi iniciada.
