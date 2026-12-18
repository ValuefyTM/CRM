-- The billing details the client fills in after accepting an offer (person or company), kept on the order until
-- the team processes it: the report and the contract are then made from them.
ALTER TABLE orders ADD COLUMN billing_json TEXT;
ALTER TABLE orders ADD COLUMN billing_at TEXT;
