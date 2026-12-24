import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { auditLog, portReservations } from "../src/db/schema.js";
import { createHttp, type ApiCallRecord, type Http } from "../src/integrations/http.js";
import { createIntegrations } from "../src/integrations/index.js";
import { MockActivationService } from "../src/integrations/mock-activation.js";
import { MockCustomerActions } from "../src/integrations/mock-actions.js";
import { MockClientStatus } from "../src/integrations/mock-client-status.js";
import { MockNetworkMap } from "../src/integrations/mock.js";
import { CoreWebAccessActions, SpeedCoreWebAccess } from "../src/integrations/speed-core.js";
import { IntegrationError } from "../src/integrations/types.js";
import { OperationRefused, WikiCustomerActions } from "../src/integrations/wiki-actions.js";
import { WikiClientStatus } from "../src/integrations/wiki-client-status.js";
import { setup } from "./helpers.js";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const REQ = { login: "10001-JHV", partnerCode: "JHV", solicitante: "Maria Técnica" };
const OPENED = { url: "https://roteador.spdlink.com.br/abrir-c/segredo", expira_em: "2026-12-24T15:00:00.000Z" };
const URL_CORE = "https://10.1.12.22/api/rede-neutra/JHV/clientes/10001-JHV/pagina";

/** Speed Core de mentira (responde o que o teste mandar) na frente da Wiki de mentira. */
function build(respond: (method: string) => Response | Promise<Response> = () => json(OPENED, 201)) {
  const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
  const http: Http = async (url, init) => {
    calls.push({ url, method: init?.method, headers: { ...(init?.headers as Record<string, string>) }, body: init?.body as string });
    return respond(init?.method ?? "GET");
  };
  const wiki = new MockCustomerActions();
  const core = new SpeedCoreWebAccess(http, "https://10.1.12.22/", "speedcore_x");
  const status = new MockClientStatus();
  return { wiki, core, status, svc: new CoreWebAccessActions(wiki, core, status), calls };
}

