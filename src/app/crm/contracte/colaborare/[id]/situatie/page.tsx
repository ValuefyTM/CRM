import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { fmtDate, staffPage } from "@/lib/guard";
import { niceName } from "@/lib/labels";
import { collabMoney, getCollaboration, type CollabMoney } from "@/lib/contracts";
import { isAdmin } from "@/lib/users";
import { CrmShell } from "@/components/CrmShell";

export const metadata: Metadata = { title: "Situație colaborare | CRM VALUEFY" };
export const dynamic = "force-dynamic";

const lei = (n: number) => `${Math.round(n).toLocaleString("ro-RO")} lei`;
const short = (n: number) => (n >= 1000 ? `${(n / 1000).toLocaleString("ro-RO", { maximumFractionDigits: n >= 100000 ? 0 : 1 })}k` : String(Math.round(n)));
const pct = (a: number, b: number) => (b ? `${Math.round(a / b * 100)}%` : "—");
const MONTHS = ["ian", "feb", "mar", "apr", "mai", "iun", "iul", "aug", "sep", "oct", "noi", "dec"];
const ZERO: CollabMoney = { k: "", orders: 0, fee: 0, ours: 0, partner: 0, paidFee: 0, paidOurs: 0, noFee: 0 };

/** The money of one collaboration, for owners and administrators only: per year and per month, what was contracted,
 * VALUEFY's commission, what stays with the partner, and how much of the commission was collected. */
