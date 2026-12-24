# 📍 ONDE PAREI

Ponto de retomada de cada frente. Fica no git, então vale em qualquer máquina (a memória do Claude não).
Uma seção por frente ativa. Data absoluta em cada uma. Curto: o que está em andamento e o próximo passo exato.
O detalhe técnico fica no CLAUDE.md e em `docs/`; aqui só o que falta fazer.

**Regra:** quando o Juan avisar que vai encerrar, o Claude reescreve a seção que mexeu antes de terminar.
Ao abrir uma sessão nova, ler este arquivo e conferir contra o `git log` (o que já foi feito sai daqui).

Quadro: Escritório do 360, prefixo `[REDE-NEUTRA]` (os cards T-xxx são do Kanban antigo, congelado em 2026-12-10).

Legenda dos três fatos: **commitado** (SHA no git) · **no ar** (conferido no servidor) · **validado** (o Juan conferiu).
"Não sei" = não foi conferido no servidor. As seções de 2026-11-23 foram feitas só pelo git e pelos docs; as de 2026-12-24, com acesso ao servidor.

---

## Estado do repositório e do deploy — atualizado em 2026-12-24

**Em andamento:** nada sendo codado. O portal passou a recusar comando de escrita vindo de outro endereço (card D-0951).

- **Commitado:** `ebd0594`, no ramo `claude/project-thread-tj04vv`, enviado.
- **No ar** desde 2026-12-24 ~11:45 (antes: `27c9d37`), sem migration. Conferido no Chrome em produção: a página do roteador
  recebe 403, o portal grava, a leitura funciona. Rollback: `27c9d37`; dump de antes do deploy em
  `/opt/rede-neutra-backups/rede_neutra_20261224_1442.sql.gz`.
- **Validado pelo Juan:** não. Falta uma gravação comum com um parceiro logado.
- **Testes:** 384 passaram. No notebook, rodar com `--maxWorkers=3` (~7 min); em paralelo total estoura o tempo.

**Servidor (conferido em 2026-12-24):** `179.106.108.39`, `/opt/rede-neutra`, no ramo `claude/project-thread-tj04vv`, commit
`ebd0594`. Tudo o que este arquivo cita como commitado até 2026-11-09 está nele. Deploy manual pelo `deploy/update.sh`, que
puxa o ramo em checkout. Disco em 71%. Há `.env.bak` e `.env.save` não versionados na pasta.

**O `main` está parado** em `9533821` (2026-10-06), 161 commits atrás do ramo que está em produção.

**Próximo passo exato:**
1. Juan valida o D-0951. Sem retorno, a regra das 48h vale a partir de 2026-12-26 ~11:45.
2. Juan decide o destino do ramo: merge no `main` (e o servidor passa a seguir o `main`) ou manter como está.
3. Juan decide os defeitos do portal listados no card D-0907 (relatório no repo `speed-core`, commit `539e753`).
4. Desligar o GitDoc no `.vscode/settings.json`, que ainda tem `"gitdoc.enabled": true`. No notebook a extensão não está
   instalada; no PC da mesa, não conferido.

---

## Página do roteador direto no Speed Core — 2026-12-24 (card D-0915; `docs/CONTRATO-SPEED-CORE-PAGINA-ONU.md`)

**Em andamento:** código pronto no ramo `portal/pagina-onu-core`, **desligado** (`WEB_ACCESS_MODE=wiki`). Não está no ar nem
validado. Prazo: 2027-01-04, quando as ONUs da rede neutra começam a sair do ACS do OLTCloud e o botão atual para nelas.

**Próximo passo exato:** esperar o Speed Core ligar a página (a ordem está no `ONDE_PAREI.md` do repo `speed-core`) e então
seguir "Ligar" no contrato.

**Defeito antigo achado no caminho, não corrigido (card D-0957):** a Wiki pode devolver uma etapa em `sem_confirmacao`, que o
`snapshotSchema` (`integrations/wiki-actions.ts`) não aceita. O bloqueio ou desbloqueio fica "executando" para sempre no
portal, e o cliente não aceita outra operação do mesmo tipo.

---

## Queda de 2026-11-05 a 2026-11-09 e correções — atualizado em 2026-12-24

**O que houve (fonte: comentários nos commits):** o Postgres parou e não voltou sozinho (sem `restart:`), a API
ficou em loop e o portal ficou fora de 2026-11-05 a 2026-11-09. No mesmo período o backup gravou `.gz` vazios de
20 bytes, e o nginx ficava em 502 depois de reinício da API, por guardar o IP antigo.

| Correção | Commitado | No ar (conferido no servidor em 2026-12-24) |
|---|---|---|
| `restart: unless-stopped` no `db` | `f9a3908` | sim, nos 4 contêineres |
| nginx resolve a API a cada 10 s | `0fb562f` | sim (`resolver ... valid=10s` no contêiner `web`) |
| backup sem pipe, recusa dump incompleto | `27c9d37` | sim: um dump por dia, ~600 KB, nenhum vazio na pasta |

