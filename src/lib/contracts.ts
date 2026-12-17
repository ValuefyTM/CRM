// Server-only: the contracts of VALUEFY. Classic: one client, one piece of work (the report, sometimes several) — made
// automatically when a report opens from an order of the portal, the website or direct work. Framework: an agreement
// with a bank and its standard fees; the bank's orders are worked under it and invoiced on the monthly statement.
import type { ScopeFilter } from "./scope";
import { bucharestDay, now, uuid } from "./db";
import { audit } from "./auth";
import { fileSrc } from "./files";
import { FEE_KINDS, type FeeGrid } from "./fee-grid";

export type Contract = {
  id: string; glide_id: string | null; kind: "classic" | "framework"; number: string | null; signed_on: string | null; client_id: string | null; currency: string | null;
  fee: number | null; services: string | null; valuation_types: string | null; report_type: string | null; purpose: string | null; notes: string | null;
  created_at: string; updated_at: string; sign_sent_at?: string | null; signed_at?: string | null; closed_on?: string | null; closed_note?: string | null; billing_mode?: string | null;
  /** Framework: the bank's fee grid by kind of main asset (JSON, see fee-grid.ts). */
  fee_grid?: string | null;
};
export type ContractRow = Contract & {
  client: string | null; client_kind: string | null; reports: number; open: number; done: number; report_id: string | null; report_number: string | null;
  report_status: string | null; report_label: string | null; month: number;
  /** the bank's logo (framework contracts) and whether its fee grid is set */
  client_logo: string | null; has_grid: number;
};
/** `scope`: only the contracts the user works on (Permisiuni: Contracte, „Pe ce date”; see scope.ts). */
export type ContractFilters = { tip?: string; an?: string; stare?: string; q?: string; page?: number; scope?: ScopeFilter };

export const CONTRACT_PAGE = 50;
export const CONTRACT_KINDS: [string, string][] = [["", "Toate"], ["clasic", "Clasice"], ["cadru", "Cadru"]];
export const CONTRACT_STATES: [string, string][] = [["", "Oricare"], ["fara-raport", "Fără raport"], ["in-lucru", "Cu rapoarte în lucru"], ["finalizat", "Finalizate"],
  ["de-semnat", "Trimise la semnat, nesemnate"], ["semnate", "Semnate online"], ["inchise", "Contracte cadru închise"]];
export const CONTRACT_PURPOSES = ["Garantare bancară", "Impozitare", "Informare", "Vânzare / cumpărare", "Raportare financiară", "Succesiune / partaj", "Expertiză / litigiu",
  "Eșalonare datorii", "Insolvență", "Alt scop"];
export const REPORT_KINDS = ["Raport de evaluare", "Notă de opinie", "Notă de inspecție", "Notă de informare"];
export const KIND_LABEL: Record<string, string> = { classic: "Clasic", framework: "Cadru" };

const OPEN = "r.status IN ('draft', 'in_progress') AND r.delivered_at IS NULL";
const DONE = "(r.status = 'done' OR r.delivered_at IS NOT NULL)";

/** The next classic contract number: the series goes on from the last one. */
export async function nextContractNumber(db: D1Database) {
  const r = await db.prepare("SELECT MAX(CAST(number AS INTEGER)) AS n FROM contracts WHERE kind = 'classic'").first<{ n: number | null }>();
  return String((r?.n ?? 0) + 1);
}

export type ClassicInput = {
  client_id: string; fee: number | null; purpose: string | null; report_type: string | null; valuation_types?: string | null; signed_on?: string | null;
  notes?: string | null;
};

/**
 * A classic contract with the next number. The number is taken in the same statement as the insert, so two contracts
 * made at the same moment do not get the same one.
 */
export async function createClassicContract(db: D1Database, actor: string, v: ClassicInput) {
  const id = `ctr-${uuid()}`, t = now();
  await db.prepare(`INSERT INTO contracts (id, kind, number, signed_on, client_id, currency, fee, services, valuation_types, report_type, purpose, notes, created_at, updated_at)
      SELECT ?, 'classic', CAST(COALESCE(MAX(CAST(number AS INTEGER)), 0) + 1 AS TEXT), ?, ?, 'RON', ?, 'SERVICII DE EVALUARE', ?, ?, ?, ?, ?, ?
      FROM contracts WHERE kind = 'classic'`)
    .bind(id, v.signed_on ?? bucharestDay(t), v.client_id, v.fee, v.valuation_types ?? "EPI", v.report_type ?? "Raport de evaluare", v.purpose, v.notes ?? null, t, t).run();
  const c = (await db.prepare("SELECT number FROM contracts WHERE id = ?").bind(id).first<{ number: string }>())!;
  await audit(db, actor, "contract.create", "contract", id, `clasic nr. ${c.number}`);
  return { id, number: c.number };
}

