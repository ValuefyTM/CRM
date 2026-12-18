// Server-only: valuation orders and their documents.
import type { ScopeFilter } from "./scope";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { now, uuid } from "./db";
import { validEmail } from "./crypto";
import { AREA_FIELDS, BANKS, DOCS, MAX_FILE_MB, PROPERTY_TYPES, PURPOSES, type PropertyType } from "./order-labels";
import type { User } from "./users";
import { fileHeaders, fileType } from "./file-response";
import { isZip, unzipDocs } from "./unzip-docs";

export * from "./order-labels";

/** Fields of an order placed in the portal (all filled in); orders from banks, collaborations or Glide may leave them empty. */
type PortalFields = {
  property_type: PropertyType; city: string; address: string; surface_area: number | null; land_area: number | null; rooms: number | null;
  purpose: string; bank: string | null; urgent: number;
  client_name: string; client_phone: string; client_email: string | null;
  contact_name: string | null; contact_phone: string | null; inspection_notes: string | null; may_contact_client: number; notes: string | null;
};
type Nullable<T> = { [K in keyof T]: T[K] | null };

export type Order = Nullable<Pick<PortalFields, "property_type" | "city" | "address" | "purpose" | "client_name" | "client_phone">> &
  Omit<PortalFields, "property_type" | "city" | "address" | "purpose" | "client_name" | "client_phone"> & {
  id: string; seq: number | null; source: "partner" | "client" | "bank" | "collab" | "site" | "direct"; lead_id: string | null; created_by: string | null; partner_id: string | null;
  status: string; docs_missing: number; viewed_at: string | null; viewed_by: string | null; created_at: string; updated_at: string;
  cancel_reason?: string | null; cancelled_at?: string | null;
  // bank / collaboration / Glide orders
  glide_id: string | null; contract_id: string | null; collaboration_id: string | null; client_id: string | null; bank_id: string | null;
  bank_branch: string | null; bank_ref: string | null; report_type: string | null; fee: number | null; share: number | null; fee_net: number | null;
  referral_order_id: string | null; ordered_on: string | null; intake: string | null; bank_link: string | null; processed_at: string | null;
  assets_json: string | null; reports_json: string | null; statement_id: string | null;
  /** Billing details the client filled in after accepting the offer (see order-billing.ts). */
  billing_json?: string | null; billing_at?: string | null;
  /** Collaboration: the collaborating firm's number of the report, typed with the order. */
  collab_report_number?: string | null;
  /** The fee with VAT when known as such (a grid "cu TVA"): the invoice is issued on it, VAT included. */
  fee_gross?: number | null;
  /** the collaborator who brought the work (entity of kind "broker") */
  /** "Recomandată de": the collaborator's account (referral_id: an older pick among the entities) */
  referral_id?: string | null; referral_user_id?: string | null; referral_name?: string | null;
  /** a collaborator's portal order worked through a collaboration order: that order */
  linked_order_id?: string | null;
  /** a valuation note: its initial report */
  parent_report_id?: string | null;
  // joined
  creator_name: string | null; creator_email: string | null; partner_name: string | null; doc_count: number;
  creator_avatar_at?: string | null; referral_avatar_at?: string | null;
  collab_firm: string | null; contract_number: string | null; contract_kind: string | null;
  /** the bank's logo (bank orders) and the order's latest report */
  bank_logo: string | null; report_id: string | null; report_number: string | null; report_phase?: string | null;
};

export type OrderDocument = {
  id: string; order_id: string; kind: string; filename: string; content_type: string | null; size_bytes: number; r2_key: string; uploaded_by: string; created_at: string;
  uploader_name: string | null; uploader_kind: string | null;
};

