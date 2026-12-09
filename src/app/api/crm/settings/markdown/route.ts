import { err, json, staffApi } from "@/lib/api";
import { audit } from "@/lib/auth";
import { mdEnabled, submitReading, syncReadings } from "@/lib/report-md";

/**
 * The export (owner): every report read so far as one JSON file, each with its Markdown and its key facts (the facts
 * parsed, not as text). Personal data was already taken out at reading. `?tip=apartamente`: only the reports whose main
 * asset is an apartment (in a block or in a house).
 */
export async function GET(req: Request) {
  const a = await staffApi("settings", true);
  if ("res" in a) return a.res;
  if (a.user.role !== "owner") return err("Doar proprietarul.", 403);
  const apartments = new URL(req.url).searchParams.get("tip") === "apartamente";
  // the type of the report's main asset, as the registry keeps it ("APARTAMENT IN BLOC", "Casa cu teren"…)
  const TYPE = "(SELECT p.type FROM assets x JOIN crm_properties p ON p.id = x.property_id WHERE x.report_id = m.report_id ORDER BY x.is_main DESC, x.created_at LIMIT 1)";
  const { results } = await a.db.prepare(`SELECT m.report_id, r.number, r.label, r.report_date, r.status AS report_status, ${TYPE} AS asset_type, m.model, m.pages, m.updated_at AS read_at, m.markdown, m.facts
      FROM report_markdown m JOIN reports r ON r.id = m.report_id WHERE m.status = 'done' AND m.markdown IS NOT NULL ${apartments ? `AND upper(${TYPE}) LIKE 'APARTAMENT%'` : ""}
      ORDER BY r.report_date DESC, r.number DESC`)
    .all<{ report_id: string; asset_type: string | null; number: string | null; label: string | null; report_date: string | null; report_status: string; model: string; pages: number | null; read_at: string; markdown: string; facts: string | null }>();
  const reports = results.map((x) => {
    let facts: unknown = null;
    try { facts = x.facts ? JSON.parse(x.facts) : null; } catch { facts = x.facts; }
    return { ...x, facts };
  });
  const day = new Date().toISOString().slice(0, 10);
  await audit(a.db, `user:${a.user.id}`, "settings.markdown", "settings", undefined, `export JSON · ${reports.length} rapoarte${apartments ? " (apartamente)" : ""}`);
  return new Response(JSON.stringify({ exported_at: new Date().toISOString(), filter: apartments ? "apartamente" : null, count: reports.length, reports }, null, 1), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="valuefy-rapoarte-markdown-${apartments ? "apartamente-" : ""}${day}.json"`, "Cache-Control": "no-store" },
  });
}

/** The Markdown reading of the final reports (owner): `{ action: "pilot", limit }` sends a batch, `{ action: "sync" }` brings in the results. */
export async function POST(req: Request) {
  const a = await staffApi("settings", true);
  if ("res" in a) return a.res;
  if (a.user.role !== "owner") return err("Doar proprietarul.", 403);
  if (!mdEnabled()) return err("Cheia Claude (ANTHROPIC_API_KEY) nu este configurată.", 503);
  const b = await json(req);
  try {
    if (b.action === "sync") return Response.json({ ok: true, ...(await syncReadings(a.db)) });
    if (b.action === "pilot") {
      const limit = Math.min(50, Math.max(1, Number(b.limit) || 10));
      const r = await submitReading(a.db, a.user.id, { limit });
      if (!r.ok) return err(r.error);
      await audit(a.db, `user:${a.user.id}`, "settings.markdown", "settings", undefined, `${r.sent} rapoarte trimise la citire${r.skipped.length ? ` · sărite: ${r.skipped.join(", ")}` : ""}`);
      return Response.json(r);
    }
  } catch (e) {
    console.error("markdown", e);
    return err(`Serviciul Claude a răspuns cu o eroare: ${String((e as Error).message ?? e).slice(0, 200)}`, 502);
  }
  return err("Acțiune necunoscută.");
}