export type FrameworkInput = { client_id: string; number: string; signed_on: string; fee: number | null; report_type: string | null; purpose: string | null; notes: string | null; billing_mode: string | null };

export async function createFrameworkContract(db: D1Database, actor: string, v: FrameworkInput) {
  const id = `ctr-${uuid()}`, t = now();
  await db.prepare(`INSERT INTO contracts (id, kind, number, signed_on, client_id, currency, fee, services, valuation_types, report_type, purpose, notes, billing_mode, created_at, updated_at)
      VALUES (?, 'framework', ?, ?, ?, 'RON', ?, 'SERVICII DE EVALUARE', 'EPI', ?, ?, ?, ?, ?, ?)`)
    .bind(id, v.number, v.signed_on, v.client_id, v.fee, v.report_type, v.purpose ?? "Garantare bancară", v.notes, v.billing_mode, t, t).run();
  await audit(db, `user:${actor}`, "contract.create", "contract", id, `cadru nr. ${v.number}`);
  return id;
}

/** Closes a framework contract on a date (it keeps its reports, takes no new orders), or opens it again (`on` null). */
export async function closeContract(db: D1Database, actor: string, id: string, on: string | null, note: string | null) {
  await db.prepare("UPDATE contracts SET closed_on = ?, closed_by = ?, closed_note = ?, updated_at = ? WHERE id = ? AND kind = 'framework'")
    .bind(on, on ? actor : null, on ? note : null, now(), id).run();
  await audit(db, `user:${actor}`, on ? "contract.close" : "contract.reopen", "contract", id, on ? `închis la ${on}${note ? ` · ${note}` : ""}` : "redeschis");
}

export async function updateContract(db: D1Database, actor: string, id: string, v: { number: string; signed_on: string | null; fee: number | null; report_type: string | null; purpose: string | null; notes: string | null }) {
  const before = await db.prepare("SELECT kind, fee FROM contracts WHERE id = ?").bind(id).first<{ kind: string; fee: number | null }>();
  await db.prepare("UPDATE contracts SET number = ?, signed_on = ?, fee = ?, report_type = ?, purpose = ?, notes = ?, updated_at = ? WHERE id = ?")
    .bind(v.number, v.signed_on, v.fee, v.report_type, v.purpose, v.notes, now(), id).run();
  await audit(db, `user:${actor}`, "contract.edit", "contract", id, `nr. ${v.number}`);
  return before?.kind === "classic" && v.fee != null && v.fee !== before.fee ? feeToReport(db, actor, id, v.fee) : null;
}

/**
 * The price of a classic contract changed by hand goes to its report too: the money pages (Facturare, Borderouri,
 * Monitorizare ANEVAR) read the report's fee, not the contract's. Only with one report on the contract (with several,
 * each has its own fee and the contract is their sum) and only while that report has no invoice. Returns what to tell
 * the person, or null when the report followed (or there is none).
 */
async function feeToReport(db: D1Database, actor: string, id: string, fee: number): Promise<string | null> {
  const { results } = await db.prepare("SELECT id, number, fee, order_id, invoice_id, billed_outside_at FROM reports WHERE contract_id = ? AND status <> 'cancelled'").bind(id)
    .all<{ id: string; number: string | null; fee: number | null; order_id: string | null; invoice_id: string | null; billed_outside_at: string | null }>();
  if (!results.length) return null;
  if (results.length > 1) return "Contractul are mai multe rapoarte: onorariul fiecăruia se modifică pe raport, iar prețul contractului este suma lor.";
  const r = results[0];
  if (r.fee === fee) return null;
  if (r.invoice_id || r.billed_outside_at) return `Raportul ${r.number ? `nr. ${r.number}` : ""} este deja facturat: onorariul lui a rămas ${r.fee ?? 0} lei.`;
  const t = now();
  await db.batch([
    db.prepare("UPDATE reports SET fee = ?, fee_gross = NULL, updated_at = ? WHERE id = ?").bind(fee, t, r.id),
    ...(r.order_id ? [db.prepare("UPDATE orders SET fee = ?, fee_gross = NULL, fee_net = CASE WHEN share IS NOT NULL THEN ROUND(? * share, 2) END, updated_at = ? WHERE id = ?").bind(fee, fee, t, r.order_id)] : []),
  ]);
  await audit(db, `user:${actor}`, "report.fee", "report", r.id, `${r.fee ?? "—"} → ${fee} lei fără TVA · din contract`);
  return null;
}

