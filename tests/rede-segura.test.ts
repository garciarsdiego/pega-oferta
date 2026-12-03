import test from "node:test";
import assert from "node:assert/strict";
import { ipPrivado, urlPublica } from "../src/lib/rede-segura";

/**
 * Guarda de SSRF: todo fetch do servidor para link de mensagem/fonte passa por aqui.
 * Se estes casos furarem, o painel volta a poder acessar a propria maquina e a rede interna.
 */
test("bloqueia loopback, rede interna e metadados de nuvem", () => {
  for (const ip of [
    "127.0.0.1",
    "127.10.20.30",
    "10.0.0.5",
    "172.16.0.1",
    "192.168.0.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
  ]) {
    assert.equal(ipPrivado(ip), true, `${ip} deveria ser bloqueado`);
  }
});

test("bloqueia IPv6 local e IPv4 escondido dentro de IPv6", () => {
  for (const ip of ["::1", "::", "fc00::1", "fe80::1", "::ffff:127.0.0.1", "64:ff9b::7f00:1"]) {
    assert.equal(ipPrivado(ip), true, `${ip} deveria ser bloqueado`);
  }
});

test("libera endereco publico", () => {
  assert.equal(ipPrivado("8.8.8.8"), false);
  assert.equal(ipPrivado("1.1.1.1"), false);
  assert.equal(ipPrivado("2606:4700:4700::1111"), false);
});

test("urlPublica recusa esquema, host e credenciais invalidas", async () => {
  assert.equal(await urlPublica("http://127.0.0.1:4320/status"), false);
  assert.equal(await urlPublica("http://localhost:3000/"), false);
  assert.equal(await urlPublica("http://[::1]:3000/"), false);
  assert.equal(await urlPublica("file:///etc/passwd"), false);
  assert.equal(await urlPublica("http://usuario:senha@example.com/"), false);
  assert.equal(await urlPublica("nao-e-url"), false);
});
