# Abrir a página do roteador direto no Speed Core

Escrito em 2026-12-24 (card 360 D-0915, decisão `98a17c68`). **Desligado por padrão:** `WEB_ACCESS_MODE=wiki`. O contrato
do lado de lá está em `docs/modulos/pagina-onu.md`, no repo `speed-core`.

**Por que mudou:** a rota da Wiki (`CONTRATO-WIKI-V3-ACESSO-WEB.md`) usa o ACS do OLTCloud, e as ONUs da rede neutra saem
dele entre 2027-01-04 e 2027-01-14. O Speed Core tem o ACS novo, então o portal fala com ele, sem a Wiki no meio.

## Como funciona

| Chamada | Resposta |
|---|---|
| `POST {SPEED_CORE_URL}/api/rede-neutra/{parceiro}/clientes/{login}/pagina`, corpo `{ "solicitante" }` | 201 `{ url, expira_em }` |
| `DELETE` no mesmo endereço | `{ encerrada }` |

As duas pedem `Content-Type: application/json`, inclusive o `DELETE`, que não tem corpo.

Autenticação: `Authorization: Bearer` com o token de serviço, que só faz isso e só vale vindo do IP deste servidor
(`179.106.108.39`). Para a tela nada muda: mesmas rotas do portal, mesmo botão, mesmos avisos.

- **Quando ainda vai para a Wiki:** só se o Speed Core responder `onu_sem_acs` ou `login_desconhecido`, isto é, a ONU ainda
  não está com ele. Falha de rede ou tempo esgotado **não** cai para a Wiki: a página pode ter sido aberta, e a Wiki
  trocaria a senha da ONU no meio.
- **Encerrar:** primeiro no Speed Core; se a sessão não era dele, na Wiki.
- **Cliente bloqueado:** a Wiki recusava; o Speed Core não sabe de bloqueio. Por isso o portal confere antes, em
  `POST /v3/clientes/status` da Wiki (`bloqueio.ativo`): é o mesmo registro que ela consulta na rota dela. Se a Wiki
  não responder, não abre (`situacao_nao_confirmada`). Consequência: sem a Wiki no ar, a página não abre. O
  OLTCloud fora do ar não impede. Quando o bloqueio
  sair da Wiki, trocar esta fonte.
- **401, e 403 que não seja `login_de_outro_parceiro`,** são configuração nossa (token vencido, IP não liberado): a tela diz
  "não deu para abrir agora" e o motivo fica no log do contêiner da API (`[acesso-web] abrir: …`); o `api_call_log` só tem o
  status.
- **Tempos:** até 20 s na conferência do bloqueio, 75 s até o Speed Core, 95 s até a Wiki, 125 s no nginx.

## Certificado

O Speed Core usa certificado de uma CA interna. A raiz **pública** dela está em `deploy/speed-core-raiz.crt` (vence em
2036-09-21) e entra na imagem pelo `NODE_EXTRA_CA_CERTS`. A verificação de TLS fica sempre ligada. Se a VM do Speed Core
for refeita, a raiz muda: trocar o arquivo e reconstruir.

## Parceiro novo

Além do cadastro no portal, a sigla tem de entrar em `TUNEL_ONU_PARCEIROS` no Speed Core (cofre, item `speed360-api-env`;
hoje só `JHV`) e a API de lá reiniciar. Sem isso, toda abertura dele dá `onu_fora_da_rede_neutra`, que não cai para a Wiki.

## Ligar

Depois de o Speed Core estar com a página ligada (ordem em `docs/modulos/pagina-onu.md` de lá):

1. Subir esta versão (`sh deploy/update.sh`), ainda com `WEB_ACCESS_MODE=wiki`: o código e o certificado vêm na imagem. Numa
   imagem anterior a variável é ignorada em silêncio e tudo continua pela Wiki.
2. No `.env` do servidor: `SPEED_CORE_URL=https://10.1.12.22`, `SPEED_CORE_TOKEN` (token `portal-rede-neutra`, no
   Vaultwarden) e `WEB_ACCESS_MODE=core`.
3. Recriar a API: `docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --no-build api`.
4. Abrir a página de um cliente, gravar o Wi-Fi e encerrar. Conferir que foi o Speed Core que atendeu: linha com
   `system = 'speed-core'` e status 201 no `api_call_log`, e endereço `/abrir-c/` ou `/c-` na aba.

**Voltar atrás:** `WEB_ACCESS_MODE=wiki` e recriar a API. Só adianta para ONU que ainda está no ACS do OLTCloud.