/** The fee grid of a framework contract (`null` takes it off). */
export async function updateFeeGrid(db: D1Database, actor: string, id: string, grid: FeeGrid | null) {
  await db.prepare("UPDATE contracts SET fee_grid = ?, updated_at = ? WHERE id = ? AND kind = 'framework'").bind(grid ? JSON.stringify(grid) : null, now(), id).run();
  const what = grid ? FEE_KINDS.filter(([k]) => grid.rates[k] != null).map(([k, l]) => `${l} ${grid.rates[k]!.toLocaleString("ro-RO")} lei`).join(", ") + (grid.vat ? " (cu TVA)" : " (fără TVA)") : "scoasă";
  await audit(db, `user:${actor}`, "contract.fee_grid", "contract", id, what);
}

function where(f: ContractFilters) {
  const w: string[] = [];
  const a: (string | number)[] = [];
  if (f.scope) { w.push(f.scope.sql); a.push(...f.scope.binds); }
  if (f.tip === "clasic") w.push("k.kind = 'classic'");
  if (f.tip === "cadru") w.push("k.kind = 'framework'");
  if (f.an && /^\d{4}$/.test(f.an)) { w.push("substr(k.signed_on, 1, 4) = ?"); a.push(f.an); }
  if (f.stare === "de-semnat") w.push("k.sign_sent_at IS NOT NULL AND k.signed_at IS NULL");
  if (f.stare === "semnate") w.push("k.signed_at IS NOT NULL");
  if (f.stare === "fara-raport") w.push("NOT EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id)");
  if (f.stare === "in-lucru") w.push(`EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id AND ${OPEN})`);
  // Closed framework contracts leave the list; they show only with the "Închise" state.
  if (f.stare === "inchise") w.push("k.closed_on IS NOT NULL");
  else w.push("k.closed_on IS NULL");
  if (f.stare === "finalizat") w.push(`EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id) AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id AND NOT ${DONE})`);
  const q = f.q?.trim();
  if (q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    w.push("(k.number = ? OR e.name LIKE ? OR e.cui LIKE ? OR EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id AND (r.number = ? OR r.label LIKE ?)))");
    a.push(q, like, like, q, like);
  }
  return { sql: w.length ? `WHERE ${w.join(" AND ")}` : "", args: a };
}

export async function listContracts(db: D1Database, f: ContractFilters) {
  const { sql, args } = where(f);
  const page = Math.max(1, f.page ?? 1);
  const month = bucharestDay().slice(0, 7);
  const [rows, total] = await Promise.all([
    db.prepare(`SELECT k.id, k.glide_id, k.kind, k.number, k.signed_on, k.client_id, k.currency, k.fee, k.services, k.valuation_types, k.report_type, k.purpose, k.notes, k.created_at, k.updated_at, k.sign_sent_at, k.signed_at, k.closed_on, k.billing_mode, e.name AS client, e.kind AS client_kind, e.logo_url AS client_logo, k.fee_grid IS NOT NULL AS has_grid,
        (SELECT COUNT(*) FROM reports r WHERE r.contract_id = k.id) AS reports,
        (SELECT COUNT(*) FROM reports r WHERE r.contract_id = k.id AND ${OPEN}) AS open,
        (SELECT COUNT(*) FROM reports r WHERE r.contract_id = k.id AND ${DONE}) AS done,
        (SELECT COUNT(*) FROM reports r WHERE r.contract_id = k.id AND substr(COALESCE(r.received_on, r.created_at), 1, 7) = ?) AS month,
        x.id AS report_id, x.number AS report_number, x.status AS report_status, x.label AS report_label
      FROM contracts k LEFT JOIN entities e ON e.id = k.client_id
        LEFT JOIN reports x ON x.id = (SELECT r.id FROM reports r WHERE r.contract_id = k.id ORDER BY r.created_at DESC LIMIT 1)
      ${sql} ORDER BY k.kind = 'framework' DESC, ${f.tip === "cadru" ? "reports DESC, " : ""}k.signed_on DESC, CAST(k.number AS INTEGER) DESC LIMIT ${CONTRACT_PAGE} OFFSET ?`)
      .bind(month, ...args, (page - 1) * CONTRACT_PAGE).all<ContractRow>(),
    db.prepare(`SELECT COUNT(*) AS n FROM contracts k LEFT JOIN entities e ON e.id = k.client_id ${sql}`).bind(...args).first<{ n: number }>(),
  ]);
  return { rows: rows.results, total: total?.n ?? 0, page };
}

