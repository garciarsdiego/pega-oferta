import { NextResponse } from "next/server";
import { getDbV3, type Cupom } from "@/lib/db-v3";
import { identidadeDoRelato } from "@/lib/visitante";

export const dynamic = "force-dynamic";

// Vitrine publica: cada visitante conta uma vez por cupom por dia; 3 visitantes diferentes
// marcam o cupom como expirado. A contagem mora no banco (cupom_reportes), nao num Map em
// memoria que zera no restart e nao e compartilhado entre instancias.
const DIAS_RETENCAO = 180;

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const db = getDbV3();

  const cupom = db.prepare("SELECT * FROM cupons WHERE id = ?").get(id) as Cupom | undefined;
  if (!cupom) return NextResponse.json({ erro: "Cupom nao encontrado." }, { status: 404 });

  const identidade = identidadeDoRelato(req.headers);
  const agora = new Date();
  const dia = agora.toISOString().slice(0, 10);

  // ON CONFLICT DO NOTHING + PRIMARY KEY: quem relata duas vezes no mesmo dia nao soma dois.
  const inseriu = db
    .prepare(
      `INSERT INTO cupom_reportes (cupom_id, identidade, dia, criado_em)
       VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`
    )
    .run(id, identidade.chave, dia, agora.toISOString()).changes;

  const responder = (corpo: unknown) => {
    const res = NextResponse.json(corpo);
    if (identidade.cookie) res.headers.append("set-cookie", identidade.cookie);
    return res;
  };

  if (!inseriu) return responder({ ok: true, ja_reportado: true });

  // Relatos antigos nao influenciam mais nenhum cupom; limpa de passagem.
  const limite = new Date(agora.getTime() - DIAS_RETENCAO * 86_400_000).toISOString();
  db.prepare("DELETE FROM cupom_reportes WHERE criado_em < ?").run(limite);

  // DISTINCT: o mesmo visitante voltando em outro dia nao vale como um segundo relato.
  const total = (
    db
      .prepare("SELECT COUNT(DISTINCT identidade) as n FROM cupom_reportes WHERE cupom_id = ?")
      .get(id) as { n: number }
  ).n;

  // Nunca "des-expira": expirado a mao ou por relatos continua expirado.
  const status =
    total >= 3 || cupom.status === "expirado"
      ? "expirado"
      : total >= 2
        ? "acabando"
        : cupom.status;

  db.prepare("UPDATE cupons SET reportes_expirado = ?, status = ? WHERE id = ?").run(
    total,
    status,
    id
  );

  const atualizado = db.prepare("SELECT * FROM cupons WHERE id = ?").get(id);
  return responder({ cupom: atualizado });
}
