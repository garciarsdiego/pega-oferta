import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Regressao: a vitrine publica conta um relato de "cupom expirou" por visitante. A chave usava
 * o PRIMEIRO item do X-Forwarded-For — que e justamente o que o cliente escreve; o proxy anexa
 * o IP real no fim. Tres requisicoes com X-Forwarded-For inventado expiravam qualquer cupom.
 * Agora vale o IP do proxy (ultimo item), com fallback para cookie assinado, e a deduplicacao
 * mora no banco (cupom_reportes), nao num Map em memoria.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pega-oferta-relato-"));
const cwdOriginal = process.cwd();
// O banco nasce em ./dados quando PEGA_DADOS_DIR nao existe (versao sem o PR #8): roda o teste
// dentro da pasta temporaria para nao escrever no repositorio.
process.chdir(dir);
process.env.PEGA_DADOS_DIR = dir;

const { getDbV3 } = await import("../src/lib/db-v3");
const { POST } = await import("../src/app/api/cupons/[id]/reportar/route");
const { PATCH } = await import("../src/app/api/cupons/route");

test.after(() => {
  process.chdir(cwdOriginal);
  fs.rmSync(dir, { recursive: true, force: true });
});

let seq = 0;
function criarCupom(): string {
  const id = `cup_teste_${++seq}`;
  getDbV3()
    .prepare(
      `INSERT INTO cupons (id, codigo, loja, descricao, valor_minimo, status, reportes_expirado, validade, criado_em)
       VALUES (?, ?, 'Amazon', '', 0, 'ativo', 0, '', ?)`
    )
    .run(id, `COD${seq}`, new Date().toISOString());
  return id;
}

function contexto(id: string) {
  return { params: Promise.resolve({ id }) };
}

async function relatar(id: string, headers: Record<string, string> = {}) {
  const res = await POST(
    new Request(`http://localhost/api/cupons/${id}/reportar`, { method: "POST", headers }),
    contexto(id)
  );
  return {
    status: res.status,
    body: (await res.json()) as {
      ok?: boolean;
      ja_reportado?: boolean;
      cupom?: { status: string; reportes_expirado: number };
    },
    cookie: res.headers.get("set-cookie"),
  };
}

test("conta o IP que o proxy viu (ultimo), nao o primeiro item forjado", async () => {
  const id = criarCupom();

  const primeiro = await relatar(id, { "x-forwarded-for": "203.0.113.10, 200.0.0.1" });
  assert.equal(primeiro.body.cupom?.reportes_expirado, 1);

  // Mesmo IP real, primeiro item diferente (o que o atacante controla): nao conta de novo.
  const segundo = await relatar(id, { "x-forwarded-for": "198.51.100.77, 200.0.0.1" });
  assert.equal(segundo.body.ja_reportado, true);
  assert.equal(segundo.body.cupom, undefined);

  const linhas = getDbV3()
    .prepare("SELECT COUNT(*) as n FROM cupom_reportes WHERE cupom_id = ?")
    .get(id) as { n: number };
  assert.equal(linhas.n, 1);
});

test("tres IPs distintos expiram o cupom; o mesmo IP nao soma", async () => {
  const id = criarCupom();

  const a = await relatar(id, { "x-forwarded-for": "200.0.0.1" });
  assert.equal(a.body.cupom?.status, "ativo");

  const b = await relatar(id, { "x-forwarded-for": "200.0.0.2" });
  assert.equal(b.body.cupom?.status, "acabando");

  const repetido = await relatar(id, { "x-forwarded-for": "200.0.0.2" });
  assert.equal(repetido.body.ja_reportado, true);

  const c = await relatar(id, { "x-forwarded-for": "200.0.0.3" });
  assert.equal(c.body.cupom?.status, "expirado");
  assert.equal(c.body.cupom?.reportes_expirado, 3);
});

test("user-agent diferente no mesmo IP nao vale como outro visitante", async () => {
  const id = criarCupom();
  await relatar(id, { "x-forwarded-for": "200.0.0.9", "user-agent": "Navegador A" });
  const outro = await relatar(id, { "x-forwarded-for": "200.0.0.9", "user-agent": "Navegador B" });
  assert.equal(outro.body.ja_reportado, true);
  assert.equal(outro.body.cupom, undefined);
});

test("sem proxy, o cookie assinado identifica o visitante", async () => {
  const id = criarCupom();

  const primeiro = await relatar(id);
  assert.equal(primeiro.body.cupom?.reportes_expirado, 1);
  assert.ok(primeiro.cookie, "primeira visita recebe o cookie");
  assert.match(primeiro.cookie!, /HttpOnly/);
  assert.match(primeiro.cookie!, /SameSite=Lax/);

  const valor = primeiro.cookie!.split(";")[0]!;
  const segundo = await relatar(id, { cookie: valor });
  assert.equal(segundo.body.ja_reportado, true);
  assert.equal(segundo.body.cupom, undefined);
});

test("cookie de visitante adulterado nao passa pelo anterior", async () => {
  const id = criarCupom();

  const primeiro = await relatar(id);
  const [nome, valor] = primeiro.cookie!.split(";")[0]!.split("=");
  const [idVisitante, assinatura] = valor!.split(".");
  const forjado = `${nome}=${idVisitante}.${assinatura!.slice(0, -2)}xx`;

  const segundo = await relatar(id, { cookie: forjado });
  assert.notEqual(segundo.body.ja_reportado, true);
  assert.equal(segundo.body.cupom?.reportes_expirado, 2);
});

test("reativar o cupom zera os relatos antigos", async () => {
  const id = criarCupom();
  for (const ip of ["200.0.1.1", "200.0.1.2", "200.0.1.3"]) {
    await relatar(id, { "x-forwarded-for": ip });
  }

  const res = await PATCH(
    new Request("http://localhost/api/cupons", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id, status: "ativo" }),
    })
  );
  assert.equal(res.status, 200);

  const depois = await relatar(id, { "x-forwarded-for": "200.0.1.4" });
  assert.equal(depois.body.cupom?.reportes_expirado, 1);
  assert.equal(depois.body.cupom?.status, "ativo");
});

test("cupom inexistente responde 404 sem gravar relato", async () => {
  const res = await POST(
    new Request("http://localhost/api/cupons/cup_nao_existe/reportar", {
      method: "POST",
      headers: { "x-forwarded-for": "200.0.2.1" },
    }),
    contexto("cup_nao_existe")
  );
  assert.equal(res.status, 404);
});
