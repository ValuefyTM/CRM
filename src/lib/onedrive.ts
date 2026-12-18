// Server-only: the import of the working folders kept in OneDrive (Setări › Import OneDrive). The reports issued by
// VALUEFY are matched with the folders by the number and the client in the folder's name ("2773BRD - DUMA LIGIA DEBORA");
// for the reports the owner picks, the photos and the deeds go on the asset, the report in Word, the grid in Excel and
// the final PDF into the report's folder. OneDrive is only read (Microsoft Graph, an app with Files.Read.All).
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { now, uuid } from "./db";
import { audit } from "./auth";
import { guessDocKind } from "./doc-kinds";

async function env(name: string) {
  try { const v = ((await getCloudflareContext({ async: true })).env as unknown as Record<string, unknown>)[name]; if (typeof v === "string" && v) return v; } catch {}
  return process.env[name] || "";
}
export const onedriveConfigured = async () => !!((await env("MS_TENANT_ID")) && (await env("MS_CLIENT_ID")) && (await env("MS_CLIENT_SECRET")));

/** Whose OneDrive and which folder in it holds the working folders. */
export type OdConfig = { user: string; path: string };
export async function getOdConfig(db: D1Database): Promise<OdConfig> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'onedrive'").first<{ value: string }>().catch(() => null);
  let v: Partial<OdConfig> = {};
  try { v = row ? JSON.parse(row.value) : {}; } catch { /* empty */ }
  return { user: String(v.user ?? "").trim(), path: String(v.path ?? "").trim().replace(/^\/+|\/+$/g, "") };
}
export async function saveOdConfig(db: D1Database, actor: string, v: OdConfig) {
  const c = { user: v.user.trim().slice(0, 200), path: v.path.trim().replace(/^\/+|\/+$/g, "").slice(0, 400) };
  await db.prepare("INSERT INTO settings (key, value, updated_at, updated_by) VALUES ('onedrive', ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
    .bind(JSON.stringify(c), now(), actor).run();
  return c;
}

// ---------------------------------------------------------------- Microsoft Graph

const GRAPH = "https://graph.microsoft.com/v1.0";
let token: { value: string; until: number } | null = null;

async function accessToken() {
  if (token && token.until > Date.now() + 60000) return token.value;
  const body = new URLSearchParams({ grant_type: "client_credentials", client_id: await env("MS_CLIENT_ID"), client_secret: await env("MS_CLIENT_SECRET"), scope: "https://graph.microsoft.com/.default" });
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(await env("MS_TENANT_ID"))}/oauth2/v2.0/token`, { method: "POST", body, signal: AbortSignal.timeout(20000) });
  const d = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!r.ok || !d.access_token) throw new Error(`Microsoft nu a dat acces (${r.status}): ${(d.error_description ?? "").split("\n")[0].slice(0, 200)}`);
  token = { value: d.access_token, until: Date.now() + (d.expires_in ?? 3000) * 1000 };
  return token.value;
}

type Item = { id: string; name: string; size?: number; lastModifiedDateTime?: string; folder?: { childCount?: number }; file?: { mimeType?: string }; parentReference?: { driveId?: string } };

/** The application permissions the token carries (its "roles"): none means the permission or the admin consent is missing. */
function rolesOf(jwt: string): string[] {
  try { return (JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))) as { roles?: string[] }).roles ?? []; } catch { return []; }
}

async function graph<T>(url: string, again = false): Promise<T> {
  const tk = await accessToken();
  const r = await fetch(url.startsWith("http") ? url : `${GRAPH}${url}`, { headers: { Authorization: `Bearer ${tk}` }, signal: AbortSignal.timeout(30000) });
  const d = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (r.status === 401 || r.status === 403) {
    // a token taken before the permission was granted keeps being refused: take a new one, once
    if (!again) { token = null; return graph<T>(url, true); }
    const roles = rolesOf(tk);
    if (!roles.some((x) => /^(Files|Sites)\.Read/.test(x)))
      throw new Error(`Aplicația Microsoft nu are permisiunea de citire a fișierelor${roles.length ? ` (are doar: ${roles.join(", ")})` : ""}. În Entra, la API permissions, adaugă Microsoft Graph › Application permissions › Files.Read.All și apasă „Grant admin consent”.`);
  }
  if (!r.ok) throw new Error(`OneDrive a răspuns ${r.status}${d.error?.message ? `: ${d.error.message.slice(0, 200)}` : ""}`);
  return d;
}
/** Every child of a folder (Graph gives them in pages). */
async function children(first: string): Promise<Item[]> {
  const out: Item[] = [];
  let url: string | undefined = `${first}${first.includes("?") ? "&" : "?"}$top=200&$select=id,name,size,lastModifiedDateTime,folder,file,parentReference`;
  for (let page = 0; url && page < 60; page++) {
    const d: { value?: Item[]; "@odata.nextLink"?: string } = await graph(url);
    out.push(...(d.value ?? []));
    url = d["@odata.nextLink"];
  }
  return out;
}
const enc = (path: string) => path.split("/").map(encodeURIComponent).join("/");

// ---------------------------------------------------------------- the folder's name → number, code, client

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
/** "2773BRD - DUMA LIGIA DEBORA", "060 BCR - POPA ADRIAN", "1000ABR-MARZA FLORIN", "Anulata_1898BRD - MUTI…" → its parts. */
export function parseFolderName(name: string): { number: string | null; code: string | null; client: string } {
  const n = name.replace(/^anulat[ăa]?[_\s-]+/i, "").trim();
  const m = /^(\d{1,6})\s*-?\s*([A-Za-z]{2,5})?\s*[-–_ ]\s*(.+)$/.exec(n) ?? /^(\d{1,6})([A-Za-z]{2,5})\s*(.+)$/.exec(n);
  if (m) return { number: String(Number(m[1])), code: m[2] ? m[2].toUpperCase() : null, client: m[3].replace(/[_\s]+$/g, "").replace(/^[-–\s]+/, "").trim() };
  const b = /^([A-Z]{2,5})\s*-\s*(.+)$/.exec(n);
  return b ? { number: null, code: b[1], client: b[2].trim() } : { number: null, code: null, client: n };
}
const tokens = (s: string | null | undefined) => new Set(fold(s ?? "").replace(/[^A-Z0-9]+/g, " ").split(" ").filter((w) => w.length >= 3 && !["SRL", "THE", "DIN", "AND"].includes(w)));
/** How much two names share: the common words over the shorter name's words (0…1). */
export function nameScore(a: string | null | undefined, b: string | null | undefined) {
  const x = tokens(a), y = tokens(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

// ---------------------------------------------------------------- scan and match

/** The reports to look for folders for: the ones issued by VALUEFY in its own name. */
const OWN = `(r.issuer_id IS NULL OR r.issuer_id IN (SELECT id FROM entities WHERE name LIKE '%VALUEFY%' OR name LIKE '%Valuefy%'))`;
type Rep = { id: string; number: string | null; client: string | null; label: string | null; bank: string | null };

/**
 * Reads the folders of the configured place and matches each with a report: by the number in its name (sure when the
 * client's name agrees too, a guess when only the number does), else by the client's name alone (a guess, when one
 * report fits). A match set by hand, or a folder already queued or imported, is left as it is.
 */
export async function scanOneDrive(db: D1Database, actor: string) {
  if (!(await onedriveConfigured())) return { ok: false as const, error: "Lipsesc datele aplicației Microsoft (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET) din secretele Cloudflare." };
  const cfg = await getOdConfig(db);
  if (!cfg.user || !cfg.path) return { ok: false as const, error: "Completează contul OneDrive și folderul." };
  let items: Item[];
  try { items = (await children(`/users/${encodeURIComponent(cfg.user)}/drive/root:/${enc(cfg.path)}:/children`)).filter((i) => i.folder); }
  catch (e) { return { ok: false as const, error: (e as Error).message }; }
  const reps = (await db.prepare(`SELECT r.id, r.number, c.name AS client, r.label, COALESCE(b.code, b.name) AS bank FROM reports r LEFT JOIN entities c ON c.id = r.client_id LEFT JOIN entities b ON b.id = r.recipient_id
      WHERE r.status <> 'cancelled' AND ${OWN}`).all<Rep>()).results;
  const byNumber = new Map<string, Rep[]>();
  for (const r of reps) { const k = /^\d+$/.test(r.number ?? "") ? String(Number(r.number)) : null; if (k) byNumber.set(k, [...(byNumber.get(k) ?? []), r]); }
  const t = now();
  const kept = new Map((await db.prepare("SELECT id, match, status FROM od_folders").all<{ id: string; match: string; status: string }>()).results.map((x) => [x.id, x]));
  const taken = new Set<string>();
  const rows: { item: Item; p: ReturnType<typeof parseFolderName>; rep: Rep | null; match: string; note: string | null }[] = [];
  for (const item of items) {
    const p = parseFolderName(item.name);
    let rep: Rep | null = null, match = "none", note: string | null = null;
    const cand = p.number ? byNumber.get(p.number) ?? [] : [];
    if (cand.length) {
      const scored = cand.map((r) => ({ r, s: Math.max(nameScore(p.client, r.client), nameScore(p.client, r.label)) })).sort((a, b) => b.s - a.s);
      rep = scored[0].r;
      if (scored[0].s >= 0.5) match = "sure";
      else { match = "guess"; note = `numărul se potrivește, numele nu: în CRM „${scored[0].r.client ?? "—"}”`; }
    } else if (!p.number && p.client) {
      const fits = reps.filter((r) => nameScore(p.client, r.client) >= 0.99 && (!p.code || fold(r.bank ?? "").startsWith(p.code)));
      if (fits.length === 1) { rep = fits[0]; match = "guess"; note = "fără număr în numele folderului: potrivit după client"; }
    }
    rows.push({ item, p, rep, match, note });
  }
  // one folder per report: the sure ones first, then the guesses
  rows.sort((a, b) => (a.match === b.match ? 0 : a.match === "sure" ? -1 : b.match === "sure" ? 1 : 0));
  const stmts: D1PreparedStatement[] = [];
  for (const x of rows) {
    if (x.rep && taken.has(x.rep.id)) { x.note = `raportul are deja alt folder potrivit${x.match === "sure" ? " (două foldere cu același număr)" : ""}`; x.match = "none"; x.rep = null; }
    if (x.rep) taken.add(x.rep.id);
    const old = kept.get(x.item.id);
    const keepMatch = old && (old.match === "manual" || old.status !== "new");
    stmts.push(db.prepare(`INSERT INTO od_folders (id, drive_id, name, size_bytes, modified_at, number, code, client, report_id, match, match_note, scanned_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
        ON CONFLICT(id) DO UPDATE SET name = ?3, size_bytes = ?4, modified_at = ?5, number = ?6, code = ?7, client = ?8, scanned_at = ?12
          ${keepMatch ? "" : ", report_id = ?9, match = ?10, match_note = ?11"}`)
      .bind(x.item.id, x.item.parentReference?.driveId ?? "", x.item.name, x.item.size ?? null, x.item.lastModifiedDateTime ?? null, x.p.number, x.p.code, x.p.client, x.rep?.id ?? null, x.match, x.note, t));
  }
  for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
  const sure = rows.filter((x) => x.match === "sure").length, guess = rows.filter((x) => x.match === "guess").length;
  await audit(db, `user:${actor}`, "onedrive.scan", "settings", undefined, `${items.length} foldere · ${sure} potrivite sigur · ${guess} de confirmat`);
  return { ok: true as const, folders: items.length, sure, guess };
}

// ---------------------------------------------------------------- what a file is

export type OdKind = "photo" | "act" | "word" | "grid" | "final" | "skip";
export const OD_KIND_LABEL: Record<OdKind, string> = { photo: "Poză (pe bun)", act: "Act (pe bun)", word: "Raport Word", grid: "Grilă Excel", final: "Raport final PDF", skip: "Nu se importă" };
type OdFile = { id: string; path: string; name: string; size: number; modified: string; mime: string | null };

/**
 * What each file of a folder is. Pictures are photos of the asset; PDFs are deeds, except the report itself (the signed
 * one is the final report; unsigned copies are left) and the papers that are not the asset's (CVs, receipts, offers…);
 * of the Word files only the report, of the Excel ones only the grid (the newest of each).
 */
export function classify(files: OdFile[]): (OdFile & { kind: OdKind; note: string | null })[] {
  const ext = (n: string) => (/\.([a-z0-9]{2,5})$/i.exec(n)?.[1] ?? "").toLowerCase();
  const low = (n: string) => fold(n).toLowerCase();
  const isReport = (n: string) => /(^|[^a-z])(report|raport)([^a-z]|$)|valuationreport|raport de evaluare/.test(low(n));
  const out = files.map((f) => {
    const e = ext(f.name), n = low(f.name);
    let kind: OdKind = "skip", note: string | null = "alt tip de fișier";
    if (["jpg", "jpeg", "png", "heic", "heif", "webp"].includes(e)) { kind = "photo"; note = null; }
    else if (e === "pdf") {
      if (isReport(n)) { kind = "final"; note = null; }
      else if (/(^|[^a-z])cv([^a-z]|$)|recipis|referat|comparabil|ofert|factur|chitant|proforma|contract de prestari|gril|comanda|mandat/.test(n)) note = "nu ține de bun (CV, recipisă, ofertă, factură…)";
      else { kind = "act"; note = null; }
    } else if (e === "doc" || e === "docx") { if (isReport(n) || /evaluare/.test(n)) { kind = "word"; note = null; } else note = "Word care nu este raportul"; }
    else if (["xls", "xlsx", "xlsm"].includes(e)) { if (/gril/.test(n)) { kind = "grid"; note = null; } else note = "Excel care nu este grila"; }
    if (f.size > 100 * 1024 * 1024) { kind = "skip"; note = "peste 100 MB"; }
    return { ...f, kind, note };
  });
  // one of each: the signed report (else the newest), the newest Word report, the newest grid
  const one = (kind: OdKind, best: (a: OdFile, b: OdFile) => number, why: string) => {
    const all = out.filter((f) => f.kind === kind).sort(best);
    for (const f of all.slice(1)) { f.kind = "skip"; f.note = why; }
  };
  const signed = (f: OdFile) => (/semnat|signed/.test(low(f.name)) ? 1 : 0);
  one("final", (a, b) => signed(b) - signed(a) || b.modified.localeCompare(a.modified), "altă variantă a raportului (se ia cea semnată, altfel cea mai nouă)");
  one("word", (a, b) => b.modified.localeCompare(a.modified), "variantă mai veche a raportului Word");
  one("grid", (a, b) => b.modified.localeCompare(a.modified), "variantă mai veche a grilei");
  return out;
}

/** The files of a folder, with the ones of its subfolders (three levels, 400 files at most). */
async function listFiles(driveId: string, folderId: string): Promise<OdFile[]> {
  const out: OdFile[] = [];
  const walk = async (id: string, prefix: string, depth: number) => {
    for (const i of await children(`/drives/${driveId}/items/${id}/children`)) {
      if (out.length >= 400) return;
      if (i.folder) { if (depth < 3) await walk(i.id, `${prefix}${i.name}/`, depth + 1); }
      else out.push({ id: i.id, path: `${prefix}${i.name}`, name: i.name, size: i.size ?? 0, modified: i.lastModifiedDateTime ?? "", mime: i.file?.mimeType ?? null });
    }
  };
  await walk(folderId, "", 0);
  return out;
}

/** What would be imported from a folder, without importing (the page's "Vezi fișierele"). */
export async function previewFolder(db: D1Database, folderId: string) {
  const f = await db.prepare("SELECT id, drive_id, name FROM od_folders WHERE id = ?").bind(folderId).first<{ id: string; drive_id: string; name: string }>();
  if (!f) return { ok: false as const, error: "Folderul nu este în listă." };
  try { return { ok: true as const, name: f.name, files: classify(await listFiles(f.drive_id, f.id)).map((x) => ({ path: x.path, size: x.size, kind: x.kind, note: x.note })) }; }
  catch (e) { return { ok: false as const, error: (e as Error).message }; }
}

// ---------------------------------------------------------------- the queue and the copy

/** Puts the chosen folders in the queue (only those with a report, not imported yet). */
export async function queueFolders(db: D1Database, actor: string, ids: string[]) {
  const t = now();
  let n = 0;
  for (let i = 0; i < ids.length; i += 40) {
    const part = ids.slice(i, i + 40);
    const r = await db.prepare(`UPDATE od_folders SET status = 'queued', queued_by = ?, queued_at = ?, error = NULL WHERE id IN (${part.map(() => "?").join(",")}) AND report_id IS NOT NULL AND status IN ('new', 'error')`)
      .bind(actor, t, ...part).run();
    n += r.meta.changes ?? 0;
  }
  if (n) await audit(db, `user:${actor}`, "onedrive.queue", "settings", undefined, `${n} foldere puse la import`);
  return n;
}

/** A folder tied to a report by hand (by the report's number), or untied (`number` empty). */
export async function setFolderReport(db: D1Database, folderId: string, number: string) {
  const f = await db.prepare("SELECT status FROM od_folders WHERE id = ?").bind(folderId).first<{ status: string }>();
  if (!f) return { ok: false as const, error: "Folderul nu este în listă." };
  if (f.status !== "new" && f.status !== "error") return { ok: false as const, error: "Folderul e deja pus la import." };
  if (!number.trim()) { await db.prepare("UPDATE od_folders SET report_id = NULL, match = 'none', match_note = 'scos de mână' WHERE id = ?").bind(folderId).run(); return { ok: true as const }; }
  const { results } = await db.prepare(`SELECT r.id FROM reports r WHERE r.number = ? AND r.status <> 'cancelled' AND ${OWN} LIMIT 2`).bind(number.trim()).all<{ id: string }>();
  if (!results.length) return { ok: false as const, error: `Niciun raport VALUEFY cu nr. ${number.trim()}.` };
  if (results.length > 1) return { ok: false as const, error: `Mai multe rapoarte cu nr. ${number.trim()}.` };
  await db.prepare("UPDATE od_folders SET report_id = ?, match = 'manual', match_note = 'ales de mână' WHERE id = ?").bind(results[0].id, folderId).run();
  return { ok: true as const };
}

const safeName = (n: string) => n.replace(/[^\w.\-() ăâîșțĂÂÎȘȚ]/g, "_").slice(-120) || "document";

/**
 * A pass of the import (the cron, or "Importă acum"): the queued folders are listed (their files classified), then
 * their files copied, a few at a time, within the time given. A file that fails does not stop the others.
 */
export async function importPass(db: D1Database, r2: R2Bucket | null, ms = 200000, maxFiles = 120) {
  if (!r2 || !(await onedriveConfigured())) return { files: 0, folders: 0 };
  const until = Date.now() + ms;
  let files = 0, folders = 0;
  // 1. list the folders just queued
  const fresh = (await db.prepare("SELECT id, drive_id FROM od_folders WHERE status = 'queued' ORDER BY queued_at LIMIT 15").all<{ id: string; drive_id: string }>()).results;
  for (const f of fresh) {
    if (Date.now() > until) break;
    try {
      const list = classify(await listFiles(f.drive_id, f.id));
      const stmts = list.map((x) => db.prepare("INSERT OR IGNORE INTO od_files (id, folder_id, path, size_bytes, kind, status, note) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(x.id, f.id, x.path, x.size, x.kind, x.kind === "skip" ? "skip" : "todo", x.note));
      for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
      await db.prepare("UPDATE od_folders SET status = 'importing', files_skip = ? WHERE id = ?").bind(list.filter((x) => x.kind === "skip").length, f.id).run();
    } catch (e) { await db.prepare("UPDATE od_folders SET status = 'error', error = ? WHERE id = ?").bind((e as Error).message.slice(0, 300), f.id).run(); }
  }
  // 2. copy
  const { results: todo } = await db.prepare(`SELECT x.id, x.folder_id, x.path, x.size_bytes, x.kind, f.drive_id, f.report_id FROM od_files x JOIN od_folders f ON f.id = x.folder_id
      WHERE x.status = 'todo' AND f.status = 'importing' ORDER BY f.queued_at, x.path LIMIT ?`).bind(maxFiles).all<{ id: string; folder_id: string; path: string; size_bytes: number | null; kind: OdKind; drive_id: string; report_id: string }>();
  const assets = new Map<string, string | null>();
  for (const x of todo) {
    if (Date.now() > until) break;
    const done = (status: string, note: string | null, doc: string | null = null) =>
      db.prepare("UPDATE od_files SET status = ?, note = ?, doc_id = ?, done_at = ? WHERE id = ?").bind(status, note, doc, now(), x.id).run();
    try {
      if (!assets.has(x.report_id)) assets.set(x.report_id, (await db.prepare("SELECT id FROM assets WHERE report_id = ? ORDER BY is_main DESC, rowid LIMIT 1").bind(x.report_id).first<{ id: string }>())?.id ?? null);
      const asset = assets.get(x.report_id) ?? null;
      const name = safeName(x.path.split("/").pop() ?? "document");
      const onAsset = (x.kind === "photo" || x.kind === "act") && asset;
      const folder = x.kind === "photo" ? (asset ? `a:${asset}:poze` : "root") : x.kind === "act" ? (asset ? `a:${asset}:acte` : "root") : x.kind === "final" ? null : "root";
      // already there: the report has its final PDF, or a file with this name sits in the same place
      if (x.kind === "final" && await db.prepare("SELECT 1 AS x FROM report_documents WHERE report_id = ? AND kind = 'final' AND status = 'uploaded'").bind(x.report_id).first()) { await done("skip", "raportul are deja PDF-ul final în CRM"); continue; }
      if ((x.kind === "word" || x.kind === "grid") && await db.prepare("SELECT 1 AS x FROM report_documents WHERE report_id = ? AND role = ?").bind(x.report_id, x.kind).first()) { await done("skip", x.kind === "word" ? "raportul are deja Word-ul în CRM" : "raportul are deja grila în CRM"); continue; }
      if (await db.prepare("SELECT 1 AS x FROM report_documents WHERE report_id = ? AND filename = ? AND COALESCE(folder, '') = COALESCE(?, '')").bind(x.report_id, name, folder).first()) { await done("skip", "există deja în dosar"); continue; }
      const res = await fetch(`${GRAPH}/drives/${x.drive_id}/items/${x.id}/content`, { headers: { Authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(120000) });
      if (!res.ok) throw new Error(`descărcare ${res.status}`);
      const type = res.headers.get("content-type")?.split(";")[0] || "application/octet-stream";
      const id = uuid(), key = `reports/${x.report_id}/${id}-${name}`;
      // streamed when the length is known (large files do not pass through memory)
      const len = Number(res.headers.get("content-length"));
      const body = len > 0 && res.body ? res.body : await res.arrayBuffer();
      const put = await r2.put(key, body, { httpMetadata: { contentType: type }, customMetadata: { report: x.report_id, kind: x.kind === "final" ? "final" : "source", source: "onedrive" } });
      const bytes = { byteLength: put?.size ?? (len > 0 ? len : x.size_bytes ?? 0) };
      await db.prepare(`INSERT INTO report_documents (id, report_id, kind, filename, content_type, size_bytes, r2_key, doc_type, asset_id, folder, role) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id, x.report_id, x.kind === "final" ? "final" : "source", name, type, bytes.byteLength, key, x.kind === "act" ? guessDocKind(name) : null, onAsset ? asset : null, folder, x.kind === "word" || x.kind === "grid" ? x.kind : null).run();
      await done("done", null, id);
      files++;
    } catch (e) { await done("error", (e as Error).message.slice(0, 200)); }
  }
  // 3. the folders with nothing left to copy are done
  const fin = await db.prepare(`UPDATE od_folders SET status = 'done', done_at = ?, files_done = (SELECT COUNT(*) FROM od_files x WHERE x.folder_id = od_folders.id AND x.status = 'done'),
        error = (SELECT CASE WHEN COUNT(*) > 0 THEN COUNT(*) || ' fișiere cu eroare' END FROM od_files x WHERE x.folder_id = od_folders.id AND x.status = 'error')
      WHERE status = 'importing' AND NOT EXISTS (SELECT 1 FROM od_files x WHERE x.folder_id = od_folders.id AND x.status = 'todo')`).bind(now()).run();
  folders = fin.meta.changes ?? 0;
  return { files, folders };
}

