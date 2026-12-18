-- Import din OneDrive (Setări › Import OneDrive): folderele de lucru din OneDrive potrivite cu rapoartele emise de
-- VALUEFY; pentru cele alese, pozele și actele se copiază pe bun, iar raportul în Word, grila în Excel și PDF-ul final
-- în dosarul raportului. OneDrive se citește doar.
CREATE TABLE IF NOT EXISTS od_folders (
  id          TEXT PRIMARY KEY,              -- id-ul folderului în OneDrive
  drive_id    TEXT NOT NULL,
  name        TEXT NOT NULL,
  size_bytes  INTEGER,
  modified_at TEXT,
  number      TEXT,                          -- numărul raportului din numele folderului („2773BRD - DUMA LIGIA” → 2773)
  code        TEXT,                          -- codul din nume (BRD, BCR, UCB…)
  client      TEXT,                          -- numele clientului din nume
  report_id   TEXT REFERENCES reports(id),   -- raportul potrivit
  match       TEXT NOT NULL DEFAULT 'none',  -- sure | guess | none | manual
  match_note  TEXT,
  status      TEXT NOT NULL DEFAULT 'new',   -- new | queued | importing | done | error
  files_done  INTEGER NOT NULL DEFAULT 0,
  files_skip  INTEGER NOT NULL DEFAULT 0,
  error       TEXT,
  queued_by   TEXT REFERENCES users(id),
  queued_at   TEXT,
  done_at     TEXT,
  scanned_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_od_folders_report ON od_folders(report_id);
CREATE INDEX IF NOT EXISTS idx_od_folders_status ON od_folders(status, queued_at);

-- Fișierele unui folder ales pentru import: ce este fiecare și unde a ajuns.
CREATE TABLE IF NOT EXISTS od_files (
  id         TEXT PRIMARY KEY,               -- id-ul fișierului în OneDrive
  folder_id  TEXT NOT NULL REFERENCES od_folders(id),
  path       TEXT NOT NULL,                  -- calea în folder („Poze/IMG_1.jpg”)
  size_bytes INTEGER,
  kind       TEXT NOT NULL,                  -- photo | act | word | grid | final | skip
  status     TEXT NOT NULL DEFAULT 'todo',   -- todo | done | skip | error
  note       TEXT,                           -- de ce a fost sărit / eroarea
  doc_id     TEXT,                           -- report_documents.id
  done_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_od_files_folder ON od_files(folder_id, status);
