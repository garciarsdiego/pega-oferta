import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getDb } from "../src/lib/db";
import { coletarFonteRss } from "../src/lib/coletor";

/**
 * Regressao: uma fonte RSS cadastrada com endereco local/interno (ou um feed publico que
 * redireciona para um) nao pode fazer o servidor acessar a propria maquina nem 169.254.169.254.
 */
test("coleta de fonte nao acessa endereco local", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pega-oferta-ssrf-"));
  const cwdAnterior = process.cwd();
  let acessos = 0;
  const servidor = http.createServer((_req, res) => {
    acessos++;
    res.writeHead(200, { "Content-Type": "application/rss+xml" });
    res.end("<rss><channel></channel></rss>");
  });

  await new Promise<void>((resolver) => servidor.listen(0, "127.0.0.1", () => resolver()));
  const porta = (servidor.address() as { port: number }).port;
  process.chdir(dir);

  try {
    const db = getDb();
    const agora = new Date().toISOString();
    db.prepare(
      `INSERT INTO fontes (id, nome, tipo, url, loja_padrao, marca_id, ativa, intervalo_min, ultima_coleta, total_coletadas, criado_em)
       VALUES (?, ?, 'rss', ?, 'outra', 'mrc_principal', 1, 15, NULL, 0, ?)`
    ).run("fnt_ssrf_teste", "Fonte interna", `http://127.0.0.1:${porta}/feed`, agora);

    const fonte = db.prepare("SELECT * FROM fontes WHERE id = ?").get("fnt_ssrf_teste");
    const resultado = await coletarFonteRss(fonte as never);

    assert.match(String(resultado.erro || ""), /bloqueado/i);
    assert.equal(acessos, 0, "o servidor nao pode ter feito o request para 127.0.0.1");
  } finally {
    process.chdir(cwdAnterior);
    await new Promise<void>((resolver) => servidor.close(() => resolver()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
