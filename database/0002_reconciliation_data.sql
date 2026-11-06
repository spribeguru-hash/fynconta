ALTER TABLE fynconta.bank_statements
    ADD COLUMN IF NOT EXISTS presentation JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE fynconta.ledger_imports
    ADD COLUMN IF NOT EXISTS source_sha256 CHAR(64),
    ADD COLUMN IF NOT EXISTS opening_balance NUMERIC(20, 2),
    ADD COLUMN IF NOT EXISTS closing_balance NUMERIC(20, 2);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fynconta_ledger_import_hash
    ON fynconta.ledger_imports (account_number, source_sha256);

CREATE UNIQUE INDEX IF NOT EXISTS uq_fynconta_adjustment_movement
    ON fynconta.adjustment_proposals (reconciliation_id, bank_movement_id);
