// Server-only: inspections done in UVALO (app.uvalo.ro, the integration API /api/v1) instead of the CRM's own app.
// The firm's sheets (Setări → Fișe de inspecție) are sent as UVALO sheets with the same question keys, so the answers
// come back in the CRM's own format: an inspection sheet like the app's, with photos, signature and the property features.
//
// Worker config: secret UVALO_API_KEY (the key from UVALO → Firma mea → Integrare), secret UVALO_WEBHOOK_SECRET (the
// webhook secret shown there) and optionally var UVALO_API_URL (default https://app.uvalo.ro). The webhook in UVALO:
// <CRM>/api/integrations/uvalo/webhook. The channel (UVALO or the CRM app) is chosen in Setări → Fișe de inspecție.
import { pushLater } from "./push";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { now, parseJson } from "./db";
import { audit } from "./auth";
import { bucket } from "./orders";
import { baseOfKey, currentForms, movableOnly, templateList, tplKey } from "./insp-templates-db";
import { docsForInspection } from "./insp-docs";
import { FEATURE_COLUMNS, FORM_VERSION, ROOMS_KEY, featureColumns, type Answers, type Field, type Room, type Section, type SheetType } from "./insp-forms";
import { sheetId } from "./insp";
import { advanceIfInspected } from "./insp-assign";
import { assetProfile, FIELD_LABELS, type ProfileField } from "./asset-labels";

/** A worker variable or secret (the Cloudflare env; process.env as a fallback). */
async function env(name: string) {
  try { const v = ((await getCloudflareContext({ async: true })).env as unknown as Record<string, unknown>)[name]; if (typeof v === "string" && v) return v; } catch {}
  return process.env[name] || "";
}
const API = async () => ((await env("UVALO_API_URL")) || "https://app.uvalo.ro").replace(/\/$/, "");
export const uvaloConfigured = async () => !!(await env("UVALO_API_KEY"));
export const webhookSecretSet = async () => !!(await env("UVALO_WEBHOOK_SECRET"));
export const uvaloAppUrl = async () => (await env("UVALO_APP_URL")) || "https://inspectii.uvalo.ro";

