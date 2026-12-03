import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { cookies, headers } from "next/headers";
import { gerarId, getDb, salvarConfigOperacao } from "./db";

export interface Usuario {
  id: string;
  nome: string;
  operacao: string;
  email: string;
  criado_em: string;
}

export const COOKIE_NOME = "po_sessao";
let authInit = false;

const CHAVE_SEGREDO = "auth_secret";

function lerSegredoAuth(db: DatabaseSync): string | null {
  const row = db
    .prepare("SELECT valor FROM configuracoes WHERE chave = ?")
    .get(CHAVE_SEGREDO) as { valor: string } | undefined;
  return row?.valor || null;
}

/**
 * Grava o segredo so se ainda nao existe e devolve o que ficou no banco.
 * Quem chega primeiro vence: o segundo processo (painel e coletor sobem juntos no
 * primeiro boot) NAO pode sobrescrever o segredo do primeiro, senao o cookie
 * assinado por um deixa de valer no outro e todo mundo cai no login.
 */
export function gravarSegredoSeAusente(db: DatabaseSync, novo: string): string {
  db.prepare(
    "INSERT INTO configuracoes (chave, valor) VALUES (?, ?) ON CONFLICT(chave) DO NOTHING"
  ).run(CHAVE_SEGREDO, novo);
  return lerSegredoAuth(db) ?? novo;
}

export function getSecret(): string {
  const db = getDb();
  const existente = lerSegredoAuth(db);
  if (existente) return existente;
  return gravarSegredoSeAusente(db, crypto.randomBytes(32).toString("hex"));
}

