import { audit } from "@/lib/auth";
import { now } from "@/lib/db";
import { err, json, staffApi } from "@/lib/api";
import { inScope } from "@/lib/scope";
import { getOrder } from "@/lib/orders";
import { offerDraft, offerForOrder, saveOffer, saveOrderDetails, validateOffer } from "@/lib/offers";
import { getOrder as freshOrder, orderDocuments } from "@/lib/orders";
import { offerLink, sendOfferEmail } from "@/lib/offer-emails";

/**
 * `action: "save"` saves the offer of an order from the form (then the team looks at the preview);
 * `action: "send"` emails the saved offer to the client — only from the preview, so what is sent is what was seen.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await staffApi("orders:offer", true);
  if ("res" in a) return a.res;
  const { id } = await params;
  if (!(await inScope(a.db, a.user, "orders", id))) return err("Nu există.", 404);
  const order = await getOrder(a.db, id);
  if (!order) return err("Comanda nu există.", 404);
  const b = await json(req);
  const actor = `user:${a.user.id}`;

  if (b.action === "send") {
    const offer = await offerForOrder(a.db, id);
    if (!offer || offer.status === "accepted" || offer.status === "declined") return err("Nu există o ofertă de trimis.", 409);
    if (!offer.client_email) return err("Oferta nu are emailul clientului. Modifică oferta și completează-l.");
    await a.db.prepare("UPDATE offers SET status = 'sent', sent_at = ?, sent_to = ?, updated_at = ? WHERE id = ?").bind(now(), offer.client_email, now(), offer.id).run();
    const sent = (await offerForOrder(a.db, id))!;
    const emailed = await sendOfferEmail(sent, order, offer.client_email);
    await audit(a.db, actor, "offer.sent", "order", id, `${offer.number} → ${offer.client_email}${emailed ? "" : " (email netrimis)"}`);
    return Response.json({ ok: true, number: offer.number, link: await offerLink(sent), emailed });
  }

  // What is valued, its purpose and designated user, corrected by the team: saved on the order, and the offer's
  // texts (object, value type, approaches, standards, documents, terms) are written again from them.
  if (b.action === "details") {
    const cur = await offerForOrder(a.db, id);
    if (cur?.status === "accepted") return err("Oferta a fost deja acceptată și nu mai poate fi modificată.", 409);
    if (await a.db.prepare("SELECT 1 FROM reports WHERE order_id = ? LIMIT 1").bind(id).first()) return err("Comanda are deja raport: modifică datele pe raport.", 409);
    const s = await saveOrderDetails(a.db, order, b);
    if (!s.ok) return err(s.error);
    const o2 = (await freshOrder(a.db, id))!;
    const ev = typeof b.evaluator_id === "string" && b.evaluator_id
      ? await a.db.prepare("SELECT id, COALESCE(NULLIF(name, ''), email) AS name, anevar_no FROM users WHERE id = ?").bind(b.evaluator_id).first<{ id: string; name: string; anevar_no: string | null }>()
      : null;
    const d = offerDraft(o2, await orderDocuments(a.db, id), ev);
    await audit(a.db, actor, "order.update", "order", id, "datele cererii corectate la pregătirea ofertei");
    return Response.json({ ok: true, texts: { object_text: d.object_text, value_type: d.value_type, approaches: d.approaches, standards: d.standards, terms: d.terms }, documents: d.documents });
  }

  const v = validateOffer(b);
  if (!v.ok) return err(v.error);
  const r = await saveOffer(a.db, id, v.value, a.user.id);
  if (!r.ok) return err(r.error, 409);
  const offer = (await offerForOrder(a.db, id))!;
  if (r.created) await audit(a.db, actor, "offer.create", "order", id, offer.number);
  return Response.json({ ok: true, number: offer.number, link: await offerLink(offer) });
}