// ---------------------------------------------------------------- the page

export type OdRow = {
  report_id: string; number: string | null; client: string | null; bank: string | null; report_date: string | null; status: string; docs: number;
  folder_id: string | null; folder: string | null; size_bytes: number | null; match: string | null; match_note: string | null; fstatus: string | null; files_done: number | null; files_skip: number | null; error: string | null;
};
/** Every report issued by VALUEFY with the folder found for it (or none). */
export async function odReports(db: D1Database) {
  return (await db.prepare(`SELECT r.id AS report_id, r.number, c.name AS client, COALESCE(b.code, b.name) AS bank, r.report_date, r.status,
        (SELECT COUNT(*) FROM report_documents d WHERE d.report_id = r.id AND d.status = 'uploaded') AS docs,
        f.id AS folder_id, f.name AS folder, f.size_bytes, f.match, f.match_note, f.status AS fstatus, f.files_done, f.files_skip, f.error
      FROM reports r LEFT JOIN entities c ON c.id = r.client_id LEFT JOIN entities b ON b.id = r.recipient_id LEFT JOIN od_folders f ON f.report_id = r.id
      WHERE r.status <> 'cancelled' AND ${OWN} ORDER BY COALESCE(r.report_date, r.created_at) DESC LIMIT 5000`).all<OdRow>()).results;
}
/** The folders no report was found for. */
export const odOrphans = async (db: D1Database) =>
  (await db.prepare("SELECT id, name, size_bytes, number, code, client, match_note FROM od_folders WHERE report_id IS NULL ORDER BY name LIMIT 2000")
    .all<{ id: string; name: string; size_bytes: number | null; number: string | null; code: string | null; client: string | null; match_note: string | null }>()).results;
