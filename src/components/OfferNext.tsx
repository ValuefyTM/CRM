"use client";

import { useRef, useState } from "react";
import type { OrderBilling } from "@/lib/order-billing";

const EMPTY: OrderBilling = { kind: "pf", name: "", cui: "", reg_no: "", rep: "", rep_role: "", address: "", city: "", county: "", email: "", phone: "" };

/**
 * After the offer is signed: the client gives the billing details (a person or a company) and uploads the documents
 * the offer asks for. Nothing is processed by itself; the team makes the contract from these.
 */
export function OfferNext({ token, billing, files: had, docs, locked, defaults }: {
  token: string; billing: OrderBilling | null; files: string[]; docs: { label: string; optional?: boolean }[];
  /** the order is already in work: the details show, but change only through the team */
  locked: boolean; defaults: Partial<OrderBilling>;
}) {
  const [f, setF] = useState<OrderBilling>(billing ?? { ...EMPTY, ...defaults });
  const [saved, setSaved] = useState(!!billing);
  const [edit, setEdit] = useState(!billing);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const [files, setFiles] = useState(had);
  const [upMsg, setUpMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const set = (k: keyof OrderBilling) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const pj = f.kind === "pj";

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy("billing"); setMsg("");
    const r = await fetch(`/api/offer/${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, action: "billing" }) }).catch(() => null);
    const d = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
    setBusy("");
    if (!r?.ok) return setMsg(d?.error || "Nu am putut salva. Verifică conexiunea și încearcă din nou.");
    setSaved(true); setEdit(false);
  };

  const upload = async (list: FileList | null) => {
    if (!list?.length) return;
    setBusy("files"); setUpMsg(null);
    const added: string[] = [];
    let error = "";
    // one at a time: a large scan must not stop the others
    for (const file of Array.from(list)) {
      const body = new FormData();
      body.append("file", file);
      const r = await fetch(`/api/offer/${encodeURIComponent(token)}/documents`, { method: "POST", body }).catch(() => null);
      const d = (await r?.json().catch(() => ({}))) as { error?: string } | undefined;
      if (r?.ok) added.push(file.name);
      else { error = d?.error || `Nu am putut încărca „${file.name}”.`; break; }
    }
    setBusy("");
    if (input.current) input.current.value = "";
    if (added.length) setFiles((l) => [...l, ...added]);
    setUpMsg(error ? { ok: false, text: error } : { ok: true, text: `${added.length === 1 ? "Document încărcat" : `${added.length} documente încărcate`}. Mulțumim!` });
  };

  return (
    <section className="ofCard ofAccept no-print" id="pasul-urmator">
      <h2>Pasul următor: date de facturare și acte</h2>
      <p className="ofMuted">Oferta este semnată. Ca să pregătim contractul și să programăm inspecția, avem nevoie de datele pe care emitem factura și de actele din listă.</p>

      <h3>1. Date de facturare {saved && <span className="ofBadge">✓ Primite</span>}</h3>
      {!edit ? (
        <>
          <dl className="ofDl">
            <div><dt>{pj ? "Firmă" : "Persoană fizică"}</dt><dd>{f.name}</dd></div>
            {pj && <div><dt>CUI</dt><dd>{f.cui}{f.reg_no ? ` · ${f.reg_no}` : ""}</dd></div>}
            {pj && f.rep && <div><dt>Reprezentant legal</dt><dd>{f.rep}{f.rep_role ? `, ${f.rep_role}` : ""}</dd></div>}
            <div><dt>Adresă</dt><dd>{[f.address, f.city, f.county].filter(Boolean).join(", ")}</dd></div>
            {(f.email || f.phone) && <div><dt>Contact</dt><dd>{[f.email, f.phone].filter(Boolean).join(" · ")}</dd></div>}
          </dl>
          {!locked && <button type="button" className="ofLinkBtn" style={{ alignSelf: "flex-start" }} onClick={() => setEdit(true)}>Modifică datele</button>}
        </>
      ) : (
        <form className="ofForm" onSubmit={save}>
          <div className="ofRow" role="radiogroup" aria-label="Factura se emite pe">
            <label className="ofCheck"><input type="radio" name="kind" checked={!pj} onChange={() => setF((p) => ({ ...p, kind: "pf" }))} /><span><b>Persoană fizică</b></span></label>
            <label className="ofCheck"><input type="radio" name="kind" checked={pj} onChange={() => setF((p) => ({ ...p, kind: "pj" }))} /><span><b>Persoană juridică (firmă)</b></span></label>
          </div>
          <div className="ofGrid2 flat tight">
            <label className="ofField">{pj ? "Denumirea firmei" : "Nume și prenume"}<input value={f.name} onChange={set("name")} autoComplete={pj ? "organization" : "name"} required /></label>
            {pj && <label className="ofField">CUI<input value={f.cui} onChange={set("cui")} placeholder="ex. RO12345678" required /></label>}
            {pj && <label className="ofField">Nr. Registrul Comerțului <small>(opțional)</small><input value={f.reg_no} onChange={set("reg_no")} placeholder="ex. J35/123/2020" /></label>}
            {pj && <label className="ofField">Reprezentant legal<input value={f.rep} onChange={set("rep")} required /></label>}
            {pj && <label className="ofField">Funcția <small>(opțional)</small><input value={f.rep_role} onChange={set("rep_role")} placeholder="Administrator" /></label>}
            <label className="ofField">{pj ? "Adresa sediului" : "Adresa de domiciliu"}<input value={f.address} onChange={set("address")} autoComplete="street-address" placeholder="stradă, număr, bloc, apartament" required /></label>
            <label className="ofField">Localitate<input value={f.city} onChange={set("city")} autoComplete="address-level2" required /></label>
            <label className="ofField">Județ<input value={f.county} onChange={set("county")} autoComplete="address-level1" /></label>
            <label className="ofField">Email pentru factură<input type="email" value={f.email} onChange={set("email")} autoComplete="email" /></label>
            <label className="ofField">Telefon<input type="tel" value={f.phone} onChange={set("phone")} autoComplete="tel" /></label>
          </div>
          {msg && <div role="alert" className="ofError">{msg}</div>}
          <button type="submit" className="ofBtnNavy" disabled={busy === "billing"}>{busy === "billing" ? "Se salvează…" : "Salvează datele de facturare"} <i>✓</i></button>
        </form>
      )}

      <h3>2. Actele {files.length > 0 && <span className="ofBadge">✓ {files.length} încărcat{files.length === 1 ? "" : "e"}</span>}</h3>
      {docs.length > 0 && (
        <ul className="ofDocs">
          {docs.map((d) => <li key={d.label}><i>·</i><span>{d.label}{d.optional ? " (dacă există)" : ""}</span></li>)}
        </ul>
      )}
      {files.length > 0 && <p className="ofMuted">Încărcate: {files.join(", ")}</p>}
      <input ref={input} type="file" multiple hidden accept=".pdf,.jpg,.jpeg,.png,.heic,.webp,.doc,.docx,.zip" onChange={(e) => upload(e.target.files)} />
      <button type="button" className="ofBtnGhost" disabled={busy === "files"} onClick={() => input.current?.click()}>{busy === "files" ? "Se încarcă…" : files.length ? "Încarcă și alte acte" : "Încarcă actele"}</button>
      <p className="ofMuted">PDF, poze (JPG, PNG, HEIC), Word sau arhivă ZIP, cel mult 40 MB fiecare. Poți reveni oricând la acest link ca să adaugi acte.</p>
      {upMsg && <div role={upMsg.ok ? "status" : "alert"} className={upMsg.ok ? "ofBanner" : "ofError"}>{upMsg.text}</div>}
    </section>
  );
}
