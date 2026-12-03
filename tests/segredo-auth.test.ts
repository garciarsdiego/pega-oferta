import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Regressao: no primeiro boot, painel e coletor subindo juntos geravam segredos
 * diferentes e o INSERT ... DO UPDATE fazia o ultimo sobrescrever o primeiro.
 * Os cookies assinados com o segredo perdedor deixavam de valer e todo mundo caia
 * de volta no login. Quem chega primeiro tem que vencer; o outro le o que existe.
 */

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pega-oferta-segredo-"));
process.env.PEGA_DADOS_DIR = dir;

const { getDb } = await import("../src/lib/db");
const { getSecret, gravarSegredoSeAusente } = await import("../src/lib/auth");

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test("primeiro boot cria o segredo e os boots seguintes reaproveitam", () => {
  const primeiro = getSecret();
  const segundo = getSecret();

  assert.match(primeiro, /^[0-9a-f]{64}$/);
  assert.equal(segundo, primeiro);

  const linhas = getDb()
    .prepare("SELECT COUNT(*) as total FROM configuracoes WHERE chave = 'auth_secret'")
    .get() as { total: number };
  assert.equal(linhas.total, 1);
});

test("processo que perde a corrida nao sobrescreve o segredo do primeiro", () => {
  const db = getDb();
  const original = getSecret();

  // Simula o outro processo: ele gerou um segredo proprio e tentou gravar depois.
  const vencedor = gravarSegredoSeAusente(db, "segredo-do-outro-processo");

  assert.equal(vencedor, original, "quem grava depois tem que aceitar o segredo que ja estava la");
  assert.equal(getSecret(), original, "o segredo assinado pelo primeiro processo continua valendo");
});
