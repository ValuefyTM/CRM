-- Inspecțiile din UVALO ale căror poze nu s-au copiat integral (sincronizarea automată nu avea acces la stocare)
-- se reiau la următoarea sincronizare, oricât de vechi ar fi: sunt marcate „se copiază”, stare fără limită de vechime.
UPDATE inspections SET uvalo_error = 'Fotografiile se copiază din UVALO.'
  WHERE uvalo_error = 'Stocarea fișierelor nu este disponibilă.' AND uvalo_id IS NOT NULL AND status = 'done';