const SELECT = `SELECT o.*, u.name AS creator_name, u.email AS creator_email, u.avatar_at AS creator_avatar_at, (SELECT x.avatar_at FROM users x WHERE x.id = o.referral_user_id) AS referral_avatar_at, p.name AS partner_name, COALESCE((SELECT COALESCE(NULLIF(x.name, ''), x.email) FROM users x WHERE x.id = o.referral_user_id), (SELECT x.name FROM entities x WHERE x.id = o.referral_id)) AS referral_name,
  (SELECT COUNT(*) FROM order_documents d WHERE d.order_id = o.id) AS doc_count,
  (SELECT e.name FROM collaborations c JOIN entities e ON e.id = c.firm_id WHERE c.id = o.collaboration_id) AS collab_firm,
  k.number AS contract_number, k.kind AS contract_kind, (SELECT x.lead_id FROM order_leads x WHERE x.order_id = o.id) AS lead_id,
  (SELECT b.logo_url FROM entities b WHERE b.id = o.bank_id) AS bank_logo,
  (SELECT r.id FROM reports r WHERE r.order_id = COALESCE(o.linked_order_id, o.id) ORDER BY r.created_at DESC LIMIT 1) AS report_id,
  (SELECT r.number FROM reports r WHERE r.order_id = COALESCE(o.linked_order_id, o.id) ORDER BY r.created_at DESC LIMIT 1) AS report_number,
  -- where the work is (for the CRM's status): the report's phase, from its stage and inspections
  (SELECT CASE WHEN r.delivered_at IS NOT NULL OR r.status = 'done' THEN 'delivered' WHEN r.status = 'suspended' THEN 'suspended' WHEN r.status = 'cancelled' THEN 'cancelled'
      WHEN r.stage = 'review' THEN 'review'
      WHEN r.stage = 'drafting' OR (EXISTS (SELECT 1 FROM inspections i WHERE i.report_id = r.id AND i.status = 'done')
        AND NOT EXISTS (SELECT 1 FROM inspections i WHERE i.report_id = r.id AND i.status IN ('to_schedule', 'scheduled'))) THEN 'drafting'
      WHEN EXISTS (SELECT 1 FROM inspections i WHERE i.report_id = r.id AND i.status = 'scheduled') THEN 'scheduled' ELSE 'processed' END
    FROM reports r WHERE r.order_id = COALESCE(o.linked_order_id, o.id) ORDER BY r.created_at DESC LIMIT 1) AS report_phase
  FROM orders o LEFT JOIN users u ON u.id = o.created_by LEFT JOIN partners p ON p.id = o.partner_id LEFT JOIN contracts k ON k.id = o.contract_id`;

// ---------- validation ----------

export type OrderInput = PortalFields;

const str = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) && n > 0 && n < 1e7 ? Math.round(n * 100) / 100 : null;
};
const digits = (s: string) => s.replace(/\D/g, "").length;

/** Same rules as the wizard (design handoff § Validări). Clients order for themselves, so their contact data come from the account. */
export function validateOrder(body: unknown, user: User): { ok: true; value: OrderInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const type = str(b.property_type, 20) as PropertyType;
  if (!PROPERTY_TYPES.some(([k]) => k === type)) return { ok: false, error: "Alege tipul proprietății." };
  const city = str(b.city, 80);
  const address = str(b.address, 240);
  if (!city || !address) return { ok: false, error: "Completează localitatea și adresa proprietății." };
  const purpose = str(b.purpose, 60);
  if (!(PURPOSES as readonly string[]).includes(purpose)) return { ok: false, error: "Alege scopul evaluării." };
  const bank = purpose === "Credit bancar" ? str(b.bank, 60) : "";
  // the bank is checked against the CRM's banks by the order route (portalBanks), which also sets bank_id

  const self = user.kind === "client";
  const client_name = self ? user.company || user.name : str(b.client_name, 120);
  const client_phone = str(self ? b.client_phone || user.phone : b.client_phone, 40);
  const client_email = self ? user.email : str(b.client_email, 160) || null;
  if (!client_name) return { ok: false, error: "Completează numele clientului." };
  if (digits(client_phone) < 9) return { ok: false, error: "Numărul de telefon al clientului pare incomplet." };
  if (client_email && !validEmail(client_email)) return { ok: false, error: "Adresa de email a clientului nu pare validă." };

  const other = b.other_contact === true;
  const contact_name = other ? str(b.contact_name, 120) : "";
  const contact_phone = other ? str(b.contact_phone, 40) : "";
  if (other && (!contact_name || digits(contact_phone) < 9)) return { ok: false, error: "Completează numele și telefonul persoanei de contact la inspecție." };

  const area = AREA_FIELDS[type];
  return {
    ok: true,
    value: {
      property_type: type, city, address,
      surface_area: area.surface ? num(b.surface_area) : null,
      land_area: area.land ? num(b.land_area) : null,
      rooms: area.rooms ? (num(b.rooms) ? Math.round(num(b.rooms)!) : null) : null,
      purpose, bank: bank || null, urgent: b.urgent === true ? 1 : 0,
      client_name, client_phone, client_email,
      contact_name: contact_name || null, contact_phone: contact_phone || null,
      inspection_notes: str(b.inspection_notes, 2000) || null,
      may_contact_client: b.may_contact_client === false ? 0 : 1,
      notes: str(b.notes, 4000) || null,
    },
  };
}

