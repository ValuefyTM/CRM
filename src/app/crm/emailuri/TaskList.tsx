// The open tasks from the emails received (server component): the bank's logo, the request, how long it has waited
// (red after 2 working hours), who opened it; a click opens it (a bank order: "Comandă nouă", filled in).
import { fileSrc } from "@/lib/files";
import { lastReminder, type OpenTask } from "@/lib/mail-rules";
import { TaskAssign, type AssignPerson } from "./TaskAssign";

const age = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  return m < 60 ? `de ${m} min` : m < 1440 ? `de ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `de ${Math.floor(m / 1440)} ${Math.floor(m / 1440) === 1 ? "zi" : "zile"}`;
};

/** `people`: who a task may be given to (the dropdown before "Procesează"); without it the row only says whose it is. */
export function TaskList({ tasks, base, title, people }: { tasks: OpenTask[]; base: string; title?: string; people?: AssignPerson[] }) {
  return (
    <section className="card tkCard">
      {title && <div className="cardHead"><h2>{title}</h2><span className="pill pillErr"><i />{tasks.length} {tasks.length === 1 ? "urgent" : "urgente"}</span></div>}
      <ul className="tkList">
        {tasks.map((t) => {
          const late = !!lastReminder(t.created_at);
          const logo = fileSrc(t.bank_logo);
          return (
            <li key={t.id} className={`tkRow${late ? " late" : ""}`}>
              <a className="tkMain" href={`${base}/emailuri/task/${t.id}`}>
                <span className="tkLogo">{logo ? <img src={logo} alt="" /> : <b>{(t.bank_code || t.bank_name || "✉").slice(0, 3)}</b>}</span>
                <span className="tkTxt"><b>{t.title}</b><small>{t.kind === "bank_order" ? "Procesare comandă" : "Task din email"} · primit {age(t.created_at)}{t.opened_name ? ` · deschis de ${t.opened_name}` : ""}{t.assigned_name ? ` · alocată lui ${t.assigned_name}` : ""}</small></span>
              </a>
              {people ? <TaskAssign id={t.id} value={t.assigned_to} people={t.assigned_to && !people.some((p) => p.id === t.assigned_to) ? [...people, { id: t.assigned_to, name: t.assigned_name ?? "—" }] : people} />
                : t.assigned_name ? <span className="pill pillInfo tkWho"><i />{t.assigned_name}</span> : null}
              <a className="tkGo" href={`${base}/emailuri/task/${t.id}`}>{t.kind === "bank_order" ? "Procesează →" : "Deschide →"}</a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
