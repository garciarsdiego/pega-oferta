import crypto from "node:crypto";
import { isIP } from "node:net";
import { segredoInterno } from "./segredo-interno";

/**
 * Identidade de quem relata um cupom na vitrine (rota publica).
 *
 * Antes a chave era `${primeiro item do X-Forwarded-For}|${user-agent}`, e o primeiro item do
 * cabecalho e justamente o que o cliente escreveu — o proxy anexa o IP real no FIM. Tres
 * requisicoes com X-Forwarded-For inventado expiravam qualquer cupom. Aqui a identidade vem do
 * IP que o proxy viu (ultimo item) ou, quando nao ha proxy, de um cookie assinado com o segredo
 * do painel. O IP vai para o banco so como HMAC: da para deduplicar sem guardar o endereco.
 */

export const COOKIE_VISITANTE = "po_visitante";
const UM_ANO_SEGUNDOS = 60 * 60 * 24 * 365;

function semColchetes(valor: string): string {
  return valor.trim().replace(/^\[|\]$/g, "");
}

/** O IP real do cliente, do jeito que o proxy (Caddy/Nginx) o entrega. */
export function ipDoPedido(headers: Headers): string {
  const cadeia = (headers.get("x-forwarded-for") || "")
    .split(",")
    .map(semColchetes)
    .filter(Boolean);
  const doProxy = cadeia[cadeia.length - 1] || "";
  if (isIP(doProxy)) return doProxy;
  const direto = semColchetes(headers.get("x-real-ip") || "");
  return isIP(direto) ? direto : "";
}

/** HMAC do IP: deduplica sem gravar o endereco do visitante no banco. */
function hashIp(ip: string): string {
  return crypto.createHmac("sha256", segredoInterno()).update(`ip:${ip}`).digest("base64url");
}

function assinarVisitante(id: string): string {
  const sig = crypto.createHmac("sha256", segredoInterno()).update(`visitante:${id}`).digest("base64url");
  return `${id}.${sig}`;
}

function mesmoSegredo(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

/** ID do cookie, ou null se o valor foi inventado/adulterado. */
export function lerVisitante(valor: string | null | undefined): string | null {
  if (!valor) return null;
  const [id, sig] = valor.split(".");
  if (!id || !sig || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;
  const esperado = crypto.createHmac("sha256", segredoInterno()).update(`visitante:${id}`).digest("base64url");
  return mesmoSegredo(sig, esperado) ? id : null;
}

function lerCookie(headers: Headers, nome: string): string | null {
  for (const parte of (headers.get("cookie") || "").split(";")) {
    const i = parte.indexOf("=");
    if (i === -1 || parte.slice(0, i).trim() !== nome) continue;
    try {
      return decodeURIComponent(parte.slice(i + 1).trim());
    } catch {
      return parte.slice(i + 1).trim();
    }
  }
  return null;
}

function conexaoHttps(headers: Headers): boolean {
  const proto = (headers.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  return (headers.get("x-forwarded-ssl") || "").trim().toLowerCase() === "on";
}

export interface IdentidadeRelato {
  /** Chave estavel de deduplicacao (IP hasheado ou id do visitante). */
  chave: string;
  /** Set-Cookie para emitir quando o visitante ainda nao tinha cookie. */
  cookie?: string;
}

/**
 * Quem esta relatando. Com IP (proxied) a identidade e o IP; sem ele, o cookie assinado. Um
 * cookie novo e emitido na primeira visita — sem o segredo interno nao da para forjar outro.
 */
export function identidadeDoRelato(headers: Headers): IdentidadeRelato {
  const ip = ipDoPedido(headers);
  if (ip) return { chave: `ip:${hashIp(ip)}` };

  const atual = lerVisitante(lerCookie(headers, COOKIE_VISITANTE));
  if (atual) return { chave: `vc:${atual}` };

  const novo = crypto.randomBytes(18).toString("base64url");
  const seguro = conexaoHttps(headers) ? "; Secure" : "";
  return {
    chave: `vc:${novo}`,
    cookie: `${COOKIE_VISITANTE}=${assinarVisitante(novo)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${UM_ANO_SEGUNDOS}${seguro}`,
  };
}