/** Numbers for the cards at the top of the page. */
export async function contractStats(db: D1Database) {
  const t = bucharestDay();
  const year = t.slice(0, 4), month = t.slice(0, 7);
  const [s, years] = await Promise.all([
    db.prepare(`SELECT SUM(kind = 'classic' AND substr(signed_on, 1, 4) = ?1) AS year, SUM(kind = 'classic' AND substr(signed_on, 1, 7) = ?2) AS month,
        SUM(CASE WHEN kind = 'classic' AND substr(signed_on, 1, 4) = ?1 THEN fee END) AS value,
        SUM(kind = 'classic' AND substr(signed_on, 1, 4) = ?1 AND NOT EXISTS (SELECT 1 FROM reports r WHERE r.contract_id = k.id)) AS empty,
        SUM(kind = 'framework' AND closed_on IS NULL) AS framework,
        (SELECT COUNT(*) FROM reports r JOIN contracts f ON f.id = r.contract_id WHERE f.kind = 'framework' AND substr(COALESCE(r.received_on, r.created_at), 1, 7) = ?2) AS framework_month,
        MAX(CASE WHEN kind = 'classic' THEN CAST(number AS INTEGER) END) AS last,
        SUM(sign_sent_at IS NOT NULL AND signed_at IS NULL) AS unsigned,
        SUM(kind = 'classic') AS classic,
        SUM(kind = 'framework' AND closed_on IS NOT NULL) AS framework_closed,
        SUM(kind = 'framework' AND closed_on IS NULL AND billing_mode IS NULL) AS framework_nobilling,
        SUM(kind = 'framework' AND closed_on IS NULL AND fee_grid IS NULL) AS framework_nogrid,
        (SELECT COUNT(*) FROM reports r JOIN contracts f ON f.id = r.contract_id WHERE f.kind = 'framework' AND ${OPEN}) AS framework_open
      FROM contracts k`).bind(year, month)
      .first<{ year: number | null; month: number | null; value: number | null; empty: number | null; framework: number | null; framework_month: number | null; last: number | null; unsigned: number | null;
        classic: number | null; framework_closed: number | null; framework_nobilling: number | null; framework_nogrid: number | null; framework_open: number | null }>(),
    db.prepare("SELECT substr(signed_on, 1, 4) AS k, COUNT(*) AS n FROM contracts WHERE signed_on IS NOT NULL GROUP BY k ORDER BY k DESC").all<{ k: string; n: number }>(),
  ]);
  return {
    year: s?.year ?? 0, month: s?.month ?? 0, value: s?.value ?? 0, empty: s?.empty ?? 0, framework: s?.framework ?? 0, frameworkMonth: s?.framework_month ?? 0,
    next: String((s?.last ?? 0) + 1), years: years.results, unsigned: s?.unsigned ?? 0,
    classic: s?.classic ?? 0, frameworkClosed: s?.framework_closed ?? 0, frameworkNoBilling: s?.framework_nobilling ?? 0, frameworkNoGrid: s?.framework_nogrid ?? 0, frameworkOpen: s?.framework_open ?? 0,
  };
}

export type CollabRow = {
  id: string; number: string | null; signed_on: string | null; share: number | null; billing_mode: string | null; firm_id: string; firm: string; logo: string | null;
  orders: number; month: number; open: number; delivered: number; last_order: string | null;
};

