-- Contractele clasice cu un singur raport, la care prețul a fost completat pe contract dar raportul a rămas fără onorariu:
-- raportul primește prețul contractului (Monitorizarea ANEVAR, Facturarea și Borderourile citesc onorariul raportului).
-- Doar rapoartele fără factură; comanda raportului urmează.
UPDATE orders SET fee = (SELECT k.fee FROM reports r JOIN contracts k ON k.id = r.contract_id WHERE r.order_id = orders.id AND r.status <> 'cancelled' LIMIT 1),
    fee_net = CASE WHEN share IS NOT NULL THEN ROUND((SELECT k.fee FROM reports r JOIN contracts k ON k.id = r.contract_id WHERE r.order_id = orders.id AND r.status <> 'cancelled' LIMIT 1) * share, 2) END
  WHERE COALESCE(fee, 0) = 0 AND id IN (
    SELECT r.order_id FROM reports r JOIN contracts k ON k.id = r.contract_id
    WHERE k.kind = 'classic' AND k.fee > 0 AND r.status <> 'cancelled' AND COALESCE(r.fee, 0) = 0 AND r.invoice_id IS NULL AND r.billed_outside_at IS NULL AND r.order_id IS NOT NULL
      AND (SELECT COUNT(*) FROM reports x WHERE x.contract_id = k.id AND x.status <> 'cancelled') = 1);
UPDATE reports SET fee = (SELECT k.fee FROM contracts k WHERE k.id = reports.contract_id)
  WHERE status <> 'cancelled' AND COALESCE(fee, 0) = 0 AND invoice_id IS NULL AND billed_outside_at IS NULL
    AND contract_id IN (SELECT k.id FROM contracts k WHERE k.kind = 'classic' AND k.fee > 0
      AND (SELECT COUNT(*) FROM reports x WHERE x.contract_id = k.id AND x.status <> 'cancelled') = 1);
