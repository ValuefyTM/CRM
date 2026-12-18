import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fmtDate, staffPage } from "@/lib/guard";
import { niceName } from "@/lib/labels";
import { CrmShell } from "@/components/CrmShell";
import { SettingsTabs } from "../SettingsTabs";
import { getOdConfig, odOrphans, odReports, onedriveConfigured } from "@/lib/onedrive";
import { OdImport } from "./OdImport";

export const metadata: Metadata = { title: "Import OneDrive | CRM VALUEFY" };
export const dynamic = "force-dynamic";

/** The working folders kept in OneDrive, matched with the reports issued by VALUEFY; the owner picks which to bring in. */
export default async function OneDrivePage() {
  const { db, user, base } = await staffPage("settings");
  if (user.role !== "owner") notFound();
  const [rows, orphans, config, ready] = await Promise.all([odReports(db), odOrphans(db), getOdConfig(db), onedriveConfigured()]);
  return (
    <CrmShell user={user} base={base} active="settings" title="Setări" subtitle="Dosarele de lucru din OneDrive, aduse în dosarele rapoartelor">
      <SettingsTabs base={base} active="onedrive" user={user} />
      <section className="card">
        <h2>Import din OneDrive</h2>
        <p className="hint">Pentru fiecare raport emis de VALUEFY se caută în OneDrive folderul cu numărul raportului și numele clientului. Bifezi rapoartele dorite, iar CRM-ul copiază în fundal:
          <b> pozele și actele pe bun</b>, <b>raportul în Word</b>, <b>grila în Excel</b> și <b>raportul final PDF</b> (cel semnat, dacă există). CV-urile, recipisele, ofertele și celelalte fișiere rămân doar în OneDrive.
          OneDrive este doar citit: nimic nu se șterge și nu se mută acolo. Ce există deja în dosarul raportului nu se copiază a doua oară.</p>
      </section>
      <OdImport base={base} config={config} ready={ready} orphans={orphans.map((o) => ({ id: o.id, name: o.name, size: o.size_bytes, note: o.match_note }))}
        rows={rows.map((r) => ({ report_id: r.report_id, number: r.number, client: niceName(r.client ?? "") || null, bank: r.bank, date: r.report_date ? fmtDate(r.report_date) : null, docs: r.docs,
          folder_id: r.folder_id, folder: r.folder, size: r.size_bytes, match: r.match, note: r.match_note, fstatus: r.fstatus, done: r.files_done, skipped: r.files_skip, error: r.error }))} />
    </CrmShell>
  );
}