/** The collaborations with other valuation firms (the work they send us), with their activity. `q`: the firm's name, CUI or the agreement's number. */
export async function listCollaborations(db: D1Database, q?: string) {
  const month = bucharestDay().slice(0, 7);
  const term = q?.trim();
  const like = term ? `%${term.replace(/[%_]/g, "")}%` : null;
  const { results } = await db.prepare(`SELECT c.id, c.number, c.signed_on, c.share, c.billing_mode, e.id AS firm_id, e.name AS firm, e.logo_url AS logo,
      (SELECT COUNT(*) FROM orders o WHERE o.collaboration_id = c.id) AS orders,
      (SELECT COUNT(*) FROM orders o WHERE o.collaboration_id = c.id AND substr(o.created_at, 1, 7) = ?1) AS month,
      (SELECT COUNT(*) FROM reports r JOIN orders o ON o.id = r.order_id WHERE o.collaboration_id = c.id AND ${OPEN}) AS open,
      (SELECT COUNT(*) FROM reports r JOIN orders o ON o.id = r.order_id WHERE o.collaboration_id = c.id AND ${DONE}) AS delivered,
      (SELECT MAX(o.created_at) FROM orders o WHERE o.collaboration_id = c.id) AS last_order
    FROM collaborations c JOIN entities e ON e.id = c.firm_id
    ${like ? "WHERE e.name LIKE ?2 OR e.cui LIKE ?2 OR c.number = ?3" : ""}
    ORDER BY orders DESC, e.name`).bind(...(like ? [month, like, term] : [month])).all<CollabRow>();
  return results;
}

export type ContractReport = {
  id: string; number: string | null; label: string | null; status: string; delivered_at: string | null; received_on: string | null; report_date: string | null;
  fee: number | null; result_value: number | null; order_id: string | null; evaluator: string | null; asset: string | null; photo: string | null;
};

export async function getContract(db: D1Database, id: string) {
  const c = await db.prepare(`SELECT k.id, k.glide_id, k.kind, k.number, k.signed_on, k.client_id, k.currency, k.fee, k.services, k.valuation_types, k.report_type, k.purpose, k.notes, k.created_at, k.updated_at, k.sign_sent_at, k.signed_at, k.closed_on, k.closed_note, k.billing_mode, k.fee_grid,
      (SELECT COALESCE(NULLIF(u.name, ''), u.email) FROM users u WHERE u.id = k.closed_by) AS closed_by_name, e.name AS client, e.kind AS client_kind, e.cui AS client_cui, e.phone AS client_phone, e.email AS client_email, e.city AS client_city
      FROM contracts k LEFT JOIN entities e ON e.id = k.client_id WHERE k.id = ?`).bind(id)
    .first<Contract & { closed_by_name: string | null; client: string | null; client_kind: string | null; client_cui: string | null; client_phone: string | null; client_email: string | null; client_city: string | null }>();
  if (!c) return null;
  const [reports, totals, order] = await Promise.all([
    db.prepare(`SELECT r.id, r.number, r.label, r.status, r.delivered_at, r.received_on, r.report_date, r.fee, r.result_value, r.order_id,
        (SELECT COALESCE(NULLIF(u.name, ''), u.email) FROM report_members m JOIN users u ON u.id = m.user_id WHERE m.report_id = r.id AND m.role = 'evaluator' LIMIT 1) AS evaluator,
        (SELECT COALESCE(p.type, '') || '|' || COALESCE(p.full_address, p.city, '') FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = r.id ORDER BY a.is_main DESC LIMIT 1) AS asset,
        (SELECT COALESCE(NULLIF(p.image_url, ''), (SELECT 'r2:' || f.r2_key FROM inspection_photos f JOIN inspections i ON i.id = f.inspection_id WHERE i.asset_id = a.id AND f.deleted_at IS NULL ORDER BY f.category = 'exterior' DESC LIMIT 1))
          FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = r.id ORDER BY a.is_main DESC LIMIT 1) AS photo
      FROM reports r WHERE r.contract_id = ? ORDER BY COALESCE(r.received_on, r.created_at) DESC LIMIT 40`).bind(id).all<ContractReport>(),
    db.prepare(`SELECT COUNT(*) AS n, SUM(${OPEN}) AS open, SUM(${DONE}) AS done, SUM(r.fee) AS fees, SUM(substr(COALESCE(r.received_on, r.created_at), 1, 7) = ?) AS month
      FROM reports r WHERE r.contract_id = ? AND r.status <> 'cancelled'`).bind(bucharestDay().slice(0, 7), id)
      .first<{ n: number; open: number | null; done: number | null; fees: number | null; month: number | null }>(),
    // The order the contract came from (direct work, portal, website) and its accepted offer.
    db.prepare(`SELECT o.id, o.source, o.seq, f.number AS offer_number, f.accepted_at FROM reports r JOIN orders o ON o.id = r.order_id
        LEFT JOIN offers f ON f.id = r.offer_id WHERE r.contract_id = ? ORDER BY r.created_at LIMIT 1`).bind(id)
      .first<{ id: string; source: string; seq: number | null; offer_number: string | null; accepted_at: string | null }>(),
  ]);
  return {
    contract: c, reports: reports.results.map((r) => ({ ...r, photo: fileSrc(r.photo) })),
    totals: { n: totals?.n ?? 0, open: totals?.open ?? 0, done: totals?.done ?? 0, fees: totals?.fees ?? 0, month: totals?.month ?? 0 }, order,
  };
}

