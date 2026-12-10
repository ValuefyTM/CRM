// Server-only: the bell in the CRM's top bar. No table of its own: the notifications come from what is already
// recorded (team messages, the report journal, inspection tasks, orders), for the last 30 days, without the user's
// own actions. What came after the user last opened the bell is new.
import { can, type WithPerms } from "./perms";
import { orderCode } from "./order-labels";
import { alertHits, describe } from "./alerts";
import { lastReminder, openTasks } from "./mail-rules";
import { termNotices } from "./expert-cases";

export type Notice = { id: string; at: string; kind: "message" | "team" | "review" | "verified" | "back" | "inspection" | "order" | "collect" | "alert"; title: string; sub: string; href: string;
  /** also sent by email (a configurable alert with the email tick) */
  email?: boolean;
  /** an important one, shown pale red in the list (the orders are always so) */
  hot?: boolean };

const DAYS = 30;
const num = (n: string | null) => (n ? `nr. ${n}` : "fără număr");

export async function notificationsFor(db: D1Database, u: WithPerms & { id: string; name: string; email: string }, base: string) {
  const since = new Date(Date.now() - DAYS * 86400000).toISOString();
  const me = await db.prepare("SELECT notif_seen_at FROM users WHERE id = ?").bind(u.id).first<{ notif_seen_at: string | null }>().catch(() => null);
  const seen = me?.notif_seen_at ?? null;
  const rep = (id: string) => `${base}/rapoarte/${id}`;

  // Tasks from the emails received (Emailuri primite), for the people their rule names: at arrival, then a reminder
  // every 2 working hours (8:00–18:00) while nobody has processed them (bell, push, email).
  const tasks = await openTasks(db, u).catch(() => []);
  const taskItems: Notice[] = tasks.flatMap((t) => {
    const href = `${base}/emailuri/task/${t.id}`;
    // given to one person: the others keep seeing it on the dashboard, but only that person is notified from then on
    // (the news of the allocation, then the reminders counted from it)
    if (t.assigned_to && t.assigned_to !== u.id) return [];
    if (t.assigned_to) {
      const at = t.assigned_at ?? t.created_at, again = lastReminder(at);
      const mine: Notice = { id: `t${t.id}a${at}`, at, kind: "order", title: `Ți-a fost alocată: ${t.title}`, sub: t.kind === "bank_order" ? "Comandă de procesat · din emailul băncii" : "Task din email", href, email: true };
      if (!again) return [mine];
      const hh = Math.round((again.at - Date.parse(at)) / 3600e3);
      return [mine, { id: `t${t.id}a${at}r${again.k}`, at: new Date(again.at).toISOString(), kind: "alert", title: `Reamintire: ${t.title}`, sub: `Alocată ție, neprocesată de ${hh} ${hh === 1 ? "oră" : "ore"}`, href, email: true }];
    }
    const due = lastReminder(t.created_at);
    const first: Notice = { id: `t${t.id}`, at: t.created_at, kind: "order", title: t.title, sub: t.kind === "bank_order" ? "Task urgent de procesare · din emailul băncii" : "Task din email", href, email: true };
    if (!due) return [first];
    const h = Math.round((due.at - Date.parse(t.created_at)) / 3600e3);
    return [first, { id: `t${t.id}r${due.k}`, at: new Date(due.at).toISOString(), kind: "alert", title: `Reamintire: ${t.title}`, sub: `Neprocesat de ${h} ${h === 1 ? "oră" : "ore"}${t.opened_name ? ` · deschis de ${t.opened_name}` : ""}`, href, email: true }];
  });

  // Expertize judiciare: the expert's own terms that are near (7, 3, 1 day before, on the day, overdue).
  const terms = await termNotices(db, u).catch(() => []);
  const [msgs, log, insp, orders, rules, resent] = await Promise.all([
    // Messages from the others on the reports the user is in the team of.
    db.prepare(`SELECT m.id, m.created_at AS at, r.id AS rid, r.number, COALESCE(NULLIF(au.name, ''), m.author_name, m.author_email, 'Cineva') AS who, substr(m.body, 1, 110) AS body
      FROM messages m JOIN reports r ON r.id = m.entity_id AND m.entity = 'report' LEFT JOIN users au ON au.id = m.author_id
      WHERE m.created_at > ?2 AND (m.author_id IS NULL OR m.author_id <> ?1) AND EXISTS (SELECT 1 FROM report_members rm WHERE rm.report_id = r.id AND rm.user_id = ?1)
      ORDER BY m.created_at DESC LIMIT 20`).bind(u.id, since)
      .all<{ id: string; at: string; rid: string; number: string | null; who: string; body: string }>().then((x) => x.results).catch(() => []),
    // The report journal: sent to review (to the verifier), verified or sent back (to the main evaluator).
    db.prepare(`SELECT a.id, a.at, a.action, a.details, r.id AS rid, r.number,
        (SELECT COALESCE(NULLIF(x.name, ''), x.email) FROM users x WHERE a.actor IN ('user:' || x.id, 'staff:' || x.id)) AS who
      FROM audit_log a JOIN reports r ON r.id = a.entity_id
      WHERE a.entity = 'report' AND a.at > ?2 AND a.actor NOT IN ('user:' || ?1, 'staff:' || ?1) AND (
        (a.action IN ('report.review_back', 'report.verified') AND EXISTS (SELECT 1 FROM report_members rm WHERE rm.report_id = r.id AND rm.user_id = ?1 AND rm.role = 'evaluator'))
        OR (a.action = 'report.stage' AND a.details = 'Verificare' AND EXISTS (SELECT 1 FROM report_members rm WHERE rm.report_id = r.id AND rm.user_id = ?1 AND rm.role = 'verifier')))
      ORDER BY a.at DESC LIMIT 20`).bind(u.id, since)
      .all<{ id: number; at: string; action: string; details: string | null; rid: string; number: string | null; who: string | null }>().then((x) => x.results).catch(() => []),
    // Inspections given to the user by someone else.
    db.prepare(`SELECT i.id, i.assigned_at AS at, i.report_id AS rid, r.number, COALESCE(NULLIF(i.address, ''), p.full_address, p.city) AS place,
        (SELECT COALESCE(NULLIF(x.name, ''), x.email) FROM users x WHERE x.id = i.assigned_by) AS who
      FROM inspections i LEFT JOIN reports r ON r.id = i.report_id LEFT JOIN assets a ON a.id = i.asset_id LEFT JOIN crm_properties p ON p.id = a.property_id
      WHERE i.inspector_id = ?1 AND i.assigned_at > ?2 AND (i.assigned_by IS NULL OR i.assigned_by <> ?1) AND i.status <> 'cancelled'
      ORDER BY i.assigned_at DESC LIMIT 10`).bind(u.id, since)
      .all<{ id: string; at: string; rid: string | null; number: string | null; place: string | null; who: string | null }>().then((x) => x.results).catch(() => []),
    // New orders nobody opened yet (for those who process orders).
    can(u, "orders")
      ? db.prepare(`SELECT o.id, o.created_at AS at, o.seq, o.bank_ref, o.source, o.bank, o.client_name AS client
          FROM orders o WHERE o.viewed_at IS NULL AND o.status <> 'cancelled' AND o.created_at > ?1 ORDER BY o.created_at DESC LIMIT 10`).bind(since)
          .all<{ id: string; at: string; seq: number | null; bank_ref: string | null; source: string | null; bank: string | null; client: string | null }>().then((x) => x.results).catch(() => [])
      : Promise.resolve([]),
    // The configurable alerts (Setări → Alerte): inspections done, reports not collected or to invoice, late work…
    alertHits(db, u, since).then((h) => h.map((x) => describe(x, base))).catch((e) => { console.error("alerts", e); return []; }),
    // Sheets sent again by the inspector after completions were asked (to the report's evaluators and to who asked).
    db.prepare(`SELECT a.id, a.at, r.id AS rid, r.number, COALESCE(p.full_address, p.city) AS place,
        (SELECT COALESCE(NULLIF(x.name, ''), x.email) FROM users x WHERE a.actor IN ('user:' || x.id, 'staff:' || x.id)) AS who
      FROM audit_log a JOIN inspections i ON i.id = a.entity_id JOIN reports r ON r.id = i.report_id
      LEFT JOIN assets s ON s.id = i.asset_id LEFT JOIN crm_properties p ON p.id = s.property_id
      WHERE a.entity = 'inspection' AND a.action = 'inspection.resubmit' AND a.at > ?2 AND a.actor NOT IN ('user:' || ?1, 'staff:' || ?1)
        AND (EXISTS (SELECT 1 FROM report_members rm WHERE rm.report_id = r.id AND rm.user_id = ?1 AND rm.role = 'evaluator')
          OR EXISTS (SELECT 1 FROM inspection_revisions v WHERE v.inspection_id = i.id AND v.requested_by = ?1))
      ORDER BY a.at DESC LIMIT 10`).bind(u.id, since)
      .all<{ id: number; at: string; rid: string; number: string | null; place: string | null; who: string | null }>().then((x) => x.results).catch(() => []),
  ]);

  const items: Notice[] = [
    ...msgs.map((m): Notice => ({ id: `m${m.id}`, at: m.at, kind: "message", title: `${m.who} · raport ${num(m.number)}`, sub: m.body, href: rep(m.rid) })),
    ...log.map((l): Notice => {
      const who = l.who ?? "Cineva";
      if (l.action === "report.review_back") return { id: `a${l.id}`, at: l.at, kind: "back", title: `Raportul ${num(l.number)} s-a întors de la verificare`, sub: l.details ? `${who}: ${l.details.slice(0, 110)}` : `de la ${who}`, href: rep(l.rid) };
      if (l.action === "report.verified") return { id: `a${l.id}`, at: l.at, kind: "verified", title: `Raportul ${num(l.number)} a fost verificat`, sub: `de ${who}`, href: rep(l.rid) };
      return { id: `a${l.id}`, at: l.at, kind: "review", title: `Raportul ${num(l.number)} așteaptă verificarea ta`, sub: `trimis de ${who}`, href: rep(l.rid) };
    }),
    ...insp.map((i): Notice => ({
      id: `i${i.id}`, at: i.at, kind: "inspection", title: `Inspecție nouă${i.number ? ` · raport ${num(i.number)}` : ""}`,
      sub: [i.place, i.who && `de la ${i.who}`].filter(Boolean).join(" · "), href: i.rid ? `${rep(i.rid)}?tab=inspectii` : `${base}/agenda-inspectii`,
    })),
    // a new order already told by an alert of Setări → Alerte is not told twice
    ...orders.filter((o) => !rules.some((n) => n.newOrder === o.id)).map((o): Notice => ({
      id: `o${o.id}`, at: o.at, kind: "order", title: `Comandă nouă ${orderCode({ id: o.id, seq: o.seq, bank_ref: o.bank_ref, bank: o.bank, source: o.source ?? undefined })}`,
      sub: [o.client, o.bank].filter(Boolean).join(" · ") || "neprocesată", href: `${base}/comenzi/${o.id}`,
    })),
    ...resent.map((x): Notice => ({
      id: `a${x.id}`, at: x.at, kind: "inspection", title: `Fișa de inspecție completată${x.number ? ` · raport ${num(x.number)}` : ""}`,
      sub: [x.who && `${x.who} a trimis completările`, x.place].filter(Boolean).join(" · "), href: rep(x.rid),
    })),
    ...rules.map((n): Notice => ({ id: n.id, at: n.at, kind: n.kind as Notice["kind"], title: n.title, sub: n.sub, href: n.href, email: n.email, hot: n.tone === "err" })),
    ...taskItems,
    ...terms.map((t): Notice => ({ id: t.id, at: t.at, kind: "alert", title: t.title, sub: t.sub, href: `${base}/expertize/${t.caseId}?tab=termene`, email: t.email })),
  ].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 30);

  return { items, seen, unread: items.filter((n) => !seen || n.at > seen).length };
}

export async function markSeen(db: D1Database, userId: string) {
  await db.prepare("UPDATE users SET notif_seen_at = ? WHERE id = ?").bind(new Date().toISOString(), userId).run();
}