describe("SpeedCoreWebAccess", () => {
  it("POST com o token no header, login e parceiro em maiúsculas e só o solicitante no corpo", async () => {
    const { svc, calls, wiki } = build();
    expect(await svc.openWebAccess({ ...REQ, login: "10001-jhv", partnerCode: "jhv" })).toEqual({ url: OPENED.url, expiraEm: OPENED.expira_em });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: URL_CORE, method: "POST" });
    expect(calls[0]!.headers.Authorization).toBe("Bearer speedcore_x");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ solicitante: "Maria Técnica" });
    expect(wiki.lastWebAccess).toBeNull();
  });

  it.each([
    ["Maria\u0000\n  Silva", "Maria Silva"],
    ["  \t ", "sem nome"],
    ["n".repeat(150), "n".repeat(120)],
  ])("nome que o Speed Core recusaria é arrumado antes", async (solicitante, enviado) => {
    const { svc, calls } = build();
    await svc.openWebAccess({ ...REQ, solicitante });
    expect(JSON.parse(calls[0]!.body!).solicitante).toBe(enviado);
  });

  it.each([
    [403, "login_de_outro_parceiro", "login_de_outro_parceiro"],
    [409, "onu_sem_pagina", "onu_sem_conta_comum"],
    [409, "onu_nao_confirmada", "login_recusado_pela_onu"],
    [409, "onu_sem_resposta", "onu_nao_atendeu"],
    [409, "pagina_em_uso", "pagina_em_uso"],
    [409, "onu_de_outro_cliente", "onu_de_outro_cliente"],
    [429, "limite_de_aberturas", "limite_de_aberturas"],
    [429, "muitas_paginas_abertas", "muitas_sessoes_abertas"],
    [429, "muitas_simultaneas", "muitas_simultaneas"],
    [503, "pagina_desligada", "acesso_web_desligado"],
  ])("%i %s vira recusa %s, sem passar pela Wiki", async (status, erro, code) => {
    const { svc, wiki } = build(() => json({ erro, mensagem: "x" }, status));
    const e = await svc.openWebAccess(REQ).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(OperationRefused);
    expect(e).toMatchObject({ code, status });
    expect(wiki.lastWebAccess).toBeNull();
  });

  it.each([
    [401, { erro: "token_invalido" }],
    [403, { erro: "sem_permissao" }],
    [403, { erro: "origem_nao_permitida" }],
    [404, { erro: "nao_encontrado" }],
    [400, { erro: "dados_invalidos" }],
    [500, { erro: "erro_interno" }],
    [502, null],
    [503, null],
  ])("%i %j é falha de integração (configuração ou queda), e não vai para a Wiki", async (status, body) => {
    const { svc, wiki } = build(() => json(body, status));
    await expect(svc.openWebAccess(REQ)).rejects.toBeInstanceOf(IntegrationError);
    expect(wiki.lastWebAccess).toBeNull();
  });

  it.each([
    [409, "onu_sem_acs"],
    [404, "login_desconhecido"],
  ])("%i %s: a ONU ainda não está no Speed Core, então abre pela Wiki", async (status, erro) => {
    const { svc, wiki } = build(() => json({ erro }, status));
    expect((await svc.openWebAccess(REQ)).url).toMatch(/^https:\/\/roteador\.invalid\/abrir\//);
    expect(wiki.lastWebAccess).toEqual(REQ);
  });

  it("na queda para a Wiki, vale a recusa da Wiki", async () => {
    const { svc, wiki } = build(() => json({ erro: "onu_sem_acs" }, 409));
    wiki.openWebAccess = async () => { throw new OperationRefused("cliente_bloqueado", 409); };
    await expect(svc.openWebAccess(REQ)).rejects.toMatchObject({ code: "cliente_bloqueado" });
  });

  it("rede fora ou tempo esgotado não vai para a Wiki: a abertura pode ter acontecido", async () => {
    const { svc, wiki } = build(() => { throw new IntegrationError("speed-core", "falha de rede: timeout"); });
    await expect(svc.openWebAccess(REQ)).rejects.toBeInstanceOf(IntegrationError);
    expect(wiki.lastWebAccess).toBeNull();
  });

  it("resposta fora do contrato não repete o link nem o token no erro", async () => {
    for (const body of [{ ...OPENED, url: "http://roteador.spdlink.com.br/abrir-c/segredo" }, { url: OPENED.url }, { ...OPENED, expira_em: "segredo" }, "segredo"]) {
      const e = (await build(() => json(body, 201)).svc.openWebAccess(REQ).catch((x: Error) => x)) as Error;
      expect(e).toBeInstanceOf(IntegrationError);
      expect(e.message).not.toMatch(/segredo|speedcore_x/);
    }
    const estranho = (await build(() => json({ erro: "Bearer speedcore_x <b>" }, 500)).svc.openWebAccess(REQ).catch((x: Error) => x)) as Error;
    expect(estranho.message).not.toMatch(/speedcore_x/);
  });

  it("cliente com bloqueio ativo na Wiki não chega ao Speed Core", async () => {
    const { svc, calls, status, wiki } = build();
    // Contrato terminado em 9 = bloqueio ativo no registro da Wiki de mentira.
    await expect(svc.openWebAccess({ ...REQ, login: "10009-JHV" })).rejects.toMatchObject({ code: "cliente_bloqueado", status: 409 });
    expect(status.calls).toEqual(["summary:1"]);
    expect(calls).toEqual([]);
    expect(wiki.lastWebAccess).toBeNull();
  });

  it("sem saber do bloqueio, não abre: Wiki fora, login que não voltou, resposta sem o campo", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const responde of [
      async () => { throw new IntegrationError("wiki", "POST /clientes/status 429", 429); },
      async () => [],
      async () => [{ login: "10001-JHV" }] as never,
    ]) {
      const { svc, calls, status } = build();
      status.summary = responde;
      await expect(svc.openWebAccess(REQ)).rejects.toMatchObject({ code: "situacao_nao_confirmada", status: 409 });
      expect(calls).toEqual([]);
    }
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it("OLTCloud fora do ar não impede: a Wiki responde o bloqueio do mesmo jeito", async () => {
    const urls: string[] = [];
    const http: Http = async (url) => {
      urls.push(url);
      return json({ clientes: [{ login: "10001-JHV", fibra: "desconhecido", autenticacao: "conectado", contrato: "desconhecido", bloqueio: { ativo: false, desde: null, motivo: null } }] });
    };
    const { core, wiki } = build();
    expect((await new CoreWebAccessActions(wiki, core, new WikiClientStatus(http, "https://wiki.exemplo", "r")).openWebAccess(REQ)).url).toBe(OPENED.url);
    expect(urls).toEqual(["https://wiki.exemplo/proxy/redeneutra/v3/clientes/status"]);
  });

  it("encerra no Speed Core sem perguntar à Wiki; se não era dele, encerra na Wiki", async () => {
    const noCore = build(() => json({ encerrada: true }));
    noCore.wiki.webSessions.add(REQ.login);
    expect(await noCore.svc.closeWebAccess("10001-JHV", "JHV")).toEqual({ encerrado: true });
    // Sem Content-Type o Speed Core recusa o DELETE com 400 (visto contra a API de verdade em 2026-12-24).
    expect(noCore.calls[0]).toMatchObject({ url: URL_CORE, method: "DELETE", headers: { Authorization: "Bearer speedcore_x", "Content-Type": "application/json" } });
    expect(noCore.wiki.webSessions.size).toBe(1);

    const naWiki = build(() => json({ encerrada: false }));
    naWiki.wiki.webSessions.add(REQ.login);
    expect(await naWiki.svc.closeWebAccess("10001-JHV", "JHV")).toEqual({ encerrado: true });
    expect(await naWiki.svc.closeWebAccess("10001-JHV", "JHV")).toEqual({ encerrado: false });
  });

  it("Speed Core fora do ar no encerrar: a da Wiki ainda fecha; sem ela, é erro e não 'já estava encerrado'", async () => {
    const { svc, wiki } = build(() => json(null, 502));
    wiki.webSessions.add(REQ.login);
    expect(await svc.closeWebAccess("10001-JHV", "JHV")).toEqual({ encerrado: true });
    await expect(svc.closeWebAccess("10001-JHV", "JHV")).rejects.toBeInstanceOf(IntegrationError);
  });

  it("as outras operações continuam na Wiki", async () => {
    const { svc, wiki, calls } = build();
    await svc.setWifi({ login: "10001-JHV", partnerCode: "JHV", ssid: "Casa", senha: "x" });
    const { operacaoId } = await svc.start({ idempotencyKey: randomUUID(), tipo: "reinicio", login: "10001-JHV", partnerCode: "JHV" });
    expect(await svc.get(operacaoId, "JHV")).toMatchObject({ operacaoId });
    expect(wiki.wifiCalls).toBe(1);
    expect(calls).toEqual([]);
  });

  it("o registro de chamadas não leva token nem link", async () => {
    const real = globalThis.fetch, records: ApiCallRecord[] = [];
    globalThis.fetch = (async () => json(OPENED, 201)) as typeof fetch;
    try {
      await new SpeedCoreWebAccess(createHttp("speed-core", (r) => records.push(r)), "https://10.1.12.22", "speedcore_x").open(REQ);
    } finally {
      globalThis.fetch = real;
    }
    expect(records).toHaveLength(1);
    expect(JSON.stringify(records)).not.toMatch(/speedcore_x|segredo/);
  });
});