/** Banks and financial firms a framework contract can be signed with. */
export async function bankChoices(db: D1Database) {
  return (await db.prepare("SELECT id, name, code FROM entities WHERE kind IN ('bank', 'ifn') ORDER BY name").all<{ id: string; name: string; code: string | null }>()).results;
}

/**
 * A classic contract with several reports: its purpose lists theirs and its price is the sum of their fees (each report
 * has its own Annex 1). Kept in step whenever a report is added to it.
 */
export async function refreshClassicContract(db: D1Database, id: string) {
  const k = await db.prepare("SELECT kind, signed_at FROM contracts WHERE id = ?").bind(id).first<{ kind: string; signed_at: string | null }>();
  if (k?.kind !== "classic" || k.signed_at) return; // a signed contract changes only by an addendum
  const { results } = await db.prepare("SELECT purpose, fee FROM reports WHERE contract_id = ? AND status <> 'cancelled' ORDER BY created_at").bind(id)
    .all<{ purpose: string | null; fee: number | null }>();
  if (results.length < 2) return;
  const purpose = [...new Set(results.map((r) => r.purpose).filter(Boolean))].join(" + ") || null;
  const fees = results.map((r) => r.fee);
  // The price is the sum only when every report has its fee (a missing one is not counted as 0).
  await db.prepare("UPDATE contracts SET purpose = COALESCE(?, purpose), fee = CASE WHEN ? THEN ? ELSE fee END, updated_at = ? WHERE id = ?")
    .bind(purpose, fees.every((f) => f != null) ? 1 : 0, fees.reduce<number>((s, f) => s + (f ?? 0), 0), now(), id).run();
}

// ---------- one collaboration: its orders and its money (Contracte › Colaborare › the firm) ----------

export type Collaboration = { id: string; number: string | null; signed_on: string | null; share: number | null; billing_mode: string | null; notes: string | null; firm_id: string; firm: string; logo: string | null; cui: string | null };

export const getCollaboration = (db: D1Database, id: string) =>
  db.prepare(`SELECT c.id, c.number, c.signed_on, c.share, c.billing_mode, c.notes, e.id AS firm_id, e.name AS firm, e.logo_url AS logo, e.cui
    FROM collaborations c JOIN entities e ON e.id = c.firm_id WHERE c.id = ?`).bind(id).first<Collaboration>();

/** The day an order counts on: the day it was ordered (the old CRM kept it), else the day it was added. */
const ORDER_DAY = "substr(COALESCE(o.ordered_on, o.created_at), 1, 10)";
/** Collected: the "Achitat" tick of a report of the order, or its invoice paid. */
const ORDER_PAID = `EXISTS (SELECT 1 FROM reports r LEFT JOIN invoices i ON i.id = r.invoice_id WHERE r.order_id = o.id AND (r.collected = 1 OR i.status = 'paid'))`;

export type CollabOrder = {
  id: string; seq: number | null; source: string | null; bank_ref: string | null; day: string; status: string; client: string | null; property_type: string | null; place: string | null;
  fee: number | null; fee_net: number | null; paid: number; report_id: string | null; report_number: string | null; report_status: string | null; delivered_at: string | null;
};
export const COLLAB_PAGE = 50;