export function getDbAuth() {
  const db = getDb();
  if (!authInit) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS usuarios (
        id TEXT PRIMARY KEY,
        nome TEXT NOT NULL,
        operacao TEXT NOT NULL DEFAULT 'Pega Oferta',
        email TEXT NOT NULL UNIQUE,
        senha_hash TEXT NOT NULL,
        criado_em TEXT NOT NULL
      );
    `);
    authInit = true;
  }
  return db;
}

function hashSenha(senha: string, salt?: string): string {
  const s = salt || crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(senha, s, 64).toString("hex");
  return `${s}:${hash}`;
}

function conferirSenha(senha: string, armazenado: string): boolean {
  const [salt, hash] = armazenado.split(":");
  if (!salt || !hash) return false;
  const tentativa = crypto.scryptSync(senha, salt, 64).toString("hex");
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(tentativa, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const SESSAO_MAX_MS = 30 * 24 * 3600 * 1000;

/** Marca da senha atual: trocou a senha, as sessoes antigas (ex.: de quem pegou o cookie) caem. */
function marcaDaSenha(userId: string): string {
  const row = getDbAuth().prepare("SELECT senha_hash FROM usuarios WHERE id = ? LIMIT 1").get(userId) as
    | { senha_hash: string }
    | undefined;
  if (!row) return "";
  return crypto.createHmac("sha256", getSecret()).update(row.senha_hash).digest("base64url").slice(0, 16);
}

function assinarSessao(userId: string): string {
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, iat: Date.now(), sv: marcaDaSenha(userId) })
  ).toString("base64url");
  const sig = crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

function lerTokenSessao(valor: string): string | null {
  const [payload, sig] = valor.split(".");
  if (!payload || !sig) return null;
  const esperado = crypto.createHmac("sha256", getSecret()).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(esperado);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      uid?: string;
      iat?: number;
      sv?: string;
    };
    if (!parsed.uid) return null;
    // Sessao vale 30 dias no servidor tambem (antes so o cookie expirava)
    if (!(typeof parsed.iat === "number") || Date.now() - parsed.iat > SESSAO_MAX_MS) return null;
    // Cookie de antes da troca de senha nao vale mais
    if (parsed.sv !== marcaDaSenha(parsed.uid)) return null;
    return parsed.uid;
  } catch {
    return null;
  }
}

// Tentativas de senha erradas por e-mail: 8 erros seguidos travam esse e-mail por 15 minutos.
const MAX_ERROS = 8;
const TRAVA_MS = 15 * 60_000;
const errosLogin = new Map<string, { n: number; ate: number }>();

/** Segundos que faltam para poder tentar de novo (0 = pode tentar). */
export function loginTravado(email: string): number {
  const e = errosLogin.get(email.trim().toLowerCase());
  if (!e || e.ate <= Date.now()) return 0;
  return Math.ceil((e.ate - Date.now()) / 1000);
}

function registrarTentativa(email: string, ok: boolean) {
  const chave = email.trim().toLowerCase();
  if (ok) {
    errosLogin.delete(chave);
    return;
  }
  const e = errosLogin.get(chave) || { n: 0, ate: 0 };
  e.n = e.ate && e.ate <= Date.now() ? 1 : e.n + 1;
  e.ate = e.n >= MAX_ERROS ? Date.now() + TRAVA_MS : 0;
  if (e.ate) e.n = 0;
  errosLogin.set(chave, e);
  if (errosLogin.size > 5000) errosLogin.clear();
}

export function estaInstalado(): boolean {
  const db = getDbAuth();
  const row = db.prepare("SELECT COUNT(*) as total FROM usuarios").get() as { total: number };
  return row.total > 0;
}

export function criarContaInicial(dados: {
  nome: string;
  operacao: string;
  email: string;
  senha: string;
}): Usuario {
  const db = getDbAuth();
  const id = gerarId("usr");
  const email = dados.email.trim().toLowerCase();
  const operacao = dados.operacao.trim() || "Pega Oferta";
  const nome = dados.nome.trim() || "Dono";
  const criadoEm = new Date().toISOString();

  db.prepare(
    "INSERT INTO usuarios (id, nome, operacao, email, senha_hash, criado_em) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(id, nome, operacao, email, hashSenha(dados.senha), criadoEm);

  salvarConfigOperacao({ nome_vitrine: operacao });
  return { id, nome, operacao, email, criado_em: criadoEm };
}

export function autenticarUsuario(email: string, senha: string): Usuario | null {
  const db = getDbAuth();
  const row = db
    .prepare("SELECT * FROM usuarios WHERE email = ? LIMIT 1")
    .get(email.trim().toLowerCase()) as
    | (Usuario & { senha_hash: string })
    | undefined;
  if (!row) {
    registrarTentativa(email, false);
    return null;
  }
  if (!conferirSenha(senha, row.senha_hash)) {
    registrarTentativa(email, false);
    return null;
  }
  registrarTentativa(email, true);
  return {
    id: row.id,
    nome: row.nome,
    operacao: row.operacao,
    email: row.email,
    criado_em: row.criado_em,
  };
}

export function atualizarPerfilUsuario(
  userId: string,
  dados: { nome?: string; operacao?: string; email?: string }
): Usuario | null {
  const db = getDbAuth();
  const atual = db
    .prepare("SELECT id, nome, operacao, email, criado_em FROM usuarios WHERE id = ? LIMIT 1")
    .get(userId) as Usuario | undefined;
  if (!atual) return null;

  const nome = dados.nome?.trim() || atual.nome;
  const operacao = dados.operacao?.trim() || atual.operacao;
  const email = dados.email?.trim().toLowerCase() || atual.email;

  db.prepare("UPDATE usuarios SET nome = ?, operacao = ?, email = ? WHERE id = ?").run(
    nome,
    operacao,
    email,
    userId
  );
  salvarConfigOperacao({ nome_vitrine: operacao });
  return { ...atual, nome, operacao, email };
}

export function atualizarSenhaUsuario(userId: string, senhaAtual: string, novaSenha: string): boolean {
  const db = getDbAuth();
  const row = db
    .prepare("SELECT senha_hash FROM usuarios WHERE id = ? LIMIT 1")
    .get(userId) as { senha_hash: string } | undefined;
  if (!row || !conferirSenha(senhaAtual, row.senha_hash)) return false;
  db.prepare("UPDATE usuarios SET senha_hash = ? WHERE id = ?").run(hashSenha(novaSenha), userId);
  return true;
}

export function resetarContaLocal() {
  const db = getDbAuth();
  db.prepare("DELETE FROM usuarios").run();
}

/**
 * A requisicao chegou por HTTPS? Atras de proxy (Caddy/Nginx/Traefik) quem sabe e o
 * cabecalho; na instalacao direta, a URL publica configurada.
 */
export function conexaoSegura(cabecalhos: Pick<Headers, "get">): boolean {
  const proto = (cabecalhos.get("x-forwarded-proto") || "").split(",")[0].trim().toLowerCase();
  if (proto) return proto === "https";
  if ((cabecalhos.get("x-forwarded-ssl") || "").trim().toLowerCase() === "on") return true;
  for (const chave of ["NEXT_PUBLIC_APP_URL", "APP_URL"]) {
    const url = (process.env[chave] || "").trim();
    if (url) return url.toLowerCase().startsWith("https://");
  }
  return false;
}

interface OpcoesCookieSessao {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
}

/**
 * Cookie de sessao. `secure` so entra quando o painel e servido por HTTPS: em
 * http://localhost o navegador descarta cookie Secure e o login nao funcionaria.
 */
export function opcoesCookieSessao(secure: boolean): OpcoesCookieSessao {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure,
    path: "/",
    maxAge: 60 * 60 * 24 * 30,
  };
}

export async function definirSessaoCookie(userId: string) {
  const jar = await cookies();
  jar.set(COOKIE_NOME, assinarSessao(userId), opcoesCookieSessao(conexaoSegura(await headers())));
}

export async function limparSessaoCookie() {
  const jar = await cookies();
  jar.delete(COOKIE_NOME);
}

/** Confere a senha do usuario (usado para acoes destrutivas, como resetar a conta). */
export function conferirSenhaUsuario(userId: string, senha: string): boolean {
  const db = getDbAuth();
  const row = db
    .prepare("SELECT senha_hash FROM usuarios WHERE id = ? LIMIT 1")
    .get(userId) as { senha_hash: string } | undefined;
  return Boolean(row && senha && conferirSenha(senha, row.senha_hash));
}

/** Usuario dono do valor do cookie de sessao (sincrono: serve para o middleware e a /api/v1). */
export function usuarioPorCookie(valor: string | null | undefined): Usuario | null {
  if (!valor) return null;
  const uid = lerTokenSessao(valor);
  if (!uid) return null;
  const db = getDbAuth();
  const row = db
    .prepare("SELECT id, nome, operacao, email, criado_em FROM usuarios WHERE id = ? LIMIT 1")
    .get(uid) as Usuario | undefined;
  return row || null;
}

export async function usuarioAtual(): Promise<Usuario | null> {
  const jar = await cookies();
  return usuarioPorCookie(jar.get(COOKIE_NOME)?.value);
}