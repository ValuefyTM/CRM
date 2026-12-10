-- Task-urile din emailurile băncilor (comenzi BRD / BCR) pot fi alocate unei singure persoane: de atunci doar ea
-- primește notificările (clopoțel, telefon, email); task-ul rămâne afișat tuturor, cu numele celui alocat.
ALTER TABLE mail_tasks ADD COLUMN assigned_to TEXT REFERENCES users(id);
ALTER TABLE mail_tasks ADD COLUMN assigned_at TEXT;
ALTER TABLE mail_tasks ADD COLUMN assigned_by TEXT REFERENCES users(id);
