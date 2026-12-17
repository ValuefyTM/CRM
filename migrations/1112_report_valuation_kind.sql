-- Tipul evaluării (EPI / EBM) și scopul, completate din datele raportului acolo unde lipsesc sau nu se potrivesc cu bunul
-- (rapoarte aduse din vechiul CRM fără „tip evaluare”). Monitorizarea ANEVAR pune raportul pe specializare după acest tip.
-- Bun mobil = categoria „BUN MOBIL” (autovehicule, utilaje), fără accesoriile trecute pe lângă un imobil.

-- 1. fără tip: după bunurile raportului; fără bunuri, dar cu bancă destinatar: proprietate imobiliară
UPDATE reports SET valuation_types = CASE
    WHEN EXISTS (SELECT 1 FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = reports.id AND p.category = 'BUN MOBIL' AND upper(COALESCE(p.type, '')) <> 'ACCESORIU')
      THEN CASE WHEN EXISTS (SELECT 1 FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = reports.id AND NOT (p.category = 'BUN MOBIL' AND upper(COALESCE(p.type, '')) <> 'ACCESORIU'))
        THEN 'EPI,EBM' ELSE 'EBM' END
    ELSE 'EPI' END
  WHERE COALESCE(valuation_types, '') = '' AND status <> 'cancelled'
    AND (EXISTS (SELECT 1 FROM assets a WHERE a.report_id = reports.id)
      OR recipient_id IN (SELECT id FROM entities WHERE kind IN ('bank', 'ifn')));

-- 2. trecut EPI, dar toate bunurile sunt mobile: EBM
UPDATE reports SET valuation_types = 'EBM'
  WHERE valuation_types = 'EPI' AND status <> 'cancelled'
    AND EXISTS (SELECT 1 FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = reports.id AND p.category = 'BUN MOBIL' AND upper(COALESCE(p.type, '')) <> 'ACCESORIU')
    AND NOT EXISTS (SELECT 1 FROM assets a JOIN crm_properties p ON p.id = a.property_id WHERE a.report_id = reports.id AND NOT (p.category = 'BUN MOBIL' AND upper(COALESCE(p.type, '')) <> 'ACCESORIU'));

-- 3. fără scop, cu bancă sau IFN ca destinatar: garantare bancară
UPDATE reports SET purpose = 'Garantare bancară'
  WHERE COALESCE(purpose, '') = '' AND status <> 'cancelled' AND recipient_id IN (SELECT id FROM entities WHERE kind IN ('bank', 'ifn'));
