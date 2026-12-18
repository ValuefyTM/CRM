"use client";
// The import from OneDrive: the reports with their folders, ticked for import; the folders without a report tied by hand.
import { useMemo, useState } from "react";

export type Row = {
  report_id: string; number: string | null; client: string | null; bank: string | null; date: string | null; docs: number;
  folder_id: string | null; folder: string | null; size: number | null; match: string | null; note: string | null; fstatus: string | null; done: number | null; skipped: number | null; error: string | null;
};
export type Orphan = { id: string; name: string; size: number | null; note: string | null };
type Preview = { name: string; files: { path: string; size: number; kind: string; note: string | null }[] };

const KIND: Record<string, string> = { photo: "Poză (pe bun)", act: "Act (pe bun)", word: "Raport Word", grid: "Grilă Excel", final: "Raport final PDF", skip: "Nu se importă" };
const mb = (n: number | null) => (n == null ? "—" : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);
const TABS: [string, string][] = [["sure", "Potrivite sigur"], ["guess", "De confirmat"], ["none", "Fără folder"], ["queued", "În lucru"], ["done", "Importate"], ["orphans", "Foldere fără raport"]];

async function post(body: Record<string, unknown>) {
  const r = await fetch("/api/crm/settings/onedrive", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const d = (await r?.json().catch(() => ({}))) as Record<string, unknown> & { error?: string };
  return r?.ok ? { ok: true as const, d } : { ok: false as const, error: d?.error ?? "Nu a mers. Încearcă din nou." };
}

export function OdImport({ base, rows, orphans, config, ready }: { base: string; rows: Row[]; orphans: Orphan[]; config: { user: string; path: string }; ready: boolean }) {
  const [tab, setTab] = useState("sure");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [cfg, setCfg] = useState(config);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [q, setQ] = useState("");
  const groupOf = (r: Row) => (!r.folder_id ? "none" : r.fstatus === "done" ? "done" : r.fstatus === "queued" || r.fstatus === "importing" ? "queued" : r.match === "sure" || r.match === "manual" ? "sure" : "guess");
  const groups = useMemo(() => { const m: Record<string, Row[]> = { sure: [], guess: [], none: [], queued: [], done: [] }; for (const r of rows) m[groupOf(r)].push(r); return m; }, [rows]);
  const needle = q.trim().toLowerCase();
  const list = (groups[tab] ?? []).filter((r) => !needle || `${r.number ?? ""} ${r.client ?? ""} ${r.folder ?? ""} ${r.bank ?? ""}`.toLowerCase().includes(needle));
  const can = tab === "sure" || tab === "guess";
  const run = async (key: string, body: Record<string, unknown>, okText: (d: Record<string, unknown>) => string, reload = true) => {
    setBusy(key); setMsg(null);
    const r = await post(body);
    setBusy("");
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setMsg({ ok: true, text: okText(r.d) });
    if (reload) setTimeout(() => location.reload(), 900);
  };
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allOn = list.length > 0 && list.every((r) => picked.has(r.folder_id!));
  const see = async (folder: string) => {
    setBusy(`p${folder}`); setMsg(null);
    const r = await post({ action: "preview", folder });
    setBusy("");
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setPreview(r.d as unknown as Preview);
  };
  const tie = async (folder: string) => {
    const number = prompt("Numărul raportului VALUEFY de care ține folderul:");
    if (!number) return;
    await run(`t${folder}`, { action: "report", folder, number }, () => "Folderul a fost legat de raport.");
  };
  return (
    <>
      <section className="card">
        <div className="cardHead"><h2>Unde sunt dosarele</h2><span className={`pill ${ready ? "pillOk" : "pillErr"}`}><i />{ready ? "aplicația Microsoft e configurată" : "lipsesc datele aplicației Microsoft"}</span></div>
        <div className="odCfg">
          <label className="field">Contul OneDrive<input className="input" value={cfg.user} onChange={(e) => setCfg({ ...cfg, user: e.target.value })} placeholder="nume@firma.ro" /></label>
          <label className="field">Folderul cu dosarele<input className="input" value={cfg.path} onChange={(e) => setCfg({ ...cfg, path: e.target.value })} placeholder="1. WORKPLACE/3. WIP/2. BSV" /></label>
          <div className="actions">
            <button type="button" className="btn btnGhost" disabled={!!busy} onClick={() => run("cfg", { action: "config", ...cfg }, () => "Salvat.", false)}>{busy === "cfg" ? "Se salvează…" : "Salvează"}</button>
            <button type="button" className="btn btnGold" disabled={!!busy || !ready} onClick={() => run("scan", { action: "scan" }, (d) => `${d.folders} foldere citite: ${d.sure} potrivite sigur, ${d.guess} de confirmat.`)}>{busy === "scan" ? "Se citește OneDrive…" : "Citește folderele și potrivește"}</button>
          </div>
        </div>
        {msg && <div role={msg.ok ? "status" : "alert"} className={msg.ok ? "note" : "error"}>{msg.text}</div>}
      </section>

      <section className="card">
        <div className="filterBar">
          <span className="pillTabs">{TABS.map(([k, l]) => <a key={k} href="#" onClick={(e) => { e.preventDefault(); setTab(k); setPicked(new Set()); }} aria-current={tab === k ? "page" : undefined}>{l} <small>{k === "orphans" ? orphans.length : groups[k].length}</small></a>)}</span>
          <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Caută nr. raport, client, folder…" aria-label="Caută" />
        </div>
        {can && (
          <div className="odBar">
            <label className="alCheck"><input type="checkbox" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(list.map((r) => r.folder_id!)))} /> Toate cele {list.length} din listă</label>
            <span className="muted">{picked.size} bifate · {mb(list.filter((r) => picked.has(r.folder_id!)).reduce((s, r) => s + (r.size ?? 0), 0))} în OneDrive (se copiază doar pozele, actele și raportul)</span>
            <button type="button" className="btn btnGold btnSm" disabled={!!busy || !picked.size} onClick={() => run("queue", { action: "queue", ids: [...picked] }, (d) => `${d.queued} dosare puse la import. Se copiază în fundal, câte o tranșă la 5 minute; le vezi la „În lucru” și „Importate”.`)}>{busy === "queue" ? "Se pune la import…" : picked.size === 1 ? "Importă raportul bifat" : `Importă cele ${picked.size} bifate`}</button>
          </div>
        )}
        {tab === "queued" && groups.queued.length > 0 && (
          <div className="odBar"><span className="muted">Copierea merge singură, câte o tranșă la 5 minute. Reîncarcă pagina ca să vezi unde a ajuns.</span>
            <button type="button" className="btn btnGhost btnSm" disabled={!!busy} onClick={() => run("run", { action: "run" }, (d) => `Copiate acum: ${d.files} fișiere; dosare terminate: ${d.folders}.`)}>{busy === "run" ? "Se copiază…" : "Copiază acum o tranșă"}</button></div>
        )}
        {tab === "orphans" ? (
          orphans.length === 0 ? <div className="empty">Niciun folder fără raport.</div> : (
            <div className="tableWrap"><table className="table">
              <thead><tr><th>Folder în OneDrive</th><th>Mărime</th><th>De ce nu are raport</th><th /></tr></thead>
              <tbody>{orphans.filter((o) => !needle || o.name.toLowerCase().includes(needle)).slice(0, 500).map((o) => (
                <tr key={o.id}><td><b>{o.name}</b></td><td className="mono num">{mb(o.size)}</td><td className="muted">{o.note ?? "niciun raport VALUEFY cu acest număr sau client"}</td>
                  <td><button type="button" className="btn btnGhost btnSm" disabled={!!busy} onClick={() => tie(o.id)}>Leagă de un raport</button></td></tr>
              ))}</tbody>
            </table></div>
          )
        ) : list.length === 0 ? <div className="empty">{rows.some((r) => r.folder_id) ? "Nimic aici." : "Încă nu s-au citit folderele din OneDrive."}</div> : (
          <div className="tableWrap"><table className="table">
            <thead><tr>{can && <th />}<th>Raport</th><th>Client · bancă</th><th>Folder în OneDrive</th><th>Mărime</th><th>Stare</th><th /></tr></thead>
            <tbody>{list.slice(0, 600).map((r) => (
              <tr key={r.report_id}>
                {can && <td><input type="checkbox" checked={picked.has(r.folder_id!)} onChange={() => toggle(r.folder_id!)} aria-label={`Importă raportul ${r.number ?? ""}`} /></td>}
                <td><a className="ref rowLink" href={`${base}/rapoarte/${r.report_id}?tab=documente`}>{r.number ? `Nr. ${r.number}` : "fără număr"}</a><div className="muted">{r.date ?? ""} · {r.docs} fișiere în CRM</div></td>
                <td><b>{r.client ?? "—"}</b><div className="muted">{r.bank ?? ""}</div></td>
                <td>{r.folder ?? <span className="muted">niciun folder găsit</span>}{r.note && <div className="anvIssue">{r.note}</div>}</td>
                <td className="mono num">{r.folder_id ? mb(r.size) : ""}</td>
                <td>{r.fstatus === "done" ? <><span className="pill pillOk"><i />{r.done} copiate</span>{!!r.skipped && <div className="muted">{r.skipped} sărite</div>}</> : r.fstatus === "importing" ? <span className="pill pillInfo"><i />se copiază</span> : r.fstatus === "queued" ? <span className="pill pillInfo"><i />la rând</span>
                  : r.fstatus === "error" ? <span className="pill pillErr"><i />eroare</span> : r.match === "sure" ? <span className="pill pillOk"><i />număr și nume</span> : r.match === "manual" ? <span className="pill pillOk"><i />ales de mână</span> : r.folder_id ? <span className="pill pillWarn"><i />de confirmat</span> : null}
                  {r.error && <div className="errTxt" style={{ fontSize: 12 }}>{r.error}</div>}</td>
                <td>{r.folder_id && <button type="button" className="btn btnGhost btnSm" disabled={!!busy} onClick={() => see(r.folder_id!)}>{busy === `p${r.folder_id}` ? "Se citește…" : "Vezi fișierele"}</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
        {list.length > 600 && <p className="hint" style={{ padding: "0 16px 14px" }}>Se arată primele 600; folosește căutarea pentru rest.</p>}
      </section>

      {preview && (
        <div className="vfModal" role="dialog" aria-modal="true" aria-label="Fișierele folderului" onClick={(e) => { if (e.target === e.currentTarget) setPreview(null); }}>
          <div className="vfModalBox" style={{ maxWidth: 760 }}>
            <h2>{preview.name}</h2>
            <p className="hint">{preview.files.filter((f) => f.kind !== "skip").length} fișiere se importă, {preview.files.filter((f) => f.kind === "skip").length} rămân doar în OneDrive.</p>
            <div className="tableWrap" style={{ maxHeight: "60vh", overflow: "auto" }}><table className="table">
              <thead><tr><th>Fișier</th><th>Mărime</th><th>Ce se face cu el</th></tr></thead>
              <tbody>{[...preview.files].sort((a, b) => Number(a.kind === "skip") - Number(b.kind === "skip") || a.path.localeCompare(b.path)).map((f) => (
                <tr key={f.path} className={f.kind === "skip" ? "anvOut" : undefined}><td>{f.path}</td><td className="mono num">{mb(f.size)}</td><td><b>{KIND[f.kind] ?? f.kind}</b>{f.note && <div className="muted">{f.note}</div>}</td></tr>
              ))}</tbody>
            </table></div>
            <div className="actions"><button type="button" className="btn btnGhost" onClick={() => setPreview(null)}>Închide</button></div>
          </div>
        </div>
      )}
    </>
  );
}
