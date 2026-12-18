import { audit } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { err } from "@/lib/api";
import { addDocument, getOrder, orderDocuments } from "@/lib/orders";
import { offerByToken } from "@/lib/offers";

const MAX_DOCS = 40;

/**
 * Public: after accepting the offer, the client uploads the documents asked in it. The secret token in the link is
 * the authorisation; files can only be added (never listed with their content or downloaded from here).
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const db = await getDb();
  if (!db) return err("Serviciul nu este disponibil momentan.", 503);
  const { token } = await params;
  const offer = await offerByToken(db, token);
  if (!offer || offer.status !== "accepted") return err("Documentele se încarcă după acceptarea ofertei.", 409);
  const order = await getOrder(db, offer.order_id);
  if (!order || order.status === "cancelled") return err("Oferta nu mai este valabilă.", 409);
  const form = await req.formData().catch(() => null);
  const files = (form?.getAll("file") ?? []).filter((f): f is File => f instanceof File).slice(0, 10);
  if (!files.length) return err("Alege cel puțin un fișier.");
  const have = (await orderDocuments(db, order.id)).length;
  if (have + files.length > MAX_DOCS) return err("Ai încărcat deja multe documente. Trimite restul pe email la contact@valuefy.ro.", 409);
  const added: string[] = [];
  for (const f of files) {
    const r = await addDocument(db, { id: order.id, seq: order.seq, property_type: order.property_type ?? "other" }, f, "other", "client:offer");
    if (!r.ok) return Response.json({ error: r.error, added }, { status: 400 });
    added.push(f.name);
  }
  await audit(db, "client:offer", "order.documents", "order", order.id, `${added.length} document${added.length === 1 ? "" : "e"} încărcat${added.length === 1 ? "" : "e"} de client: ${added.join(", ").slice(0, 300)}`);
  return Response.json({ ok: true, added });
}