export default async function CollabMoneyPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ an?: string }> }) {
  const { db, user, base } = await staffPage("contracts");
  if (!isAdmin(user)) notFound();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  const c = await getCollaboration(db, id);
  if (!c) notFound();
  const { years, months } = await collabMoney(db, id);
  const here = `${base}/contracte/colaborare/${id}`;
  const year = years.some((y) => y.k === sp.an) ? sp.an! : years.at(-1)?.k ?? String(new Date().getFullYear());
  const y = years.find((x) => x.k === year) ?? { ...ZERO, k: year };
  const all = years.reduce((s, x) => ({ ...s, orders: s.orders + x.orders, fee: s.fee + x.fee, ours: s.ours + x.ours, partner: s.partner + x.partner, paidFee: s.paidFee + x.paidFee, paidOurs: s.paidOurs + x.paidOurs, noFee: s.noFee + x.noFee }), ZERO);
  const byMonth = MONTHS.map((label, i) => ({ label, ...(months.find((m) => m.k === `${year}-${String(i + 1).padStart(2, "0")}`) ?? ZERO) }));
  const maxY = Math.max(1, ...years.map((x) => x.fee)), maxM = Math.max(1, ...byMonth.map((m) => m.fee));
  const kpis: [string, string, string, string][] = [
    [`Onorarii contractate ${year}`, lei(y.fee), "var(--ink)", `${y.orders.toLocaleString("ro-RO")} comenzi · fără TVA`],
    ["Comision VALUEFY", lei(y.ours), "var(--acc-ink)", `${pct(y.ours, y.fee)} din onorarii`],
    ["Rămas partener", lei(y.partner), "var(--info)", `${pct(y.partner, y.fee)} din onorarii`],
    ["Comision încasat", lei(y.paidOurs), "var(--ok)", `${pct(y.paidOurs, y.ours)} · de încasat ${lei(y.ours - y.paidOurs)}`],
  ];
  return (
    <CrmShell back={{ href: here, label: niceName(c.firm) }} user={user} base={base} active="contracts" title={`Situație financiară · ${niceName(c.firm)}`}
      subtitle={[c.number ? `acord nr. ${c.number}` : "acord de colaborare", c.signed_on && fmtDate(c.signed_on), c.share != null && `cota VALUEFY ${Math.round(c.share * 100)}%`, "vizibilă doar administratorilor"].filter(Boolean).join(" · ")}
      actions={<a className="btn btnGhost btnSm" href={here}>Comenzile colaborării</a>}>
      {years.length === 0 ? <section className="card"><div className="empty">Nicio comandă pe această colaborare încă.</div></section> : (
        <>
          <nav className="segment ibStates ordStates cmYears" aria-label="Anul">
            {years.map((x) => <a key={x.k} href={`${here}/situatie?an=${x.k}`} aria-current={x.k === year ? "page" : undefined}>{x.k}</a>)}
          </nav>
          <div className="dbKpis ibKpis">
            {kpis.map(([l, n, col, foot]) => (
              <div key={l} className="dbKpi"><span className="dbKpiLabel"><i style={{ background: col }} />{l}</span><b className="ctKpiMoney">{n}</b><small className="ctKpiFoot">{foot}</small></div>
            ))}
          </div>

          <div className="cmGrid">
            <section className="card">
              <div className="cardHead"><h2>Pe luni, {year}</h2>
                <span className="cmLegend"><i className="ours" />Comision VALUEFY<i className="partner" />Rămas partener</span></div>
              <div className="cmCols" role="img" aria-label={`Onorariile contractate pe luni în ${year}, împărțite între VALUEFY și partener`}>
                {byMonth.map((m) => (
                  <div key={m.label} className="cmCol" title={m.fee ? `${m.label} ${year}: ${lei(m.fee)} contractat · VALUEFY ${lei(m.ours)} · partener ${lei(m.partner)} · ${m.orders} comenzi` : `${m.label} ${year}: nimic`}>
                    <small className="cmVal" title="total contractat">{m.fee ? short(m.fee) : ""}</small>
                    <div className="cmBar" style={{ height: `${Math.max(m.fee ? 2 : 0, m.fee / maxM * 100)}%` }}>
                      {/* the amount inside each part, when the part is tall enough to hold it (the column is about 180 px at the maximum) */}
                      <i className="partner" style={{ flexGrow: m.partner }}>{m.partner / maxM * 180 >= 16 ? short(m.partner) : ""}</i>
                      <i className="ours" style={{ flexGrow: m.ours }}>{m.ours / maxM * 180 >= 16 ? short(m.ours) : ""}</i>
                    </div>
                    <span>{m.label}</span>
                  </div>
                ))}
              </div>
            </section>

            <section className="card">
              <div className="cardHead"><h2>Pe ani</h2><span className="muted">total {lei(all.fee)}</span></div>
              <ul className="cmYearsList">
                {years.map((x) => (
                  <li key={x.k}>
                    <a href={`${here}/situatie?an=${x.k}`} aria-current={x.k === year ? "true" : undefined}>
                      <span className="cmYearHead"><b>{x.k}</b><span className="mono num">{lei(x.fee)}</span></span>
                      <span className="cmTrack"><span className="cmFill" style={{ width: `${x.fee / maxY * 100}%` }}><i className="ours" style={{ flexGrow: x.ours }}>{x.fee / maxY >= 0.45 ? short(x.ours) : ""}</i><i className="partner" style={{ flexGrow: x.partner }}>{x.fee / maxY >= 0.45 ? short(x.partner) : ""}</i></span></span>
                      <small>VALUEFY {lei(x.ours)} · partener {lei(x.partner)} · {x.orders.toLocaleString("ro-RO")} comenzi</small>
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          </div>

          <section className="card repCard">
            <div className="cardHead"><h2>Totaluri pe ani</h2></div>
            <div className="tableWrap">
              <table className="table">
                <thead><tr><th>An</th><th style={{ textAlign: "right" }}>Comenzi</th><th style={{ textAlign: "right" }}>Onorarii contractate</th><th style={{ textAlign: "right" }}>Comision VALUEFY</th>
                  <th style={{ textAlign: "right" }}>Rămas partener</th><th style={{ textAlign: "right" }}>Comision încasat</th><th style={{ textAlign: "right" }}>De încasat</th></tr></thead>
                <tbody>
                  {[...years].reverse().map((x) => (
                    <tr key={x.k}><td><a className="link" href={`${here}?an=${x.k}`}><b>{x.k}</b></a>{x.noFee > 0 && <div className="muted">{x.noFee} fără onorariu</div>}</td>
                      <td style={{ textAlign: "right" }} className="mono num">{x.orders.toLocaleString("ro-RO")}</td><td style={{ textAlign: "right" }} className="mono num">{lei(x.fee)}</td>
                      <td style={{ textAlign: "right" }} className="mono num">{lei(x.ours)}</td><td style={{ textAlign: "right" }} className="mono num">{lei(x.partner)}</td>
                      <td style={{ textAlign: "right" }} className="mono num">{lei(x.paidOurs)}</td><td style={{ textAlign: "right" }} className="mono num">{lei(x.ours - x.paidOurs)}</td></tr>
                  ))}
                </tbody>
                {years.length > 1 && (
                  <tfoot><tr><th>Total</th><th style={{ textAlign: "right" }} className="mono num">{all.orders.toLocaleString("ro-RO")}</th><th style={{ textAlign: "right" }} className="mono num">{lei(all.fee)}</th>
                    <th style={{ textAlign: "right" }} className="mono num">{lei(all.ours)}</th><th style={{ textAlign: "right" }} className="mono num">{lei(all.partner)}</th>
                    <th style={{ textAlign: "right" }} className="mono num">{lei(all.paidOurs)}</th><th style={{ textAlign: "right" }} className="mono num">{lei(all.ours - all.paidOurs)}</th></tr></tfoot>
                )}
              </table>
            </div>
            <p className="hint" style={{ padding: "0 16px 14px" }}>Sume fără TVA, pe anul comenzii; comenzile anulate nu intră. „Încasat” înseamnă raport bifat „Achitat” sau factură plătită. Pentru comenzile aduse din vechiul CRM încasarea nu a fost adusă, deci apar ca neîncasate.</p>
          </section>
        </>
      )}
    </CrmShell>
  );
}