/** The orders of a collaboration, the newest first, by year; with how many there are and the years that have orders. */
export async function collabOrders(db: D1Database, id: string, f: { an?: string; q?: string; page?: number }) {
  const w = ["o.collaboration_id = ?1"], p: (string | number)[] = [id];
  if (f.an && /^\d{4}$/.test(f.an)) { p.push(f.an); w.push(`substr(${ORDER_DAY}, 1, 4) = ?${p.length}`); }
  const s = (f.q ?? "").trim().replace(/[%_]/g, "");
  if (s) { p.push(`%${s}%`); const n = `?${p.length}`; w.push(`(o.client_name LIKE ${n} OR o.city LIKE ${n} OR o.address LIKE ${n} OR o.bank_ref LIKE ${n} OR CAST(o.seq AS TEXT) = replace(${n}, '%', '') OR EXISTS (SELECT 1 FROM reports r WHERE r.order_id = o.id AND r.number LIKE ${n}))`); }
  const where = w.join(" AND ");
  const page = Math.max(1, f.page ?? 1);
  const [rows, total, years] = await Promise.all([
    db.prepare(`SELECT o.id, o.seq, o.source, o.bank_ref, ${ORDER_DAY} AS day, o.status, o.client_name AS client, o.property_type, COALESCE(NULLIF(o.city, ''), o.address) AS place, o.fee, o.fee_net,
        ${ORDER_PAID} AS paid, r.id AS report_id, r.number AS report_number, r.status AS report_status, r.delivered_at
      FROM orders o LEFT JOIN reports r ON r.id = (SELECT x.id FROM reports x WHERE x.order_id = o.id ORDER BY x.created_at LIMIT 1)
      WHERE ${where} ORDER BY day DESC, o.created_at DESC LIMIT ${COLLAB_PAGE} OFFSET ${(page - 1) * COLLAB_PAGE}`).bind(...p).all<CollabOrder>().then((x) => x.results),
    db.prepare(`SELECT COUNT(*) AS n FROM orders o WHERE ${where}`).bind(...p).first<{ n: number }>().then((x) => x?.n ?? 0),
    db.prepare(`SELECT substr(${ORDER_DAY}, 1, 4) AS y, COUNT(*) AS n FROM orders o WHERE o.collaboration_id = ? GROUP BY 1 ORDER BY 1 DESC`).bind(id).all<{ y: string; n: number }>().then((x) => x.results),
  ]);
  return { rows, total, years, page };
}

/** One period of a collaboration's money: what was contracted, VALUEFY's part, the partner's, and what was collected of each. */
export type CollabMoney = { k: string; orders: number; fee: number; ours: number; partner: number; paidFee: number; paidOurs: number; noFee: number };

/**
 * The money of a collaboration per year and per month (cancelled orders left out). VALUEFY's part is the one kept on
 * the order (fee × the share at that time); the rest stays with the partner.
 */
export async function collabMoney(db: D1Database, id: string) {
  const sql = (len: number) => `SELECT substr(${ORDER_DAY}, 1, ${len}) AS k, COUNT(*) AS orders, COALESCE(SUM(o.fee), 0) AS fee, COALESCE(SUM(COALESCE(o.fee_net, o.fee * o.share)), 0) AS ours,
      COALESCE(SUM(CASE WHEN ${ORDER_PAID} THEN o.fee END), 0) AS paidFee, COALESCE(SUM(CASE WHEN ${ORDER_PAID} THEN COALESCE(o.fee_net, o.fee * o.share) END), 0) AS paidOurs,
      SUM(o.fee IS NULL OR o.fee = 0) AS noFee
    FROM orders o WHERE o.collaboration_id = ? AND o.status <> 'cancelled' GROUP BY 1 ORDER BY 1`;
  const fix = (r: Omit<CollabMoney, "partner">): CollabMoney => ({ ...r, partner: Math.max(0, r.fee - r.ours) });
  const [years, months] = await Promise.all([
    db.prepare(sql(4)).bind(id).all<Omit<CollabMoney, "partner">>().then((x) => x.results.map(fix)),
    db.prepare(sql(7)).bind(id).all<Omit<CollabMoney, "partner">>().then((x) => x.results.map(fix)),
  ]);
  return { years, months };
}
