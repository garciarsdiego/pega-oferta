import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Regressao: endpoint de conexao e cadastrado no painel e era aberto com fetch cru.
 * Um webhook/Z-API/Evolution apontando para 127.0.0.1 ou 169.254.169.254 fazia o
 * servidor acessar a propria maquina (SSRF), tanto no "Testar" quanto no disparo.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pega-oferta-conexoes-"));
process.env.PEGA_DADOS_DIR = dir;

import type { Conexao } from "../src/lib/db";

const { getDb } = await import("../src/lib/db");
const { enviarParaConexao } = await import("../src/lib/disparador");
const { POST } = await import("../src/app/api/conexoes/testar/route");

let acessos = 0;
const servidor = http.createServer((_req, res) => {
  acessos++;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end("{}");
});

await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", () => resolver()));
const porta = (servidor.address() as { port: number }).port;
const alvoLocal = `http://127.0.0.1:${porta}`;

test.after(async () => {
  await new Promise<void>((resolver) => servidor.close(() => resolver()));
  fs.rmSync(dir, { recursive: true, force: true });
});

function conexao(parcial: Partial<Conexao> & Pick<Conexao, "id" | "tipo">): Conexao {
  return {
    nome: "Teste",
    marca_id: "mrc_principal",
    destino: "grupo-teste",
    endpoint: "",
    token: "token-teste",
    instancia: "instancia-teste",
    ativa: 1,
    ultimo_status: "nao_testada",
    criado_em: new Date().toISOString(),
    ...parcial,
  };
}

test("webhook, Z-API e Evolution nao acessam endereco local", async () => {
  const casos: Conexao[] = [
    conexao({ id: "cnx_webhook_ssrf", tipo: "webhook", endpoint: `${alvoLocal}/hook` }),
    conexao({ id: "cnx_zapi_ssrf", tipo: "whatsapp_zapi", endpoint: `${alvoLocal}/zapi` }),
    conexao({
      id: "cnx_evolution_ssrf",
      tipo: "whatsapp_evolution",
      endpoint: alvoLocal,
    }),
  ];

  for (const cnx of casos) {
    const resultado = await enviarParaConexao(cnx, "mensagem de teste", "");
    assert.equal(resultado.ok, false, `${cnx.tipo} deveria ser recusado`);
    assert.match(resultado.detalhe, /bloquead[oa]/i, `${cnx.tipo}: ${resultado.detalhe}`);
  }

  assert.equal(acessos, 0, "o servidor nao pode ter feito request para 127.0.0.1");
});

test("botao Testar do painel tambem passa pelo filtro de endereco local", async () => {
  const db = getDb();
  const cnx = conexao({ id: "cnx_testar_ssrf", tipo: "webhook", endpoint: `${alvoLocal}/hook` });
  db.prepare(
    `INSERT INTO conexoes (id, tipo, nome, marca_id, destino, endpoint, token, instancia, ativa, ultimo_status, criado_em)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    cnx.id,
    cnx.tipo,
    cnx.nome,
    cnx.marca_id,
    cnx.destino,
    cnx.endpoint,
    cnx.token,
    cnx.instancia,
    cnx.ativa,
    cnx.ultimo_status,
    cnx.criado_em
  );

  const resposta = await POST(
    new Request("http://localhost/api/conexoes/testar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: cnx.id }),
    })
  );
  const corpo = (await resposta.json()) as { ok: boolean; detalhe: string };

  assert.equal(corpo.ok, false);
  assert.match(corpo.detalhe, /bloquead[oa]/i);
  assert.equal(acessos, 0, "o servidor nao pode ter feito request para 127.0.0.1");

  const status = db.prepare("SELECT ultimo_status FROM conexoes WHERE id = ?").get(cnx.id) as {
    ultimo_status: string;
  };
  assert.equal(status.ultimo_status, "erro");
});