describe("WEB_ACCESS_MODE", () => {
  const WIKI = { NODE_ENV: "test", AUTOMATION_MODE: "wiki", WIKI_BASE_URL: "https://wiki.exemplo", WIKI_WRITE_KEY: "k" };
  const make = (env: Record<string, string>) => createIntegrations(loadConfig({ ...WIKI, ...env }), () => {}).actions;

  it("padrão é a Wiki; core exige endereço e token, e só aceita https", () => {
    expect(make({})).toBeInstanceOf(WikiCustomerActions);
    expect(make({ SPEED_CORE_URL: "https://10.1.12.22", SPEED_CORE_TOKEN: "speedcore_x" })).toBeInstanceOf(WikiCustomerActions);
    expect(() => make({ WEB_ACCESS_MODE: "core" })).toThrow("SPEED_CORE_URL, SPEED_CORE_TOKEN, WIKI_API_KEY");
    expect(() => make({ WEB_ACCESS_MODE: "core", SPEED_CORE_URL: "http://10.1.12.22", SPEED_CORE_TOKEN: "speedcore_x" })).toThrow();
    expect(make({ WEB_ACCESS_MODE: "core", SPEED_CORE_URL: "https://10.1.12.22", SPEED_CORE_TOKEN: "speedcore_x", WIKI_API_KEY: "r" })).toBeInstanceOf(CoreWebAccessActions);
    expect(make({ WEB_ACCESS_MODE: "core", AUTOMATION_MODE: "off" })).toBeUndefined();
  });
});

