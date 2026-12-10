"use client";
// The person a task from a bank's email is given to: picked on the task's row, saved at once.
import { useState } from "react";
import { useRouter } from "next/navigation";

export type AssignPerson = { id: string; name: string };

export function TaskAssign({ id, value, people }: { id: string; value: string | null; people: AssignPerson[] }) {
  const router = useRouter();
  const [v, setV] = useState(value ?? "");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const save = async (next: string) => {
    const before = v;
    setV(next); setBusy(true); setBad("");
    const r = await fetch(`/api/crm/mail-tasks/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "assign", user: next || null }) }).catch(() => null);
    const d = (await r?.json().catch(() => null)) as { error?: string } | null;
    setBusy(false);
    if (!r?.ok) { setV(before); setBad(d?.error ?? "Nu am putut salva."); return; }
    router.refresh();
  };
  return (
    <select className={`select tkAssign${v ? " set" : ""}`} value={v} disabled={busy} onChange={(e) => save(e.target.value)} aria-label="Alocă unei persoane"
      title={bad || (v ? "Doar persoana aleasă primește notificările pentru această comandă" : "Alocă unei persoane: doar ea va mai primi notificările")}>
      <option value="">Nealocată · anunță pe toți</option>
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}
