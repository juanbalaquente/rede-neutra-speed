import { describe, expect, it } from "vitest";
import { setup } from "./helpers.js";

// A página do roteador (roteador.spdlink.com.br) roda script vindo da ONU do cliente no mesmo domínio do portal: o
// navegador mandaria o cookie da sessão junto. O corpo JSON como text/plain é o que passa sem consulta prévia (CORS).
describe("comando de escrita vindo de outro endereço", () => {
  it("é recusado mesmo com a sessão da pessoa, e nada é gravado; do próprio portal passa", async () => {
    const ctx = await setup();
    try {
      const a = await ctx.createPartner("Alfa", "11111111000111");
      const token = await ctx.login(a.supervisor);
      const criar = (email: string, headers: Record<string, string>) =>
        ctx.app.request("http://portal.exemplo/api/users", {
          method: "POST",
          headers: { host: "portal.exemplo", cookie: token, "content-type": "text/plain", ...headers },
          body: JSON.stringify({ name: "Novo Usuario", email, role: "atendente", password: "senha12345a" }),
        });
      const deFora: Record<string, string>[] = [
        { "sec-fetch-site": "same-site", origin: "https://roteador.exemplo" },
        { "sec-fetch-site": "cross-site", origin: "https://outro.net" },
        { "sec-fetch-site": "same-site" },
        { origin: "https://roteador.exemplo" }, // navegador antigo, sem Sec-Fetch-Site
        { origin: "null" },
        { origin: "https://portal.exemplo.outro.net" },
      ];
      for (const h of deFora) {
        const r = await criar("x@alfa.com", h);
        expect([r.status, (await r.json()).error], JSON.stringify(h)).toEqual([403, "origem_recusada"]);
      }
      const { users } = await (await ctx.call(token, "GET", "/users")).json();
      expect(users.some((u: { email: string }) => u.email === "x@alfa.com")).toBe(false);

      const doPortal: Record<string, string>[] = [
        { "sec-fetch-site": "same-origin", origin: "https://portal.exemplo" },
        { origin: "https://portal.exemplo:8088" }, // o nginx repassa o Host sem a porta
        {}, // chamada que não é de navegador
      ];
      for (const [i, h] of doPortal.entries()) expect((await criar(`ok${i}@alfa.com`, h)).status, JSON.stringify(h)).toBeLessThan(300);
    } finally {
      await ctx.close();
    }
  });

  it("vale para toda rota de escrita, inclusive sair e enviar foto; leitura segue livre", async () => {
    const ctx = await setup();
    try {
      const fora = { "sec-fetch-site": "same-site", host: "portal.exemplo" };
      for (const [method, path] of [["POST", "/auth/logout"], ["POST", "/auth/login"], ["POST", "/reservations/x/photos"], ["PUT", "/prices"], ["PATCH", "/reservations/x/visita"], ["DELETE", "/installations/x/acesso-web"]] as const) {
        expect((await ctx.app.request(`http://portal.exemplo/api${path}`, { method, headers: fora })).status, path).toBe(403);
      }
      expect((await ctx.app.request("http://portal.exemplo/api/auth/session", { headers: fora })).status).toBe(200);
    } finally {
      await ctx.close();
    }
  });
});
