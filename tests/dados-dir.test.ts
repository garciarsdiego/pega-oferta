import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Regressao: o banco ignorava PEGA_DADOS_DIR e caia sempre em ./dados do cwd.
 * Em systemd/pm2 (cwd diferente) o painel abria um banco vazio enquanto o coletor
 * e o servico do WhatsApp usavam outra pasta — dois "instalado" diferentes.
 */

const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "pega-oferta-dados-"));
const dadosDir = path.join(raiz, "volume-dados");
const cwdAntes = process.cwd();
process.env.PEGA_DADOS_DIR = dadosDir;

const { getDb } = await import("../src/lib/db");

test.after(() => {
  process.chdir(cwdAntes);
  delete process.env.PEGA_DADOS_DIR;
  fs.rmSync(raiz, { recursive: true, force: true });
});

test("banco nasce em PEGA_DADOS_DIR, nao no cwd", () => {
  // cwd de trabalho qualquer: antes o banco aparecia aqui.
  const outroCwd = path.join(raiz, "outro-cwd");
  fs.mkdirSync(outroCwd, { recursive: true });
  process.chdir(outroCwd);

  getDb();

  assert.equal(fs.existsSync(path.join(dadosDir, "pega-oferta.db")), true);
  assert.equal(fs.existsSync(path.join(outroCwd, "dados")), false);
});
