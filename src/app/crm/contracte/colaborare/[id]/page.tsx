import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fmtDate, staffPage } from "@/lib/guard";
import { niceName } from "@/lib/labels";
import { lei, REPORT_STATUS } from "@/lib/reports";
import { COLLAB_PAGE, collabOrders, getCollaboration } from "@/lib/contracts";
import { orderCode, propertyLabel } from "@/lib/order-labels";
import { isAdmin } from "@/lib/users";
import { can } from "@/lib/perms";
import { CrmShell } from "@/components/CrmShell";
import { ClickRow } from "@/components/ClickRow";

export const metadata: Metadata = { title: "Colaborare | CRM VALUEFY" };
export const dynamic = "force-dynamic";

/** One collaboration (a partner valuation firm): its orders, by year. The money is the administrators' (the button to the situation too). */
export default async function CollabPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ an?: string; q?: string; page?: string }> }) {
  const { db, user, base } = await staffPage("contracts");
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const c = await getCollaboration(db, id);
  if (!c) notFound();
  const admin = isAdmin(user);
  const { rows, total, years, page } = await collabOrders(db, id, { an: sp.an, q: sp.q, page: Number(sp.page) || 1 });
  const here = `${base}/contracte/colaborare/${id}`;
  const link = (ch: { an?: string; q?: string; page?: string }) => {
    const n = { an: sp.an, q: sp.q, page: undefined as string | undefined, ...ch };
    const qs = Object.entries(n).filter(([, v]) => v).map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join("&");
    return `${here}${qs ? `?${qs}` : ""}`;
  };
  const pages = Math.max(1, Math.ceil(total / COLLAB_PAGE));
  const all = years.reduce((s, y) => s + y.n, 0);
  const orders = can(user, "orders");
  return (
    <CrmShell back={{ href: `${base}/contracte?tip=colaborare`, label: "Colaborări" }} user={user} base={base} active="contracts" title={niceName(c.firm)}
      subtitle={[c.number ? `acord de colaborare nr. ${c.number}` : "acord de colaborare", c.signed_on && fmtDate(c.signed_on), c.share != null && `cota VALUEFY ${Math.round(c.share * 100)}%`].filter(Boolean).join(" · ")}
      actions={<><a className="btn btnGhost btnSm" href={`${base}/clienti/${c.firm_id}`}>Fișa firmei</a>{admin && <a className="btn btnGold btnSm" href={`${here}/situatie`}>Situație financiară →</a>}</>}>
      <section className="card repFilters">
        <form className="filterBar" method="get" action={here}>
          {sp.an && <input type="hidden" name="an" value={sp.an} />}
          <span className="segment ibStates ordStates" role="group" aria-label="Anul">
            <a href={link({ an: undefined })} aria-current={!sp.an ? "page" : undefined}>Toate <small>{all.toLocaleString("ro-RO")}</small></a>
            {years.map((y) => <a key={y.y} href={link({ an: y.y })} aria-current={sp.an === y.y ? "page" : undefined}>{y.y} <small>{y.n.toLocaleString("ro-RO")}</small></a>)}
          </span>
          <input className="search" name="q" defaultValue={sp.q ?? ""} placeholder="Caută client, adresă, nr. comandă sau raport… ↵" aria-label="Caută" />
        </form>
      </section>
      <section className="card repCard">
        <div className="cardHead"><h2>Comenzi</h2><span className="muted">{total.toLocaleString("ro-RO")} {total === 1 ? "comandă" : "comenzi"}</span></div>
        {rows.length === 0 ? <div className="empty">{sp.q ? "Nicio comandă pentru căutarea asta." : "Nicio comandă pe această colaborare."}</div> : (
          <div className="tableWrap">
            <table className="table">
              <thead><tr><th>Comandă</th><th>Client</th><th>Ce se evaluează</th><th>Raport</th>
                {admin && <><th style={{ textAlign: "right" }}>Onorariu</th><th style={{ textAlign: "right" }}>Comision VALUEFY</th><th style={{ textAlign: "right" }}>Rămas partener</th><th>Încasat</th></>}</tr></thead>
              <tbody>
                {rows.map((o) => {
                  const href = orders ? `${base}/comenzi/${o.id}` : o.report_id ? `${base}/rapoarte/${o.report_id}` : undefined;
                  const st = o.report_status ? REPORT_STATUS[o.report_status] : null;
                  const ours = o.fee_net ?? (o.fee != null && c.share != null ? Math.round(o.fee * c.share * 100) / 100 : null);
                  const cells = (
                    <>
                      <td>{href ? <a className="rowLink" href={href}><b className="mono">{orderCode({ id: o.id, seq: o.seq, bank_ref: o.bank_ref, source: o.source ?? undefined })}</b></a> : <b className="mono">{orderCode({ id: o.id, seq: o.seq, bank_ref: o.bank_ref, source: o.source ?? undefined })}</b>}
                        <div className="muted">{fmtDate(o.day)}</div></td>
                      <td><b>{niceName(o.client ?? "") || "—"}</b></td>
                      <td>{[o.property_type ? propertyLabel(o.property_type) : null, o.place].filter(Boolean).join(" · ") || <span className="muted">—</span>}</td>
                      <td>{o.status === "cancelled" ? <span className="pill pillErr"><i />Comandă anulată</span>
                        : o.report_id ? <><a className="link" href={`${base}/rapoarte/${o.report_id}`}>{o.report_number ? `nr. ${o.report_number}` : "fără număr"}</a>{st && <span className={`pill ${st[1]}`} style={{ marginLeft: 6 }}><i />{st[0]}</span>}</>
                        : <span className="muted">fără raport</span>}</td>
                      {admin && <>
                        <td style={{ textAlign: "right" }} className="mono num">{lei(o.fee)}</td>
                        <td style={{ textAlign: "right" }} className="mono num">{lei(ours)}</td>
                        <td style={{ textAlign: "right" }} className="mono num">{o.fee != null && ours != null ? lei(Math.round((o.fee - ours) * 100) / 100) : "—"}</td>
                        <td>{o.paid ? <span className="pill pillOk"><i />Da</span> : <span className="muted">nu</span>}</td>
                      </>}
                    </>
                  );
                  return href ? <ClickRow key={o.id} href={href}>{cells}</ClickRow> : <tr key={o.id}>{cells}</tr>;
                })}
              </tbody>
            </table>
          </div>
        )}
        {pages > 1 && (
          <div className="actions" style={{ justifyContent: "space-between", padding: "0 16px 14px" }}>
            <span className="muted">Pagina {page} din {pages}</span>
            <span className="actions">
              {page > 1 && <a className="btn btnGhost btnSm" href={link({ page: String(page - 1) })}>← Înapoi</a>}
              {page < pages && <a className="btn btnGhost btnSm" href={link({ page: String(page + 1) })}>Înainte →</a>}
            </span>
          </div>
        )}
      </section>
    </CrmShell>
  );
}
