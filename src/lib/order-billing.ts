// The billing details a client gives after accepting an offer: a person or a company. They stay on the order until
// the team processes it; the client record and the contract are then made from them.
import { audit } from "./auth";
import { now } from "./db";

export type OrderBilling = {
  kind: "pf" | "pj"; name: string; cui: string; reg_no: string; rep: string; rep_role: string;
  address: string; city: string; county: string; email: string; phone: string;
};

export const orderBilling = (o: { billing_json?: string | null }): OrderBilling | null => {
  try { return o.billing_json ? (JSON.parse(o.billing_json) as OrderBilling) : null; } catch { return null; }
};

export function validateBilling(b: Record<string, unknown>): { ok: true; value: OrderBilling } | { ok: false; error: string } {
  const s = (k: string, max = 200) => (typeof b[k] === "string" ? (b[k] as string).trim().replace(/\s+/g, " ").slice(0, max) : "");
  const kind = b.kind === "pj" ? "pj" : "pf";
  const name = s("name", 160), address = s("address", 300), city = s("city", 80), county = s("county", 60);
  const cui = s("cui", 20).toUpperCase().replace(/\s/g, ""), reg = s("reg_no", 40).toUpperCase(), rep = s("rep", 120), role = s("rep_role", 60);
  const email = s("email", 160).toLowerCase(), phone = s("phone", 30);
  if (name.length < 3) return { ok: false, error: kind === "pj" ? "Scrie denumirea firmei." : "Scrie numele și prenumele." };
  if (!address || !city) return { ok: false, error: "Completează adresa și localitatea." };
  if (kind === "pj" && !/^(RO)?\d{2,10}$/.test(cui)) return { ok: false, error: "Scrie CUI-ul firmei (doar cifre, cu sau fără RO)." };
  if (kind === "pj" && !rep) return { ok: false, error: "Scrie numele reprezentantului legal." };
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { ok: false, error: "Emailul nu pare valid." };
  return { ok: true, value: { kind, name, cui: kind === "pj" ? cui : "", reg_no: kind === "pj" ? reg : "", rep: kind === "pj" ? rep : "", rep_role: kind === "pj" ? role : "", address, city, county, email, phone } };
}

export async function saveOrderBilling(db: D1Database, orderId: string, v: OrderBilling) {
  await db.prepare("UPDATE orders SET billing_json = ?, billing_at = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(v), now(), now(), orderId).run();
  await audit(db, "client:offer", "order.billing", "order", orderId, `date de facturare completate de client: ${v.kind === "pj" ? `${v.name} · CUI ${v.cui}` : `${v.name} · persoană fizică`}`);
}

/** Writes the billing details on the client record when the order is processed: only what the record lacks. */
export async function applyBilling(db: D1Database, clientId: string, v: OrderBilling) {
  const t = now();
  await db.prepare(`UPDATE entities SET billing_address = COALESCE(NULLIF(billing_address, ''), ?), city = COALESCE(NULLIF(city, ''), ?), county = COALESCE(NULLIF(county, ''), NULLIF(?, '')),
      cui = COALESCE(NULLIF(cui, ''), NULLIF(?, '')), reg_no = COALESCE(NULLIF(reg_no, ''), NULLIF(?, '')),
      email = COALESCE(NULLIF(email, ''), NULLIF(?, '')), phone = COALESCE(NULLIF(phone, ''), NULLIF(?, '')), updated_at = ? WHERE id = ?`)
    .bind(v.address, v.city, v.county, v.cui, v.reg_no, v.email, v.phone, t, clientId).run();
  if (v.kind === "pj" && v.rep) {
    const same = await db.prepare("SELECT id FROM entity_contacts WHERE entity_id = ? AND lower(trim(name)) = lower(trim(?)) LIMIT 1").bind(clientId, v.rep).first<{ id: string }>();
    if (!same) {
      const any = await db.prepare("SELECT 1 FROM entity_contacts WHERE entity_id = ? AND is_primary = 1 LIMIT 1").bind(clientId).first();
      await db.prepare("INSERT INTO entity_contacts (id, entity_id, name, role, is_primary, created_at) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(crypto.randomUUID(), clientId, v.rep, v.rep_role || "Administrator", any ? 0 : 1, t).run();
    }
  }
}