describe("portal abrindo pelo Speed Core", () => {
  type Ctx = Awaited<ReturnType<typeof setup>>;
  let ctx: Ctx;
  let core: ReturnType<typeof build>;
  let ate: string;
  let id: string;
  let resposta: () => Response;

  beforeEach(async () => {
    resposta = () => json(OPENED, 201);
    core = build(() => resposta());
    ctx = await setup(new MockNetworkMap(), new MockActivationService(), {}, core.svc);
    const a = await ctx.createPartner("JHV Telecom", "11111111000111", { code: "JHV", maxCtoOccupancyPct: 100, maxActiveReservations: 50 });
    ate = await ctx.login(a.atendente);
    await ctx.call(ate, "POST", "/viability", { address: "Rua dos Testes, 100, Belo Horizonte" });
    const { reservation } = await (await ctx.call(ate, "POST", "/reservations", { ctoId: "CTO-TESTE-01", address: "Rua dos Testes, 100, Belo Horizonte" })).json();
    id = reservation.id;
    await ctx.setCliente(ate, id);
    await ctx.upload(ate, id, { kind: "medicao" });
    const { activation } = await (await ctx.call(ate, "POST", "/activations", { reservationId: id, serial: "ZTEGC0000001", contrato: "10001", sinalCtoDbm: -20 })).json();
    for (let i = 0; i < 5; i++) await ctx.call(ate, "GET", `/activations/${activation.id}`);
  });
  afterEach(async () => {
    await ctx.close();
  });

  const open = async () => {
    const r = await ctx.call(ate, "POST", `/installations/${id}/acesso-web`);
    return { status: r.status, body: await r.json() };
  };
  const status = async (s: string) => void (await ctx.db.update(portReservations).set({ customerStatus: s }).where(eq(portReservations.id, id)));

  it("abre, audita sem o link e devolve sem cache", async () => {
    const res = await ctx.call(ate, "POST", `/installations/${id}/acesso-web`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ url: OPENED.url, expiraEm: OPENED.expira_em });
    const audit = await ctx.db.select().from(auditLog);
    expect(audit.some((a) => a.action === "cliente.acesso_web_aberto")).toBe(true);
    expect(JSON.stringify(audit)).not.toContain("segredo");
  });

  it.each([
    ["onu_sem_resposta", 409, 409, /Confira se ela está ligada/],
    ["pagina_em_uso", 409, 409, /equipe da Speed/],
    ["onu_ocupada", 409, 409, /1 minuto/],
    ["onu_so_leitura", 409, 409, /Fale com a Speed/],
    ["onu_fora_da_rede_neutra", 409, 409, /Fale com a Speed/],
    ["onu_ambigua", 409, 409, /mais de uma ONU/],
    ["onu_de_outro_cliente", 409, 409, /login de outro/],
    ["muitas_simultaneas", 429, 429, /1 minuto/],
    ["pagina_desligada", 503, 503, /desligada/],
    ["sem_permissao", 403, 502, /Não deu para abrir/],
  ])("%s (%i) vira %i com texto em português", async (erro, st, portal, texto) => {
    resposta = () => json({ erro, mensagem: "x" }, st);
    const r = await open();
    expect(r.status).toBe(portal);
    expect(r.body.message).toMatch(texto);
  });

  it("bloqueado só no registro da Wiki: recusa com texto próprio e fica na auditoria", async () => {
    core.status.summary = async (logins) => (await new MockClientStatus().summary(["10009-JHV"], "JHV")).map((c) => ({ ...c, login: logins[0]! }));
    const r = await open();
    expect(r.status).toBe(409);
    expect(r.body.message).toMatch(/Desbloqueie/);
    core.status.summary = async () => [];
    expect((await open()).body.message).toMatch(/confirmar se o cliente está bloqueado/);
    expect(core.calls).toEqual([]);
    const motivos = (await ctx.db.select().from(auditLog)).filter((a) => a.action === "cliente.acesso_web_recusado").map((a) => (a.data as { motivo: string }).motivo);
    expect(motivos.sort()).toEqual(["cliente_bloqueado", "situacao_nao_confirmada"]);
  });

  it("falha de configuração: a tela recebe texto geral e o motivo sai no log da API", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    resposta = () => json({ erro: "origem_nao_permitida" }, 403);
    const r = await open();
    expect(r).toMatchObject({ status: 502, body: { error: "acesso_web_falhou" } });
    expect(JSON.stringify(r.body)).not.toContain("origem_nao_permitida");
    expect(log.mock.calls.flat().join(" ")).toContain("403 origem_nao_permitida");
    log.mockRestore();
  });

  it("encerrar não depende do bloqueio", async () => {
    await status("bloqueado");
    resposta = () => json({ encerrada: true });
    expect(await (await ctx.call(ate, "DELETE", `/installations/${id}/acesso-web`)).json()).toEqual({ encerrado: true });
  });
});