Os erros no fim do `backup.log` são de novembro; o arquivo não muda desde 2026-11-09. Restaurar um dump: não testado.

**Próximo passo exato:**
1. Cópia do backup para fora da VM: não sei se existe (pendência de `docs/DEPLOY.md` "Go-live" item 6).
2. Alerta de portal fora do ar: 4 dias sem ninguém perceber. Se o Zabbix monitora o portal: não sei.

---

## Validações em produção que faltam — atualizado em 2026-11-23

Em 2026-12-24: os commits desta tabela estão todos no servidor (leia "sim" onde a coluna "No ar" diz "não sei"). A
validação de cada item não foi refeita.

Piloto com o parceiro JHV em produção desde 2026-10-21 (`docs/modulos/contrato-e-ativacao.md` "Primeiro cliente JHV de ponta a ponta";
clientes reais 33752, 33766, 33770, 33771-JHV citados em `SpeedWiki/docs/modulos/rede-neutra.md`).

| Item | Commitado | No ar | Validado | Fonte |
|---|---|---|---|---|
| Troca de Wi-Fi: senha nova conectando num celular depois de religar a ONU; fluxo do técnico no painel de liberar ONU (só testado em ONU já instalada) | `37ac8f5` | sim em 2026-10-26 (doc) | parcial | `modulos/clientes-e-suporte.md` Wi-Fi, "Ainda não provado" |
| Abrir a página do roteador em modelos além do HG8145V5 | `ef08e9b` | sim em 2026-10-30 (doc) | só HG8145V5 (33766-JHV) | `modulos/clientes-e-suporte.md`, `CONTRATO-WIKI-V3-ACESSO-WEB.md` |
| Redesenho dos painéis: conferir em produção | `5c15627` | não sei | não | `modulos/paineis-e-admin.md` "falta conferir em produção depois do deploy" |
| Nova tentativa após `falha_provisionamento` (portal) | `694dac6`, `e4f07c2` (2026-10-29) | não sei | não sei | `modulos/contrato-e-ativacao.md` (contrato v2 não cita a nova tentativa); Wiki: `rede-neutra.md` 29/10 |
| Ver o painel do parceiro (admin como supervisor, só leitura) | `c828666` | não sei | não | `modulos/paineis-e-admin.md` (29 out, só Chrome headless) |
| Bloqueio: sessão PPPoE cai e não volta no NE40 | `cc3eab1` | sim (validado 22 out sem PPPoE) | parcial | `modulos/clientes-e-suporte.md` bloqueio, "Ainda não confirmado" |
| Ativação com configuração completa: tela não conferida no navegador | `b9a296c` | não sei | não | `modulos/contrato-e-ativacao.md` (23 out) |

**Próximo passo exato:**
1. Juan escolhe, com o JHV, uma instalação nova para testar o fluxo do técnico (Wi-Fi no painel de liberar ONU).
2. Conferir os painéis redesenhados e o "Ver painel do parceiro" no portal de produção.

---

## Go-live e operação — atualizado em 2026-11-23

Lista de `docs/DEPLOY.md` "Go-live" e `docs/RESUMO-PARA-WIKI.md` §4.6. Conferido no servidor em 2026-12-24 só onde está dito; o resto: não sei.
- **`MFA_REQUIRED` está `false` em produção** (2026-12-24); o go-live pede `true`. Decisão do Juan.
- Conta de teste `testejuan@teste.com`: trocar senha ou desativar; cancelar reservas dela.
- `sshd_config.d/10-senha.conf` (senha no SSH) ainda existe (2026-12-24). Apagar se a 22 for aberta (`docs/DEPLOY.md` §1).
- Backup fora da VM e monitoramento no Zabbix.
- `*_MODE`: os cinco estão em `wiki` no contêiner `api` (2026-12-24).

---

## Decisões em aberto — atualizado em 2026-11-23

Fonte: `docs/CONTEXTO.md` §10 e `docs/RESUMO-PARA-WIKI.md` §4.4–4.5 (de 2026-10-16; podem estar parcialmente resolvidas).
- Juan: cobrança no fechamento do portal (mês cheio ou proporcional na ativação e no cancelamento); board e colunas
  do Kanban dos chamados; origem do nome e senha do Wi-Fi na ativação (`docs/modulos/contrato-e-ativacao.md`, 23 out).
- Diretoria: SLA por tipo de chamado, preço fixo ou degressivo, fotos obrigatórias, WhatsApp no piloto, indicadores.
- Voalle: vincular os 4 planos (serviços 00229, 00232, 00233, 00332) a um tipo de contrato.
- Ficaram para depois no front: mapa colorido por ocupação, ocupação por região no painel da Speed, listas com painel lateral.

**Riscos vistos:**
- ~~Docs desatualizados (RESUMO-PARA-WIKI com modos em `off`, "sem commit ainda" no redesenho, `CONTEXTO.md` acima de 50 KB,
  README "Ainda não feito" velho)~~: corrigidos em 2026-11-23 (card T-013, sem commit). O diário do §6 foi para `docs/modulos/`;
  o valor real dos `*_MODE` continua "conferir no servidor".