// ---------- read / write ----------

/** The banks a collaborator can choose (the CRM's banks and IFNs), with the logo through the portal's own address. */
export async function portalBanks(db: D1Database) {
  const { results } = await db.prepare(`SELECT id, name, code, logo_url FROM entities WHERE kind IN ('bank', 'ifn') AND name IS NOT NULL AND name <> '' ORDER BY kind = 'ifn', name`)
    .all<{ id: string; name: string; code: string | null; logo_url: string | null }>().catch(() => ({ results: [] as { id: string; name: string; code: string | null; logo_url: string | null }[] }));
  return results.map((b) => ({ id: b.id, name: b.name, code: b.code, logo: b.logo_url && !b.logo_url.startsWith("lost:") ? `/api/portal/bank-logo/${encodeURIComponent(b.id)}` : null }));
}
export type PortalBank = Awaited<ReturnType<typeof portalBanks>>[number];

export async function createOrder(db: D1Database, user: User, v: OrderInput, bankId: string | null = null) {
  const id = uuid();
  // Sequential reference (CO-1001, CO-1002…); retry if two orders race for the same number.
  for (let attempt = 0; attempt < 5; attempt++) {
    const next = ((await db.prepare("SELECT MAX(seq) AS m FROM orders").first<{ m: number | null }>())?.m ?? 1000) + 1;
    try {
      await db
        .prepare(
          `INSERT INTO orders (id, seq, source, created_by, partner_id, property_type, city, address, surface_area, land_area, rooms, purpose, bank, urgent,
            client_name, client_phone, client_email, contact_name, contact_phone, inspection_notes, may_contact_client, notes, docs_missing, client_id, referral_user_id, bank_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(
          id, next, user.kind === "partner" ? "partner" : "client", user.id, user.kind === "partner" ? user.partner_id : null,
          v.property_type, v.city, v.address, v.surface_area, v.land_area, v.rooms, v.purpose, v.bank, v.urgent,
          v.client_name, v.client_phone, v.client_email, v.contact_name, v.contact_phone, v.inspection_notes, v.may_contact_client, v.notes,
          user.kind === "client" ? user.entity_id ?? null : null,
          // a collaborator's order: they brought the work ("Recomandată de")
          user.kind === "partner" ? user.id : null,
          bankId,
        )
        .run();
      return { id, seq: next };
    } catch (e) {
      if (!String(e).includes("UNIQUE")) throw e;
    }
  }
  throw new Error("Nu am putut numerota comanda.");
}

export async function getOrder(db: D1Database, id: string) {
  return db.prepare(`${SELECT} WHERE o.id = ?`).bind(id).first<Order>();
}

/** Orders a portal user may see: every order of their firm (partners) or their own (clients). */
export const canSee = (user: User, o: Pick<Order, "created_by" | "partner_id">) =>
  o.created_by === user.id;

export async function ordersFor(db: D1Database, user: User) {
  // only the orders the person placed (a collaborator does not see the colleagues' orders of their firm)
  const { results } = await db.prepare(`${SELECT} WHERE o.created_by = ? ORDER BY o.created_at DESC`).bind(user.id).all<Order>();
  return results;
}

/** `scope`: only the orders the user works on (Permisiuni: Comenzi, „Pe ce date”; see scope.ts). */
export async function allOrders(db: D1Database, scope?: ScopeFilter) {
  const { results } = await (scope
    ? db.prepare(`${SELECT} WHERE ${scope.sql} ORDER BY o.created_at DESC LIMIT 10000`).bind(...scope.binds)
    : db.prepare(`${SELECT} ORDER BY o.created_at DESC LIMIT 10000`)).all<Order>();
  return results;
}

export async function orderDocuments(db: D1Database, orderId: string) {
  const { results } = await db
    .prepare(
      `SELECT d.*, u.name AS uploader_name, u.kind AS uploader_kind FROM order_documents d LEFT JOIN users u ON u.id = d.uploaded_by
       WHERE d.order_id = ? ORDER BY d.created_at`,
    )
    .bind(orderId)
    .all<OrderDocument>();
  return results;
}

/** Required documents still missing, by label. */
export function missingDocs(type: PropertyType | null, docs: Pick<OrderDocument, "kind">[]) {
  if (!type) return [];
  const have = new Set(docs.map((d) => d.kind));
  return DOCS[type].filter((d) => !d.optional && !have.has(d.key));
}

// ---------- files (R2) ----------

export async function bucket(): Promise<R2Bucket | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as { FILES?: R2Bucket }).FILES ?? null;
  } catch {
    return null;
  }
}

const OK_EXT = /\.(pdf|jpe?g|png|heic|heif|webp|docx?)$/i;

/** Stores one uploaded file for an order and updates the "documents missing" flag. */
export async function addDocument(db: D1Database, order: { id: string; seq: number | null; property_type: PropertyType }, file: File, kind: string, userId: string) {
  const r2 = await bucket();
  if (!r2) return { ok: false as const, error: "Încărcarea documentelor nu este disponibilă momentan. Trimite-le pe email la contact@valuefy.ro." };
  if (!file.size) return { ok: false as const, error: "Fișierul este gol." };
  if (file.size > MAX_FILE_MB * 1024 * 1024) return { ok: false as const, error: `Fișierul „${file.name}” depășește ${MAX_FILE_MB} MB.` };
  // The extension decides (the type a browser claims is not trusted): it is also what the file is served as.
  if (!OK_EXT.test(file.name) && !isZip(file.name)) return { ok: false as const, error: `„${file.name}”: acceptăm PDF, imagini (JPG, PNG, HEIC), Word și arhive ZIP.` };
  const validKind = kind === "other" || DOCS[order.property_type].some((d) => d.key === kind) ? kind : "other";
  // A ZIP: opened, each file its own document (for the document it was uploaded as)
  if (isZip(file.name)) {
    const z = unzipDocs(new Uint8Array(await file.arrayBuffer()));
    if (!z.ok) return { ok: false as const, error: z.error };
    const ids: string[] = [];
    for (const f of z.files) {
      const did = uuid();
      const safe = f.name.replace(/[^\w.\-() ăâîșțĂÂÎȘȚ]/g, "_").slice(-120) || "document";
      const k = `orders/${order.id}/${did}-${safe}`;
      await r2.put(k, f.data, { httpMetadata: { contentType: fileType(safe) }, customMetadata: { order: `CO-${order.seq}`, kind: validKind, zip: file.name.slice(0, 120) } });
      await db.prepare("INSERT INTO order_documents (id, order_id, kind, filename, content_type, size_bytes, r2_key, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(did, order.id, validKind, safe, fileType(safe), f.data.byteLength, k, userId).run();
      ids.push(did);
    }
    const left = missingDocs(order.property_type, await orderDocuments(db, order.id)).length > 0;
    await db.prepare("UPDATE orders SET docs_missing = ?, updated_at = ? WHERE id = ?").bind(left ? 1 : 0, now(), order.id).run();
    return { ok: true as const, id: ids[0], ids, docsMissing: left, unzipped: z.files.length, skipped: z.skipped };
  }
  const id = uuid();
  const safeName = file.name.replace(/[^\w.\-() ăâîșțĂÂÎȘȚ]/g, "_").slice(-120) || "document";
  const key = `orders/${order.id}/${id}-${safeName}`;
  // the whole file (at most MAX_FILE_MB): a form's file stream has no known length in every runtime
  await r2.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: fileType(safeName) }, customMetadata: { order: `CO-${order.seq}`, kind: validKind } });
  await db
    .prepare("INSERT INTO order_documents (id, order_id, kind, filename, content_type, size_bytes, r2_key, uploaded_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(id, order.id, validKind, safeName, fileType(safeName), file.size, key, userId)
    .run();
  const missing = missingDocs(order.property_type, await orderDocuments(db, order.id)).length > 0;
  await db.prepare("UPDATE orders SET docs_missing = ?, updated_at = ? WHERE id = ?").bind(missing ? 1 : 0, now(), order.id).run();
  return { ok: true as const, id, docsMissing: missing };
}

/** Streams a stored document back (inline for PDFs and images, so they open in the browser). */
export async function documentResponse(doc: OrderDocument) {
  const r2 = await bucket();
  const obj = r2 ? await r2.get(doc.r2_key) : null;
  if (!obj) return new Response("Documentul nu a fost găsit.", { status: 404 });
  return new Response(obj.body, { headers: fileHeaders(doc.filename) });
}

export const fmtSize = (b: number) => (b < 1024 * 1024 ? `${Math.max(1, Math.round(b / 1024))} KB` : `${(b / 1024 / 1024).toFixed(1).replace(".", ",")} MB`);

/**
 * Deletes an order that has not become work yet: no report opened from it, no accepted offer, not on a statement.
 * Its documents (and their files), offers and links go with it; bank emails and inspections only lose the link.
 */
/** What deleting an order also deletes: its offers, reports (with their assets, inspections, sheets, photos, documents) and classic contract. */
export async function orderLinks(db: D1Database, id: string) {
  const [offers, reports, contracts, insp, docs, invoiced] = await Promise.all([
    db.prepare("SELECT status FROM offers WHERE order_id = ?").bind(id).all<{ status: string }>(),
    db.prepare("SELECT id, number, label FROM reports WHERE order_id = ? ORDER BY created_at").bind(id).all<{ id: string; number: string | null; label: string | null }>(),
    db.prepare(`SELECT DISTINCT c.number FROM contracts c JOIN reports r ON r.contract_id = c.id WHERE r.order_id = ? AND c.kind = 'classic'
      AND NOT EXISTS (SELECT 1 FROM reports x WHERE x.contract_id = c.id AND (x.order_id IS NULL OR x.order_id <> ?))`).bind(id, id).all<{ number: string | null }>(),
    db.prepare("SELECT COUNT(*) AS n FROM inspections WHERE order_id = ? OR report_id IN (SELECT id FROM reports WHERE order_id = ?)").bind(id, id).first<{ n: number }>(),
    db.prepare("SELECT (SELECT COUNT(*) FROM order_documents WHERE order_id = ?1) + (SELECT COUNT(*) FROM report_documents WHERE report_id IN (SELECT id FROM reports WHERE order_id = ?1)) AS n").bind(id).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM reports WHERE order_id = ? AND invoice_id IS NOT NULL").bind(id).first<{ n: number }>(),
  ]);
  return {
    offers: offers.results.length, accepted: offers.results.some((o) => o.status === "accepted"),
    reports: reports.results.map((r) => r.number ?? r.label ?? r.id.slice(0, 8)),
    contracts: contracts.results.map((c) => c.number ?? "fără număr"),
    inspections: insp?.n ?? 0, documents: docs?.n ?? 0, invoiced: invoiced?.n ?? 0,
  };
}
export type OrderLinks = Awaited<ReturnType<typeof orderLinks>>;
export const hasLinks = (l: OrderLinks) => l.offers > 0 || l.reports.length > 0 || l.contracts.length > 0 || l.inspections > 0;

/**
 * Deletes an order and everything made from it: offers, reports (assets, inspections, sheets, photos, documents,
 * team) and the classic contract used only by its reports. Clients, properties and framework contracts stay.
 * An order with offers / reports / contract needs `confirm`; one with an invoiced report cannot be deleted.
 */
export async function deleteOrder(db: D1Database, actor: string, id: string, confirm = false) {
  const o = await db.prepare("SELECT id, seq, source, client_name, bank_ref FROM orders WHERE id = ?").bind(id)
    .first<{ id: string; seq: number | null; source: string; client_name: string | null; bank_ref: string | null }>();
  if (!o) return { ok: false as const, error: "Comanda nu există." };
  const links = await orderLinks(db, id);
  if (links.invoiced) return { ok: false as const, error: "Un raport al comenzii are factură emisă: comanda nu se poate șterge (stornează întâi factura)." };
  if (hasLinks(links) && !confirm) return { ok: false as const, error: "Comanda are oferte, contract sau rapoarte legate: confirmă ștergerea lor.", links };
  const { cascadeRun } = await import("./cascade");
  const done = await cascadeRun(db, {
    seeds: [
      { table: "orders", where: "id = ?", binds: [id] },
      { table: "reports", where: "order_id = ?", binds: [id] },
      { table: "contracts", where: "kind = 'classic' AND id IN (SELECT contract_id FROM reports WHERE order_id = ?)", binds: [id] },
      { table: "inspections", where: "order_id = ?", binds: [id] },
    ],
    hard: new Set(["offers.order_id", "assets.report_id", "inspections.report_id", "inspections.order_id", "report_documents.report_id",
      "inspection_sheets.inspection_id", "property_features.inspection_id", "property_features.sheet_id", "inspection_photos.sheet_id"]),
    keep: new Set(["users", "partners", "entities", "crm_properties"]),
    protect: new Set(["entities", "contracts", "crm_properties", "statements", "collaborations"]),
  });
  const ref = o.seq ? `CO-${o.seq}` : o.bank_ref ?? id.slice(0, 8);
  const what = [links.reports.length && `rapoarte ${links.reports.join(", ")}`, links.contracts.length && `contract ${links.contracts.join(", ")}`, links.offers && `${links.offers} oferte`].filter(Boolean).join(", ");
  await db.prepare("INSERT INTO audit_log (actor, action, entity, entity_id, details) VALUES (?, 'order.delete', 'order', ?, ?)")
    .bind(actor, id, `${ref}${o.client_name ? ` · ${o.client_name}` : ""} · ${o.source}${what ? ` · cu ${what}` : ""}`).run().catch(() => null);
  return { ok: true as const, source: o.source, deleted: done };
}

/**
 * Cancels an order with the reason (or reopens it): it stays in the list as cancelled and leaves the alerts. An order
 * already worked in a report is cancelled from the report. A website request is closed on the website too.
 */
export async function cancelOrder(db: D1Database, actor: string, id: string, cancel: boolean, reason: string) {
  const o = await db.prepare("SELECT id, status, source FROM orders WHERE id = ?").bind(id).first<{ id: string; status: string; source: string }>();
  if (!o) return { ok: false as const, error: "Comanda nu există." };
  const t = now();
  if (cancel) {
    if (!reason) return { ok: false as const, error: "Scrie motivul anulării." };
    const rep = await db.prepare("SELECT id FROM reports WHERE order_id = ? AND status <> 'cancelled' LIMIT 1").bind(id).first();
    if (rep) return { ok: false as const, error: "Comanda are deja raport: anulează raportul (din pagina raportului, „⋯” → Anulează)." };
    await db.prepare(`UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_at = ?, cancelled_by = ?, viewed_at = COALESCE(viewed_at, ?), updated_at = ? WHERE id = ?`)
      .bind(reason, t, actor.replace(/^user:/, ""), t, t, id).run();
  } else {
    if (o.status !== "cancelled") return { ok: true as const };
    await db.prepare("UPDATE orders SET status = 'received', cancel_reason = NULL, cancelled_at = NULL, cancelled_by = NULL, updated_at = ? WHERE id = ?").bind(t, id).run();
  }
  // the website's request (same table as the site's admin panel)
  await db.prepare(`UPDATE leads SET status = ?, updated_at = ? WHERE id IN (SELECT lead_id FROM order_leads WHERE order_id = ?)`)
    .bind(cancel ? "LOST" : "CONTACTED", t, id).run().catch(() => null);
  await db.prepare("INSERT INTO audit_log (actor, action, entity, entity_id, details) VALUES (?, ?, 'order', ?, ?)")
    .bind(actor, cancel ? "order.cancel" : "order.reopen", id, cancel ? reason : null).run();
  return { ok: true as const };
}
