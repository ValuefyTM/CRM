"use client";
// The kind of property as a filter of the reports list: choosing one sends the filter form at once.
export function TypeFilter({ value, options }: { value: string; options: [value: string, label: string, count: number][] }) {
  return (
    <label className="fsel" data-on={value ? "" : undefined}>
      <span>Tipul proprietății</span>
      <select name="tip" defaultValue={value} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
        <option value="">Toate</option>
        {options.map(([v, l, n]) => <option key={v} value={v}>{l} ({n.toLocaleString("ro-RO")})</option>)}
      </select>
    </label>
  );
}
