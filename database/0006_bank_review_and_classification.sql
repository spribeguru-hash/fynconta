ALTER TABLE fynconta.bank_statements
    ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'procesado';

ALTER TABLE fynconta.bank_movements
    ADD COLUMN IF NOT EXISTS puc_account TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS puc_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'Por clasificar',
    ADD COLUMN IF NOT EXISTS confidence NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS third_party_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS third_party_id TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS status VARCHAR(24) NOT NULL DEFAULT 'pendiente',
    ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';

ALTER TABLE fynconta.bank_statements
    ADD CONSTRAINT ck_fynconta_statement_review_status
    CHECK (status IN ('procesado','en_proceso','conciliado'));

ALTER TABLE fynconta.bank_movements
    ADD CONSTRAINT ck_fynconta_movement_review_status
    CHECK (status IN ('pendiente','clasificado','conciliado'));

CREATE INDEX IF NOT EXISTS ix_fynconta_movements_review
    ON fynconta.bank_movements(statement_id, status, line_number);
