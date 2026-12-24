import { z } from "zod";
import type { Http } from "./http.js";
import { IntegrationError, type ClientStatusService, type CustomerActions, type OperationRequest, type WebAccessLink, type WifiRequest } from "./types.js";
import { OperationRefused } from "./wiki-actions.js";

/**
 * Página da ONU aberta direto no Speed Core (10.1.12.22), sem a Wiki no meio. Contrato: docs/modulos/pagina-onu.md do
 * repo speed-core. Só liga com WEB_ACCESS_MODE=core. As outras operações do cliente continuam na Wiki.
 */

const openedSchema = z.object({ url: z.string().url().startsWith("https://"), expira_em: z.string().datetime({ offset: true }) });
const closedSchema = z.object({ encerrada: z.boolean() });

/** Código do Speed Core → código que o portal já conhece da Wiki (mesma situação, mesmo texto na tela). */
const CODE: Record<string, string> = {
  onu_sem_pagina: "onu_sem_conta_comum",
  onu_nao_confirmada: "login_recusado_pela_onu",
  onu_sem_resposta: "onu_nao_atendeu",
  muitas_paginas_abertas: "muitas_sessoes_abertas",
  pagina_desligada: "acesso_web_desligado",
};

/** 403 que é do cliente. Os outros 403 (token sem permissão, IP não liberado) e o 401 são configuração nossa, não recusa. */
const REFUSAL_403 = new Set(["login_de_outro_parceiro"]);

export class SpeedCoreWebAccess {
  private readonly root: string;

  constructor(
    private readonly http: Http,
    base: string,
    private readonly token: string,
  ) {
    this.root = `${base.replace(/\/$/, "")}/api/rede-neutra`;
  }

  private async call<T extends z.ZodTypeAny>(method: "POST" | "DELETE", login: string, partnerCode: string, schema: T, body?: unknown): Promise<z.infer<T>> {
    // O Speed Core só aceita login e parceiro em maiúsculas: é assim que estão no nome da ONU.
    const path = `${encodeURIComponent(partnerCode.toUpperCase())}/clientes/${encodeURIComponent(login.toUpperCase())}/pagina`;
    const res = await this.http(`${this.root}/${path}`, {
      method,
      // Content-Type também no DELETE, que não tem corpo: sem ele o Speed Core responde 400 (tipo_invalido) a qualquer escrita.
      headers: { Authorization: `Bearer ${this.token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const raw = (json as { erro?: unknown } | null)?.erro;
      const code = typeof raw === "string" && /^[a-z0-9_]{1,40}$/.test(raw) ? raw : null;
      const refused =
        res.status === 409 || res.status === 429 || (res.status === 403 && REFUSAL_403.has(code ?? "")) || (res.status === 404 && code === "login_desconhecido") || (res.status === 503 && code === "pagina_desligada");
      if (refused) throw new OperationRefused(CODE[code ?? ""] ?? code ?? "recusada", res.status);
      throw new IntegrationError("speed-core", `${method} página da ONU ${res.status}${code ? ` ${code}` : ""}`, res.status);
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      // Só o campo e o motivo: a resposta traz o link de uso único, que não pode ir para o log.
      throw new IntegrationError("speed-core", `resposta da página da ONU fora do contrato (${first?.path.join(".")}: ${first?.code})`);
    }
    return parsed.data;
  }

  async open(req: { login: string; partnerCode: string; solicitante: string }): Promise<WebAccessLink> {
    // O Speed Core recusa nome vazio ou com caractere de controle, e a abertura não pode falhar por causa disso.
    const solicitante = req.solicitante.replace(/[\p{Cc}\s]+/gu, " ").trim().slice(0, 120) || "sem nome";
    const r = await this.call("POST", req.login, req.partnerCode, openedSchema, { solicitante });
    return { url: r.url, expiraEm: r.expira_em };
  }

  async close(login: string, partnerCode: string): Promise<boolean> {
    return (await this.call("DELETE", login, partnerCode, closedSchema)).encerrada;
  }
}

/** ONU que o Speed Core ainda não alcança: continua no ACS do OLTCloud, que só a Wiki usa (até meados de janeiro de 2027). */
const ONLY_IN_WIKI = new Set(["onu_sem_acs", "login_desconhecido"]);

/**
 * Tudo pela Wiki, menos a página da ONU, que vai primeiro ao Speed Core. Só cai para a Wiki quando o Speed Core diz que a
 * ONU não está com ele. Falha de rede ou tempo esgotado NÃO cai: a abertura pode ter acontecido, e a Wiki trocaria a senha
 * da ONU com a página aberta.
 */
export class CoreWebAccessActions implements CustomerActions {
  constructor(
    private readonly wiki: CustomerActions,
    private readonly core: SpeedCoreWebAccess,
    private readonly clientStatus: Pick<ClientStatusService, "summary">,
  ) {}

  /**
   * O Speed Core não sabe de bloqueio, e a situação no portal pode estar atrasada (só muda quando alguém acompanha a operação
   * até o fim, e uma que "falhou" pode ter bloqueado antes). Vale o registro da Wiki, o mesmo que ela consulta na rota dela.
   * Pela consulta em lote, de um só: ela devolve o bloqueio mesmo com o OLTCloud fora ou sem a ONU; a do cliente, não.
   */
  private async assertNotBlocked(login: string, partnerCode: string) {
    const [client] = await this.clientStatus.summary([login], partnerCode).catch((e: unknown) => {
      if (!(e instanceof IntegrationError)) throw e;
      console.error("[acesso-web] bloqueio não conferido:", e.message);
      return [];
    });
    if (!client?.bloqueio) throw new OperationRefused("situacao_nao_confirmada", 409);
    if (client.bloqueio.ativo) throw new OperationRefused("cliente_bloqueado", 409);
  }

  async openWebAccess(req: { login: string; partnerCode: string; solicitante: string }): Promise<WebAccessLink> {
    await this.assertNotBlocked(req.login, req.partnerCode);
    try {
      return await this.core.open(req);
    } catch (e) {
      if (e instanceof OperationRefused && ONLY_IN_WIKI.has(e.code)) return this.wiki.openWebAccess(req);
      throw e;
    }
  }

  /** A sessão pode estar em qualquer um dos dois: só responde "não havia" quando os dois disseram isso. */
  async closeWebAccess(login: string, partnerCode: string): Promise<{ encerrado: boolean }> {
    let coreError: unknown = null;
    try {
      if (await this.core.close(login, partnerCode)) return { encerrado: true };
    } catch (e) {
      coreError = e;
    }
    const wiki = await this.wiki.closeWebAccess(login, partnerCode);
    if (!wiki.encerrado && coreError) throw coreError;
    return wiki;
  }

  setWifi(req: WifiRequest) {
    return this.wiki.setWifi(req);
  }

  start(req: OperationRequest) {
    return this.wiki.start(req);
  }

  get(operacaoId: string, partnerCode: string) {
    return this.wiki.get(operacaoId, partnerCode);
  }
}