/** Where inspections go: "uvalo" (when the key is set) or "app" (the CRM's own app, the fallback). */
export async function inspChannel(db: D1Database): Promise<"uvalo" | "app"> {
  if (!(await uvaloConfigured())) return "app";
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'insp_channel'").first<{ value: string }>().catch(() => null);
  return r?.value === "uvalo" ? "uvalo" : "app";
}
export async function setInspChannel(db: D1Database, actor: string, ch: string) {
  const v = ch === "uvalo" ? "uvalo" : "app";
  if (v === "uvalo" && !(await uvaloConfigured())) return { ok: false as const, error: "Lipsește cheia UVALO (secretul UVALO_API_KEY din Cloudflare)." };
  await db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('insp_channel', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
    .bind(v, now(), actor).run();
  await audit(db, `user:${actor}`, "settings.insp_channel", "settings", "insp_channel", v === "uvalo" ? "Inspecții prin UVALO" : "Inspecții prin aplicația CRM");
  return { ok: true as const };
}

export class UvaloError extends Error { constructor(message: string, public status = 0) { super(message); } }

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const key = await env("UVALO_API_KEY");
  if (!key) throw new UvaloError("Lipsește cheia UVALO.");
  const r = await fetch(`${await API()}/api/v1${path}`, { ...init, signal: AbortSignal.timeout(20000), headers: { Authorization: `Bearer ${key}`, ...(init.body && !(init.body instanceof FormData) ? { "Content-Type": "application/json" } : {}), ...init.headers } })
    .catch((e) => { throw new UvaloError(`UVALO nu răspunde (${(e as Error).message}).`); });
  const d = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new UvaloError(d?.error || `UVALO a răspuns ${r.status}.`, r.status);
  return d;
}
const fileOf = async (id: string) => {
  const r = await fetch(`${await API()}/api/v1/files/${id}`, { headers: { Authorization: `Bearer ${await env("UVALO_API_KEY")}` }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new UvaloError(`Fișierul ${id} nu s-a putut lua din UVALO (${r.status}).`, r.status);
  return { bytes: await r.arrayBuffer(), type: r.headers.get("content-type") ?? "application/octet-stream" };
};

export const ping = () => call<{ ok: boolean; org: { id: string; name: string } | null; key: string }>("");
export const inspectorByLegit = (legit: string) => call<{ inspector: { id: string; name: string; legit: string; phone: boolean } }>(`/inspectors?legit=${encodeURIComponent(legit)}`).then((d) => d.inspector);

/* ---------- sheets: the CRM's form as a UVALO sheet (same keys) ---------- */

/** UVALO's property type of a movable good (its own standard sheet and photo groups). */
const MOVABLE = "Bun mobil (autovehicul, utilaj)";
const PROP: Record<SheetType, string> = { apartament: "Apartament", casa: "Casă", teren: "Teren", comercial: "Spațiu comercial / Hală", accesoriu: "Accesoriu (parcare, garaj, boxă)" };
type UQ = { id: string; t: string; kind: "one" | "many" | "text" | "number" | "comp"; options?: string[]; def?: string; unit?: string; req?: boolean; pdf?: boolean; photo?: boolean;
  sub?: Record<string, { id: string; t: string; kind: "one" | "many" | "text" | "number"; options?: string[]; unit?: string }[]> };

function toUvaloQ(f: Field): UQ | null {
  const meta = { ...(f.req ? { req: true } : {}), ...(f.pdf === false ? { pdf: false } : {}), ...(f.photo ? { photo: true } : {}) };
  switch (f.kind) {
    case "one": case "many": {
      const options = [...f.opts, ...(f.other && !f.opts.includes("Altele") ? ["Altele"] : [])];
      return { id: f.k, t: f.label, kind: f.kind, options, ...(f.defaults?.[0] && f.kind === "one" ? { def: f.defaults[0] } : {}), ...meta };
    }
    case "num": case "int": return { id: f.k, t: f.label, kind: "number", ...(f.unit ? { unit: f.unit } : {}), ...meta };
    case "text": return { id: f.k, t: f.label, kind: "text", ...meta };
    // a utility connection: connected (meter mounted?) or not (distance to the network), as UVALO's composite question
    case "util": return { id: f.k, t: f.label, kind: "comp", options: ["Branșat", "Nebranșat"], ...meta, sub: {
      ...(f.meterLabel ? { Branșat: [{ id: "meter", t: f.meterLabel, kind: "one" as const, options: ["Da", "Nu"] }] } : {}),
      Nebranșat: [{ id: "dist", t: "Distanța până la rețea", kind: "number" as const, unit: "ml" }] } };
    case "comp": return { id: f.k, t: f.label, kind: "comp", options: f.opts, ...(f.defaults?.[0] ? { def: f.defaults[0] } : {}), ...meta,
      sub: Object.fromEntries(Object.entries(f.sub).map(([o, l]) => [o, l.map((s) => ({ id: s.k, t: s.label, kind: s.kind === "num" ? "number" as const : s.kind,
        ...(s.opts ? { options: s.opts } : {}), ...(s.unit ? { unit: s.unit } : {}) }))])) };
    default: return null; // photo questions: the photos are taken by category in UVALO
  }
}
export const toUvaloTemplate = (form: Section[], o: { rooms: boolean; photos: string[] }) => ({
  ...(o.rooms ? { rooms: true } : {}), ...(o.photos.length ? { photos: o.photos } : {}),
  groups: form.map((s) => ({ id: s.id, name: s.title, qs: s.fields.map(toUvaloQ).filter((q): q is UQ => !!q) })).filter((g) => g.qs.length),
});
export const tplRef = (key: string) => `crm-${key}`;

/** Sends the firm's sheets to UVALO (all, or one): they appear there as the firm's sheets, changed only from the CRM. */
export async function syncTemplates(db: D1Database, only?: string) {
  const [forms, list] = await Promise.all([currentForms(db), templateList(db)]);
  const out: { type: string; ok: boolean; error?: string }[] = [];
  for (const x of list) {
    if (only && x.key !== only) continue;
    try {
      await call(`/templates/${tplRef(x.key)}`, { method: "PUT", body: JSON.stringify({ name: `Fișa firmei · ${x.name}`, prop_type: movableOnly(x.assets) ? MOVABLE : PROP[x.base], template: toUvaloTemplate(forms[x.key], x), enforced: true }) });
      out.push({ type: x.key, ok: true });
    } catch (e) { out.push({ type: x.key, ok: false, error: (e as Error).message }); }
  }
  // when each sheet was last sent (settings `uvalo_templates`: {type: {at, error?}}), for Setări → Fișe de inspecție
  const state = await templateSync(db);
  for (const o of out) state[o.type] = { at: now(), ...(o.error ? { error: o.error } : {}) };
  await db.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('uvalo_templates', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(JSON.stringify(state), now()).run();
  return out;
}
/** A sheet deleted in the CRM: its copy in UVALO goes too (UVALO's own standard sheets stay). */
export async function dropTemplateInUvalo(key: string) {
  try { await call(`/templates/${tplRef(key)}`, { method: "DELETE" }); } catch { /* not there */ }
}

export async function templateSync(db: D1Database): Promise<Record<string, { at: string; error?: string }>> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'uvalo_templates'").first<{ value: string }>().catch(() => null);
  return parseJson(r?.value, {});
}

/* ---------- inspections ---------- */

type Row = {
  id: string; report_id: string | null; asset_id: string; status: string; sheet_type: string | null; template: string | null; due_on: string | null; instructions: string | null;
  contact_kind: string | null; contact_name: string | null; contact_phone: string | null; inspector_id: string | null; uvalo_id: string | null; uvalo_docs: string | null;
  legit: string | null; inspector: string | null; full_address: string | null; city: string | null; county: string | null; cad_building: string | null; cad_land: string | null;
  cf_number: string | null; usable_area: number | null; land_area: number | null; geo: string | null; type: string | null; category: string | null;
  rooms: number | null; floor: string | null; height_regime: string | null; year_built: number | null; construction: string | null;
  vehicle_make: string | null; vehicle_model: string | null; reg_number: string | null; vin: string | null; mileage: number | null;
  /** the report's client and its user (the bank / recipient), shown to the valuer */
  client: string | null; report_user: string | null;
};

/** The question ids (CRM sheets and UVALO's standard ones) that ask what an asset field holds: UVALO pre-fills them. */
const FACT_KEYS: Partial<Record<ProfileField, string[]>> = {
  usable_area: ["usable_area"], land_area: ["land_area"], rooms: ["rooms"], floor: ["floor"], height_regime: ["height_regime"],
  year_built: ["year_built", "year"], vehicle_make: ["make", "vehicle_make"], vehicle_model: ["model", "vehicle_model"],
  reg_number: ["plate", "reg_number"], vin: ["vin"], mileage: ["mileage"],
};

/** What the CRM knows about the asset, for UVALO: the details of its type (an apartment its rooms and floor, a car its make, model, VIN…). */
function factsOf(r: Row) {
  const p = assetProfile(r.category, r.type);
  // plain numbers (no thousands dots): UVALO reads the digits into number questions
  const num = (n: number | null) => (n != null ? String(n).replace(".", ",") : null);
  const val: Partial<Record<ProfileField, string | null>> = {
    usable_area: num(r.usable_area), land_area: num(r.land_area), rooms: num(r.rooms), floor: r.floor, height_regime: r.height_regime,
    year_built: r.year_built != null ? String(r.year_built) : null, vehicle_make: r.vehicle_make, vehicle_model: r.vehicle_model,
    reg_number: r.reg_number, vin: r.vin, mileage: num(r.mileage), construction: r.construction === "under_construction" ? "În construcție" : null,
  };
  const unit: Partial<Record<ProfileField, string>> = { usable_area: " mp", land_area: " mp", mileage: " km" };
  const facts = p.fields.filter((k) => val[k] && !["cf_number", "cad_building", "cad_land"].includes(k))
    .map((k) => ({ label: (p.labels[k] ?? FIELD_LABELS[k]).replace(/ \((mp|km)\)$/, ""), value: `${val[k]}${unit[k] && !/[a-z]$/i.test(val[k]!) ? unit[k] : ""}`, keys: FACT_KEYS[k] ?? [] }));
  return [...(r.type ? [{ label: "Tip bun", value: r.type.charAt(0) + r.type.slice(1).toLowerCase(), keys: [] as string[] }] : []), ...facts];
}
const CONTACT_ROLE: Record<string, string> = { client: "Client", owner: "Proprietar", agent: "Agent imobiliar", other: "Altă persoană" };

const rowOf = (db: D1Database, id: string) => db.prepare(`SELECT i.id, i.report_id, i.asset_id, i.status, i.sheet_type, i.template, i.due_on, i.instructions, i.contact_kind, i.contact_name, i.contact_phone,
    i.inspector_id, i.uvalo_id, i.uvalo_docs, u.anevar_no AS legit, COALESCE(NULLIF(u.name, ''), u.email) AS inspector,
    p.full_address, p.city, p.county, p.cad_building, p.cad_land, p.cf_number, p.usable_area, p.land_area, p.geo, p.type, p.category,
    p.rooms, p.floor, p.height_regime, p.year_built, p.construction, p.vehicle_make, p.vehicle_model, p.reg_number, p.vin, p.mileage,
    c.name AS client, b.name AS report_user
  FROM inspections i JOIN assets a ON a.id = i.asset_id JOIN crm_properties p ON p.id = a.property_id LEFT JOIN users u ON u.id = i.inspector_id
    LEFT JOIN reports r ON r.id = i.report_id LEFT JOIN entities c ON c.id = r.client_id LEFT JOIN entities b ON b.id = r.recipient_id WHERE i.id = ?`).bind(id).first<Row>();

const fail = async (db: D1Database, id: string, e: unknown) => {
  const msg = (e as Error).message ?? String(e);
  await db.prepare("UPDATE inspections SET uvalo_error = ?, updated_at = ? WHERE id = ?").bind(msg.slice(0, 300), now(), id).run();
  return { ok: false as const, error: msg };
};

/**
 * Sends (or updates: same ref = this id) the inspection to UVALO: the inspector by the ANEVAR card, the property, the contact,
 * the instructions and the deadline, the firm's sheet of its type, then the documents chosen for the inspector (once each).
 */
export async function pushInspection(db: D1Database, id: string) {
  const r = await rowOf(db, id);
  if (!r) return { ok: false as const, error: "Inspecția nu există." };
  if (!r.legit?.trim()) return fail(db, id, new UvaloError(`${r.inspector ?? "Inspectorul"} nu are legitimația ANEVAR completată în CRM (Utilizatori).`));
  const sheets = await templateList(db);
  // the firm's sheet (sent first); none (the standard sheet, or one deleted since): UVALO's own sheet of the type
  const wanted = tplKey(r), key = sheets.some((x) => x.key === wanted) ? wanted : null;
  const type = key ? baseOfKey(sheets, key) : baseOfKey(sheets, r.sheet_type);
  const geo = r.geo ? parseJson<{ lat?: number; lng?: number }>(r.geo, {}) : {};
  try {
    if (key) await syncTemplates(db, key);
    const d = await call<{ id: string; code: string }>("/inspections", { method: "POST", body: JSON.stringify({
      ref: r.id, legit: r.legit, address: r.full_address || [r.city, r.county].filter(Boolean).join(", ") || "Adresă necompletată",
      cad_nr: r.cad_building || r.cad_land || null, cf_nr: r.cf_number, county: r.county, uat: r.city, lat: geo.lat ?? null, lng: geo.lng ?? null,
      prop_type: (r.category ?? "").toUpperCase() === "BUN MOBIL" ? MOVABLE : PROP[type], area_util: r.usable_area, area_land: r.land_area, contact_name: r.contact_name, contact_phone: r.contact_phone,
      contact_role: r.contact_kind ? CONTACT_ROLE[r.contact_kind] ?? null : null, facts: factsOf(r), client: r.client, report_user: r.report_user, instructions: r.instructions, due_on: r.due_on, ...(key ? { template_ref: tplRef(key) } : {}),
    }) });
    // the documents the inspector may open, as ticked in the report: the new ones are sent (once each), the ones
    // unticked since are taken back from the inspection in UVALO
    const docs = r.report_id ? await docsForInspection(db, id, r.report_id, [r.asset_id]) : [];
    const sent = await syncDocs(db, r.id, r.uvalo_docs, docs);
    await db.prepare("UPDATE inspections SET uvalo_id = ?, uvalo_code = ?, uvalo_status = COALESCE(uvalo_status, 'prog'), uvalo_error = NULL, uvalo_docs = ?, uvalo_synced_at = ? WHERE id = ?")
      .bind(d.id, d.code, JSON.stringify(sent), now(), id).run();
    return { ok: true as const, code: d.code };
  } catch (e) { return fail(db, id, e); }
}

/** A document sent to UVALO: its ref in the CRM, the file it became there and its name. */
type SentDoc = { ref: string; file?: string | null; name?: string | null };

/**
 * The inspection's documents in UVALO made exactly equal to the ones ticked in the report: every document the firm
 * gave there (by the integration) that is not ticked now — unticked, deleted, a duplicate, an old one — is deleted;
 * the ticked ones missing there are uploaded. What the valuer added from the app stays. Returns what is there now.
 */
async function syncDocs(db: D1Database, ref: string, stored: string | null, docs: Awaited<ReturnType<typeof docsForInspection>>): Promise<SentDoc[]> {
  const prev = parseJson<(string | SentDoc)[]>(stored, []).map((x) => (typeof x === "string" ? { ref: x } : x));
  const path = `/inspections/${encodeURIComponent(ref)}`;
  type F = { id: string; kind: string; name: string | null; source?: string };
  // the firm's documents there now (not the valuer's photos, signature or own files)
  const there = await call<{ inspection?: { files?: F[] }; files?: F[] }>(path)
    .then((d) => (d.inspection?.files ?? d.files ?? []).filter((f) => ["cf", "releveu", "doc"].includes(f.kind) && f.source !== "app"))
    .catch(() => null);
  const keep: SentDoc[] = [];
  const claimed = new Set<string>();
  const missing: typeof docs = [];
  for (const doc of docs) {
    const before = prev.find((x) => x.ref === doc.ref);
    // the very file sent for it, else (sent before its file was kept) one with its name
    const f = there?.find((x) => !claimed.has(x.id) && x.id === before?.file) ?? there?.find((x) => !claimed.has(x.id) && x.name === doc.name);
    if (f) { claimed.add(f.id); keep.push({ ref: doc.ref, file: f.id, name: doc.name }); }
    else if (!there && before) keep.push(before); // UVALO not readable now: what was sent stays as it was
    else missing.push(doc);
  }
  // everything else the firm gave there goes
  for (const f of there ?? []) {
    if (!claimed.has(f.id)) await call(`${path}/files/${encodeURIComponent(f.id)}`, { method: "DELETE" }).catch((e) => console.error("uvalo doc delete", (e as Error).message));
  }
  const r2 = await bucket();
  for (const doc of missing) {
    if (!doc.key || !r2) continue;
    const obj = await r2.get(doc.key);
    if (!obj) continue;
    const form = new FormData();
    form.set("file", new File([await obj.arrayBuffer()], doc.name, { type: doc.content_type ?? obj.httpMetadata?.contentType ?? "application/pdf" }));
    form.set("kind", doc.type === "cf" ? "cf" : doc.type === "rlv" ? "releveu" : "doc");
    form.set("name", doc.name);
    await call<{ id?: string }>(`${path}/files`, { method: "POST", body: form }).then((d) => { keep.push({ ref: doc.ref, file: d?.id ?? null, name: doc.name }); }).catch(() => {});
  }
  return keep;
}

/**
 * Sends again to UVALO the open inspections already there (not finished): of a report, or of every asset of a property
 * (its address, cadastral numbers, areas changed in the CRM), so the inspector sees the change and the documents
 * uploaded or ticked since. Runs after the answer.
 */
export async function resyncUvalo(db: D1Database, by: { reportId?: string; propertyId?: string; all?: true }, notice?: "docs") {
  const where = by.all ? "1 = ?" : by.reportId ? "i.report_id = ?" : "a.property_id = ?";
  const { results } = await db.prepare(`SELECT i.id FROM inspections i JOIN assets a ON a.id = i.asset_id
      WHERE ${where} AND i.status IN ('to_schedule', 'scheduled') AND i.glide_id IS NULL AND i.uvalo_id IS NOT NULL
        AND COALESCE(i.uvalo_status, '') NOT IN ('deleted', 'gata', 'pred')`).bind(by.all ? 1 : by.reportId ?? by.propertyId).all<{ id: string }>().catch(() => ({ results: [] as { id: string }[] }));
  // `notice`: after the update, the valuer is told on the phone (the list of documents they now have).
  for (const x of results) await later(pushInspection(db, x.id).then((r) => (r.ok && notice ? notifyDocs(db, x.id) : null)));
  return results.length;
}

/** A phone notification in UVALO to the valuer: the documents of the inspection were updated (with their names). */
async function notifyDocs(db: D1Database, id: string) {
  const r = await db.prepare("SELECT report_id, asset_id FROM inspections WHERE id = ?").bind(id).first<{ report_id: string | null; asset_id: string }>();
  const docs = r?.report_id ? await docsForInspection(db, id, r.report_id, [r.asset_id]) : [];
  const names = docs.map((d) => d.name.replace(/\.(pdf|jpe?g|png|webp|heic)$/i, ""));
  const text = names.length ? `Ai acum ${names.length === 1 ? "actul" : `${names.length} acte`}: ${names.join(", ")}`.slice(0, 290) : "Nu mai ai acte atașate la inspecție.";
  try { await call(`/inspections/${encodeURIComponent(id)}/notify`, { method: "POST", body: JSON.stringify({ title: "docs", text }) }); }
  catch (e) { await fail(db, id, e); }
}

/** Taken back in the CRM (cancelled, done without the app): it leaves the inspector's phone in UVALO. */
export async function cancelInUvalo(db: D1Database, id: string, reason: string) {
  const r = await db.prepare("SELECT uvalo_id, uvalo_status FROM inspections WHERE id = ?").bind(id).first<{ uvalo_id: string | null; uvalo_status: string | null }>();
  if (!r?.uvalo_id || r.uvalo_status === "deleted" || r.uvalo_status === "gata" || r.uvalo_status === "pred") return;
  try {
    await call(`/inspections/${encodeURIComponent(id)}?reason=${encodeURIComponent(reason)}`, { method: "DELETE" });
    await db.prepare("UPDATE inspections SET uvalo_status = 'deleted', uvalo_synced_at = ? WHERE id = ?").bind(now(), id).run();
  } catch (e) { if (!(e instanceof UvaloError && e.status === 404)) await fail(db, id, e); }
}

/** Deleted in the CRM with its sheet: it goes from UVALO too, finished or not (the API's force=1). */
export async function deleteInUvalo(db: D1Database, id: string, reason: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await db.prepare("SELECT uvalo_id, uvalo_status FROM inspections WHERE id = ?").bind(id).first<{ uvalo_id: string | null; uvalo_status: string | null }>();
  if (!r?.uvalo_id || r.uvalo_status === "deleted") return { ok: true };
  try {
    await call(`/inspections/${encodeURIComponent(id)}?force=1&reason=${encodeURIComponent(reason)}`, { method: "DELETE" });
    return { ok: true };
  } catch (e) {
    if (e instanceof UvaloError && e.status === 404) return { ok: true };
    return { ok: false, error: (e as Error).message };
  }
}

/** Runs after the answer is sent (the request is not kept waiting for UVALO); failures stay on the inspection. */
export async function later(p: Promise<unknown>) {
  const q = p.catch(() => {});
  try { (await getCloudflareContext({ async: true })).ctx.waitUntil(q); } catch { await q; }
}

/* ---------- the finished sheet back in the CRM ---------- */

type UFile = { id: string; kind: string; name: string | null; room: string | null; taken_at: string | null; lat: number | null; lng: number | null; type: string | null };
type UInsp = {
  id: string; code: string; status: string; scheduled_at: string | null; started_at: string | null; finished_at: string | null;
  sheet: { no: string | null; template: { name?: string; version?: number }; answers: Record<string, string | string[]>; rooms: { n: string; a: number | null; floor?: string; walls?: string; ceiling?: string; state?: string }[];
    findings: { diff?: string; defects?: string; notes?: string }; signed_name: string | null; signed_at: string | null; cover_file_id: string | null };
  contact: { name: string | null; phone: string | null; role: string | null }; files: UFile[];
  /** where it was made: the phone's GPS ("gps", accuracy in metres) or the pin moved by the valuer ("manual") */
  location?: ULocation | null;
};
type ULocation = { lat: number; lng: number; accuracy_m: number | null; at: string | null; source: string };
const okLoc = (l: ULocation | null | undefined): l is ULocation => !!l && Number.isFinite(Number(l.lat)) && Number.isFinite(Number(l.lng));

const category = (room: string | null) => {
  const r = (room ?? "").toLowerCase();
  return /exterior|faț|fat|clădir|cladir|teren|vedere/.test(r) ? "exterior" : /bucăt|bucat/.test(r) ? "kitchen" : /baie|sanitar|wc/.test(r) ? "bathroom"
    : /instala|central|termic/.test(r) ? "installations" : /contor|apometr/.test(r) ? "meters" : /defect|degrad|fisur|igrasie/.test(r) ? "defects"
    : /vecin|împrejur|imprejur|strad|acces|zon/.test(r) ? "surroundings" : /act|document/.test(r) ? "documents" : r ? "interior" : "other";
};
const ext = (type: string) => (/png/.test(type) ? "png" : /webp/.test(type) ? "webp" : /pdf/.test(type) ? "pdf" : "jpg");

/** UVALO's answers in the CRM's format: utilities as {on, meter, dist}, the rooms as the floor-survey list, the findings as notes. */
function toCrmAnswers(form: Section[], u: UInsp): Answers {
  const a = u.sheet.answers ?? {};
  const out: Answers = {};
  for (const f of form.flatMap((s) => s.fields)) {
    if (f.kind === "util") {
      const v = a[f.k];
      if (!v) continue;
      const on = v === "Branșat" ? "da" : "nu";
      out[f.k] = { on, ...(a[`${f.k}.meter`] ? { meter: a[`${f.k}.meter`] === "Da" ? "da" : "nu" } : {}), ...(a[`${f.k}.dist`] ? { dist: String(a[`${f.k}.dist`]) } : {}) } as Answers[string];
      continue;
    }
    if (a[f.k] !== undefined && a[f.k] !== "") out[f.k] = a[f.k];
    // a composite question's follow-ups: answers["<question>.<follow-up>"], the same in both
    if (f.kind === "comp") for (const [k, v] of Object.entries(a)) if (k.startsWith(`${f.k}.`) && v !== "") out[k] = v;
  }
  const rooms: Room[] = (u.sheet.rooms ?? []).map((x, i) => ({ id: `u${i + 1}`, pos: String(i + 1), name: x.n, level: "", area: x.a != null ? String(x.a).replace(".", ",") : "",
    ...(x.floor ? { floor: [x.floor] } : {}), ...(x.walls ? { walls: [x.walls] } : {}), ...(x.ceiling ? { ceiling: x.ceiling } : {}), ...(x.state ? { condition: x.state } : {}) }));
  if (rooms.length) out[ROOMS_KEY] = rooms;
  const f = u.sheet.findings ?? {};
  const notes = [typeof out.notes === "string" ? out.notes : "", f.diff && `Diferențe față de acte: ${f.diff}`, f.defects && `Defecte: ${f.defects}`, f.notes].filter(Boolean).join("\n");
  if (notes) out.notes = notes;
  return out;
}

/**
 * Brings the finished UVALO sheet into the CRM: the answers (as an inspection sheet of the CRM, with the form it was made on),
 * the property features, the inspection done (and the report to drafting when nothing is left to inspect) — first, so it
 * shows at once; then the photos and the signature, copied to the CRM's storage within a time budget. What is not copied
 * yet is left marked and copied by the next sync. Safe to run again (photos already copied are skipped).
 */
export async function importSheet(db: D1Database, id: string, u?: UInsp, files?: R2Bucket | null) {
  const ins = await db.prepare(`SELECT i.id, i.report_id, i.asset_id, i.inspector_id, i.sheet_type, i.template, i.status, a.property_id FROM inspections i JOIN assets a ON a.id = i.asset_id WHERE i.id = ?`)
    .bind(id).first<{ id: string; report_id: string | null; asset_id: string; inspector_id: string | null; sheet_type: string | null; template: string | null; status: string; property_id: string }>();
  if (!ins) return { ok: false as const, error: "Inspecția nu există în CRM." };
  try {
    const x = u ?? (await call<{ inspection: UInsp }>(`/inspections/${encodeURIComponent(id)}`)).inspection;
    if (x.status !== "gata" && x.status !== "pred") {
      await db.prepare("UPDATE inspections SET uvalo_status = ?, uvalo_synced_at = ? WHERE id = ?").bind(x.status, now(), id).run();
      return { ok: false as const, error: "Fișa nu e finalizată în UVALO." };
    }
    const key = tplKey(ins), type = baseOfKey(await templateList(db, true), key ?? ins.sheet_type);
    const forms = await currentForms(db);
    const form = (key ? forms[key] : null) ?? forms[type];
    const answers = toCrmAnswers(form, x);
    const sid = sheetId(id), t = now();
    const doneAt = x.finished_at ?? t;
    const loc = okLoc(x.location) ? x.location : null;
    const details = JSON.stringify({ v: FORM_VERSION, answers, form, source: "uvalo", uvalo: { id: x.id, code: x.code, sheet_no: x.sheet.no, template: x.sheet.template?.name ?? null, location: loc } });
    const cols = featureColumns(type, answers, form);
    const first = ins.status !== "done";
    // 1. the sheet and the inspection done: at once
    await db.batch([
      db.prepare(`INSERT INTO inspection_sheets (id, inspection_id, asset_id, inspector_id, sheet_type, status, form_version, details, description, present_person, present_role, present_phone,
          signature_url, signed_at, photo_url, photos_count, started_at, submitted_at, done_at, updated_at)
        VALUES (?1, ?2, ?3, ?4, ?5, 'submitted', ?6, ?7, ?8, ?9, NULL, NULL, NULL, ?10, NULL, 0, ?11, ?12, ?12, ?13)
        ON CONFLICT(id) DO UPDATE SET sheet_type = ?5, status = 'submitted', form_version = ?6, details = ?7, description = ?8, present_person = ?9, signed_at = ?10,
          submitted_at = ?12, done_at = ?12, updated_at = ?13`)
        .bind(sid, id, ins.asset_id, ins.inspector_id, type, FORM_VERSION, details, typeof answers.notes === "string" ? answers.notes.slice(0, 4000) : null,
          x.sheet.signed_name, x.sheet.signed_at, x.started_at ?? doneAt, doneAt, t),
      // the place of the inspection (the inspection pin of the asset's map)
      db.prepare("UPDATE inspection_sheets SET lat = ?, lng = ? WHERE id = ?").bind(loc ? Number(loc.lat) : null, loc ? Number(loc.lng) : null, sid),
      db.prepare("DELETE FROM property_features WHERE sheet_id = ?").bind(sid),
      db.prepare(`INSERT INTO property_features (id, sheet_id, inspection_id, property_id, sheet_type, observed_at, ${FEATURE_COLUMNS.join(", ")})
        VALUES (?, ?, ?, ?, ?, ?, ${FEATURE_COLUMNS.map(() => "?").join(", ")})`).bind(`pf-${id}`, sid, id, ins.property_id, type, doneAt, ...FEATURE_COLUMNS.map((n) => cols[n] ?? null)),
      db.prepare(`UPDATE inspections SET status = 'done', done_at = ?, done_logged_at = COALESCE(done_logged_at, ?), started_at = COALESCE(started_at, ?), uvalo_status = ?, uvalo_error = ?, uvalo_synced_at = ?, updated_at = ? WHERE id = ?`)
        .bind(doneAt, t, x.started_at, x.status, PHOTOS_PENDING, t, t, id),
    ]);
    if (first) {
      await audit(db, "system:uvalo", "inspection.submit", "inspection", id, `${type} · din UVALO${x.sheet.no ? ` (${x.sheet.no})` : ""}`);
      if (ins.report_id) {
        await audit(db, "system:uvalo", "report.inspection_done", "report", ins.report_id, `inspecție finalizată în UVALO${x.sheet.no ? ` · fișa ${x.sheet.no}` : ""}`);
        await advanceIfInspected(db, "system:uvalo", ins.report_id);
      }
      pushLater(db);
    }
    // 2. the photos and the signature, a few at a time, within the time left
    // the cron has no request around it, so it hands its own storage binding (the photos left were never copied without it)
    const r2 = files ?? (await bucket());
    if (!r2) throw new UvaloError("Stocarea fișierelor nu este disponibilă.");
    const have = new Set((await db.prepare("SELECT id FROM inspection_photos WHERE inspection_id = ?").bind(id).all<{ id: string }>()).results.map((p) => p.id));
    const until = Date.now() + 22000;
    let signature: string | null = null, left = 0;
    const photos = x.files.filter((f) => f.kind === "photo");
    const todo = photos.map((f, i) => ({ f, sort: i + 1 })).filter(({ f }) => !have.has(`uv-${f.id}`));
    const sig = x.files.find((f) => f.kind === "signature");
    if (sig) {
      const sk = (await db.prepare("SELECT signature_url FROM inspection_sheets WHERE id = ?").bind(sid).first<{ signature_url: string | null }>())?.signature_url;
      if (sk) signature = sk;
      else {
        const b = await fileOf(sig.id);
        const k = `inspectii/${id}/semnatura.${ext(b.type)}`;
        await r2.put(k, b.bytes, { httpMetadata: { contentType: b.type } });
        signature = `r2:${k}`;
      }
    }
    // one photo that cannot be taken now (still uploading from the phone, a timeout) does not stop the others: it is
    // counted as left, and the next sync tries it again
    let failed = 0;
    for (let i = 0; i < todo.length; i += 4) {
      if (Date.now() > until) { left = todo.length - i; break; }
      await Promise.all(todo.slice(i, i + 4).map(async ({ f, sort }) => {
        const pid = `uv-${f.id}`;
        const b = await fileOf(f.id).catch((e) => { failed++; console.error("uvalo photo", id, f.id, (e as Error).message); return null; });
        if (!b) return;
        const k = `inspectii/${id}/${pid}.${ext(b.type)}`;
        await r2.put(k, b.bytes, { httpMetadata: { contentType: b.type, cacheControl: "private, max-age=604800" } });
        await db.prepare(`INSERT OR IGNORE INTO inspection_photos (id, inspection_id, sheet_id, category, caption, r2_key, content_type, size_bytes, taken_at, lat, lng, sort, uploaded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(pid, id, sid, f.id === x.sheet.cover_file_id ? "exterior" : category(f.room), f.room, k, b.type, b.bytes.byteLength,
          f.taken_at ?? t, f.lat, f.lng, f.id === x.sheet.cover_file_id ? -1 : sort, ins.inspector_id).run();
      }));
    }
    left += failed;
    const cover = await db.prepare("SELECT r2_key FROM inspection_photos WHERE inspection_id = ? AND deleted_at IS NULL ORDER BY category = 'exterior' DESC, sort, created_at LIMIT 1").bind(id).first<{ r2_key: string }>();
    await db.batch([
      db.prepare("UPDATE inspection_photos SET sheet_id = ? WHERE inspection_id = ? AND sheet_id IS NULL").bind(sid, id),
      db.prepare(`UPDATE inspection_sheets SET signature_url = COALESCE(?, signature_url), photo_url = COALESCE(?, photo_url),
          photos_count = (SELECT COUNT(*) FROM inspection_photos WHERE inspection_id = ? AND deleted_at IS NULL), updated_at = ? WHERE id = ?`)
        .bind(signature, cover ? `r2:${cover.r2_key}` : null, id, now(), sid),
      // photos still to copy: the next sync goes on
      db.prepare("UPDATE inspections SET uvalo_error = ? WHERE id = ?").bind(left ? PHOTOS_PENDING : null, id),
    ]);
    return { ok: true as const, left };
  } catch (e) { return fail(db, id, e); }
}

/** An inspection done from UVALO whose photos are not all copied yet. */
const PHOTOS_PENDING = "Fotografiile se copiază din UVALO.";

/**
 * The safety net of the webhook (hourly, and from the report page): the open inspections sent to UVALO are read back;
 * a sheet finished there is brought in, a change of schedule follows; the photos left to copy are copied.
 */
export async function syncFromUvalo(db: D1Database, only?: string, files?: R2Bucket | null) {
  if (!(await uvaloConfigured())) return { checked: 0, imported: 0 };
  // done ones too: with photos left to copy or an error while copying them (30 days), and the recent ones (3 days), whose
  // photos may still be uploading from the phone after the sheet was finished
  const ago = (d: number) => new Date(Date.now() - d * 86400000).toISOString();
  const { results } = await db.prepare(`SELECT id, status, uvalo_error FROM inspections WHERE uvalo_id IS NOT NULL AND glide_id IS NULL AND (?1 = '' OR id = ?1)
      AND ((status IN ('to_schedule', 'scheduled') AND COALESCE(uvalo_status, '') <> 'deleted')
        OR (status = 'done' AND COALESCE(uvalo_status, '') <> 'deleted' AND (uvalo_error = ?2 OR (uvalo_error IS NOT NULL AND done_at >= ?3) OR done_at >= ?4)))
      ORDER BY uvalo_synced_at IS NOT NULL, uvalo_synced_at LIMIT 25`).bind(only ?? "", PHOTOS_PENDING, ago(30), ago(3)).all<{ id: string; status: string; uvalo_error: string | null }>();
  let imported = 0;
  const stop = Date.now() + 4 * 60000; // one pass stays within the cron's time; the rest waits for the next quarter of an hour
  for (const r of results) {
    if (Date.now() > stop) break;
    const x = await call<{ inspection: UInsp }>(`/inspections/${encodeURIComponent(r.id)}`).then((d) => d.inspection).catch(() => null);
    if (!x) continue;
    if (r.status === "done" && !r.uvalo_error) {
      // already brought in: read again only when UVALO has photos the CRM does not
      const have = new Set((await db.prepare("SELECT id FROM inspection_photos WHERE inspection_id = ?").bind(r.id).all<{ id: string }>()).results.map((p) => p.id));
      const missing = x.files.some((f) => f.kind === "photo" && !have.has(`uv-${f.id}`));
      await db.prepare("UPDATE inspections SET uvalo_synced_at = ? WHERE id = ?").bind(now(), r.id).run();
      if (!missing) continue;
    }
    if (x.status === "gata" || x.status === "pred") { if ((await importSheet(db, r.id, x, files)).ok && r.status !== "done") imported++; }
    else await onHook(db, { event: "inspection.updated", id: x.id, ref: r.id, status: x.status, scheduled_at: x.scheduled_at ?? null, started_at: x.started_at ?? null, finished_at: null, sheet_no: null });
  }
  return { checked: results.length, imported };
}

/* ---------- webhook ---------- */

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** `X-Uvalo-Signature: t=<unix>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`, not older than 10 minutes. */
export async function verifyHook(body: string, header: string | null) {
  const secret = await env("UVALO_WEBHOOK_SECRET");
  if (!secret || !header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const ts = Number(parts.t);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 600 || !parts.v1) return false;
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(`${ts}.${body}`)));
  if (want.length !== parts.v1.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ parts.v1.charCodeAt(i);
  return diff === 0;
}

export type HookEvent = { event: string; id: string; ref: string; status: string; scheduled_at: string | null; started_at: string | null; finished_at: string | null; sheet_no: string | null; text?: string };

/** What UVALO says happened on an inspection the CRM sent: the CRM inspection follows (scheduled, started, finished → sheet). */
export async function onHook(db: D1Database, h: HookEvent) {
  const ins = await db.prepare("SELECT id, report_id, status FROM inspections WHERE id = ? AND uvalo_id IS NOT NULL").bind(h.ref).first<{ id: string; report_id: string | null; status: string }>();
  if (!ins) return { ok: false as const, error: "Inspecție necunoscută." };
  const t = now();
  if (h.event === "inspection.finished" || h.status === "gata" || h.status === "pred") return importSheet(db, ins.id);
  if (ins.status === "done" || ins.status === "cancelled") {
    await db.prepare("UPDATE inspections SET uvalo_status = CASE WHEN uvalo_status = 'deleted' THEN uvalo_status ELSE ? END, uvalo_synced_at = ? WHERE id = ?").bind(h.status, t, ins.id).run();
    return { ok: true as const };
  }
  if (h.status === "deleted") {
    // taken back in UVALO (not from the CRM): the CRM task goes back to "to allocate"
    await db.prepare("UPDATE inspections SET status = 'cancelled', cancelled_at = ?, uvalo_status = 'deleted', uvalo_synced_at = ?, updated_at = ? WHERE id = ?").bind(t, t, t, ins.id).run();
    if (ins.report_id) await audit(db, "system:uvalo", "report.inspection_cancel", "report", ins.report_id, `ștearsă în UVALO${h.text ? ` · ${h.text}` : ""}`);
    return { ok: true as const };
  }
  const scheduled = h.status === "plan" || h.status === "lucru";
  await db.prepare(`UPDATE inspections SET status = ?, scheduled_at = CASE WHEN ? IS NOT NULL THEN ? ELSE scheduled_at END, scheduled_via = CASE WHEN ? IS NOT NULL THEN 'uvalo' ELSE scheduled_via END,
      started_at = COALESCE(?, started_at), uvalo_status = ?, uvalo_synced_at = ?, updated_at = ? WHERE id = ?`)
    .bind(scheduled ? "scheduled" : "to_schedule", h.scheduled_at, h.scheduled_at, h.scheduled_at, h.status === "lucru" ? h.started_at ?? t : null, h.status, t, t, ins.id).run();
  if (h.event === "inspection.scheduled" && ins.report_id && h.scheduled_at) await audit(db, "system:uvalo", "report.inspection_schedule", "report", ins.report_id, `programată în UVALO: ${h.scheduled_at.replace("T", " ")}`);
  return { ok: true as const };
}

/**
 * A resend of every open inspection asked once (by a migration, after a change of what is sent): done at the CRM's
 * first activity. The flag is removed first, so only one request does it.
 */
export async function resendPending(db: D1Database) {
  const r = await db.prepare("DELETE FROM settings WHERE key = 'uvalo_resend_pending'").run().catch(() => null);
  if (!r?.meta.changes) return 0;
  return resyncUvalo(db, { all: true });
}

/**
 * The place of the inspections done in UVALO and imported before the CRM kept it (the asset's map asks when it opens):
 * read again from UVALO and written on the sheet. Returns how many got a point.
 */
export async function uvaloLocations(db: D1Database, assetId: string) {
  if (!(await uvaloConfigured())) return 0;
  const { results } = await db.prepare(`SELECT i.id, s.id AS sid, s.details FROM inspections i JOIN inspection_sheets s ON s.inspection_id = i.id
      WHERE i.asset_id = ? AND i.uvalo_id IS NOT NULL AND i.status = 'done' AND s.lat IS NULL LIMIT 5`).bind(assetId).all<{ id: string; sid: string; details: string | null }>();
  let n = 0;
  for (const r of results) {
    const x = await call<{ inspection: UInsp }>(`/inspections/${encodeURIComponent(r.id)}`).then((d) => d.inspection).catch(() => null);
    if (!okLoc(x?.location)) continue;
    const d = parseJson<Record<string, unknown>>(r.details ?? "", {});
    const details = JSON.stringify({ ...d, uvalo: { ...((d.uvalo as object) ?? {}), location: x.location } });
    await db.prepare("UPDATE inspection_sheets SET lat = ?, lng = ?, details = ? WHERE id = ?").bind(Number(x.location.lat), Number(x.location.lng), details, r.sid).run();
    n++;
  }
  return n;
}
