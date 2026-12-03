import test from "node:test";
import assert from "node:assert/strict";

import { conexaoSegura, opcoesCookieSessao } from "../src/lib/auth";

/**
 * Regressao: o cookie de sessao saia sem Secure. Num painel publicado por HTTPS
 * (proxy com TLS na frente), o navegador aceitava mandar o cookie tambem em http
 * para o mesmo dominio. Agora Secure liga so quando a requisicao veio por HTTPS,
 * porque em http://localhost um cookie Secure seria descartado e o login cairia.
 */

test("cookie so leva Secure quando a requisicao chegou por HTTPS", () => {
  assert.equal(conexaoSegura(new Headers({ "x-forwarded-proto": "https" })), true);
  assert.equal(conexaoSegura(new Headers({ "x-forwarded-proto": "http" })), false);
  assert.equal(conexaoSegura(new Headers({ "x-forwarded-proto": "https, http" })), true);
  assert.equal(conexaoSegura(new Headers({ "x-forwarded-ssl": "on" })), true);

  // Sem proxy: vale a URL publica configurada; sem nada configurado, http (local).
  const antesApp = process.env.NEXT_PUBLIC_APP_URL;
  const antesUrl = process.env.APP_URL;
  delete process.env.APP_URL;

  process.env.NEXT_PUBLIC_APP_URL = "https://ofertas.exemplo.com.br";
  assert.equal(conexaoSegura(new Headers()), true);

  process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
  assert.equal(conexaoSegura(new Headers()), false);

  delete process.env.NEXT_PUBLIC_APP_URL;
  assert.equal(conexaoSegura(new Headers()), false);

  if (antesApp === undefined) delete process.env.NEXT_PUBLIC_APP_URL;
  else process.env.NEXT_PUBLIC_APP_URL = antesApp;
  if (antesUrl !== undefined) process.env.APP_URL = antesUrl;
});

test("opcoes do cookie mantem httpOnly/lax e ligam Secure so no HTTPS", () => {
  const http = opcoesCookieSessao(false);
  const https = opcoesCookieSessao(true);

  for (const opcoes of [http, https]) {
    assert.equal(opcoes.httpOnly, true);
    assert.equal(opcoes.sameSite, "lax");
    assert.equal(opcoes.path, "/");
  }
  assert.equal(http.secure, false);
  assert.equal(https.secure, true);
});
