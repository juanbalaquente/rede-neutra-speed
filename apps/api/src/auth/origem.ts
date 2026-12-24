import type { MiddlewareHandler } from "hono";
import { AppError } from "../lib/errors.js";

const LEITURA = new Set(["GET", "HEAD", "OPTIONS"]);

const hostname = (origin: string) => {
  try {
    return new URL(origin).hostname;
  } catch {
    return null; // "null" (página isolada) ou texto inválido
  }
};

/**
 * Recusa comando de escrita que o navegador diz ter saído de página fora do portal. O SameSite=Lax do cookie não cobre
 * outro subdomínio de spdlink.com.br, e a página do roteador (roteador.spdlink.com.br) roda script vindo da ONU.
 * Navegador antigo não manda Sec-Fetch-Site: vale o Origin, comparado sem a porta (o nginx repassa o Host sem ela).
 * Sem nenhum dos dois não é página de navegador (Zabbix, script): segue, e a sessão decide.
 */
export const soDoPortal: MiddlewareHandler = async (c, next) => {
  if (!LEITURA.has(c.req.method)) {
    const site = c.req.header("sec-fetch-site");
    const origin = c.req.header("origin");
    const host = c.req.header("host") ?? new URL(c.req.url).host;
    const deFora = site !== undefined ? site !== "same-origin" && site !== "none" : origin !== undefined && hostname(origin) !== hostname(`http://${host}`);
    if (deFora) throw new AppError(403, "origem_recusada", "Ação recusada: ela não saiu do portal. Abra o portal e tente de novo.");
  }
  await next();
};
