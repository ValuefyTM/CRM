import { err, json, staffApi } from "@/lib/api";
import { bucket } from "@/lib/orders";
import { importPass, previewFolder, queueFolders, saveOdConfig, scanOneDrive, setFolderReport } from "@/lib/onedrive";

/** The import from OneDrive (owner): `{ action: "config" | "scan" | "queue" | "report" | "preview" | "run", … }`. */
export async function POST(req: Request) {
  const a = await staffApi("settings", true);
  if ("res" in a) return a.res;
  if (a.user.role !== "owner") return err("Doar proprietarul.", 403);
  const b = await json(req);
  const s = (k: string) => (typeof b[k] === "string" ? (b[k] as string) : "");
  switch (b.action) {
    case "config": return Response.json({ ok: true, config: await saveOdConfig(a.db, a.user.id, { user: s("user"), path: s("path") }) });
    case "scan": { const r = await scanOneDrive(a.db, a.user.id); return r.ok ? Response.json(r) : err(r.error); }
    case "queue": {
      const ids = (Array.isArray(b.ids) ? b.ids : []).filter((x): x is string => typeof x === "string").slice(0, 2000);
      if (!ids.length) return err("Bifează cel puțin un raport.");
      return Response.json({ ok: true, queued: await queueFolders(a.db, a.user.id, ids) });
    }
    case "report": { const r = await setFolderReport(a.db, s("folder"), s("number")); return r.ok ? Response.json(r) : err(r.error); }
    case "preview": { const r = await previewFolder(a.db, s("folder")); return r.ok ? Response.json(r) : err(r.error); }
    case "run": return Response.json({ ok: true, ...(await importPass(a.db, await bucket(), 25000, 30)) });
  }
  return err("Acțiune necunoscută.");
}
