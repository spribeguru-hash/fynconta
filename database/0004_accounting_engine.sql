CREATE TABLE IF NOT EXISTS fynconta.chart_accounts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES fynconta.users(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(owner_id, code)
);

CREATE TABLE IF NOT EXISTS fynconta.third_parties (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES fynconta.users(id) ON DELETE CASCADE,
    identification_type TEXT NOT NULL,
    identification_number TEXT NOT NULL,
    legal_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'other' CHECK (role IN ('bank','supplier','customer','other')),
    is_preliminary BOOLEAN NOT NULL DEFAULT false,
    is_generic BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE(owner_id, identification_type, identification_number)
);

CREATE TABLE IF NOT EXISTS fynconta.bank_account_configs (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES fynconta.users(id) ON DELETE CASCADE,
    account_number TEXT NOT NULL,
    bank_name TEXT NOT NULL,
    bank_account_code TEXT NOT NULL,
    bank_third_party_id BIGINT REFERENCES fynconta.third_parties(id),
    active BOOLEAN NOT NULL DEFAULT true,
    UNIQUE(owner_id, account_number)
);

CREATE TABLE IF NOT EXISTS fynconta.posting_rules (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES fynconta.users(id) ON DELETE CASCADE,
    account_number TEXT NOT NULL,
    phrase TEXT NOT NULL,
    flow TEXT NOT NULL CHECK (flow IN ('debit','credit')),
    document_type TEXT NOT NULL CHECK (document_type IN ('CE','CI')),
    counterpart_account_code TEXT NOT NULL,
    third_party_strategy TEXT NOT NULL CHECK (third_party_strategy IN ('bank','nit_or_preliminary','generic_supplier','generic_customer')),
    auto_post BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    priority INTEGER NOT NULL DEFAULT 100,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fynconta.accounting_documents (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    owner_id BIGINT NOT NULL REFERENCES fynconta.users(id) ON DELETE CASCADE,
    proposal_id BIGINT NOT NULL UNIQUE REFERENCES fynconta.adjustment_proposals(id),
    bank_movement_id BIGINT NOT NULL UNIQUE REFERENCES fynconta.bank_movements(id),
    document_type TEXT NOT NULL CHECK (document_type IN ('CE','CI')),
    document_number TEXT NOT NULL UNIQUE,
    document_date DATE NOT NULL,
    description TEXT NOT NULL,
    third_party_id BIGINT NOT NULL REFERENCES fynconta.third_parties(id),
    amount NUMERIC(20,2) NOT NULL CHECK (amount > 0),
    status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
    posted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS fynconta.accounting_lines (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    document_id BIGINT NOT NULL REFERENCES fynconta.accounting_documents(id) ON DELETE CASCADE,
    line_number SMALLINT NOT NULL,
    account_code TEXT NOT NULL,
    third_party_id BIGINT NOT NULL REFERENCES fynconta.third_parties(id),
    debit NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
    credit NUMERIC(20,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
    description TEXT NOT NULL,
    CHECK ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)),
    UNIQUE(document_id, line_number)
);

ALTER TABLE fynconta.adjustment_proposals
    ADD COLUMN IF NOT EXISTS posting_status TEXT NOT NULL DEFAULT 'not_evaluated'
    CHECK (posting_status IN ('not_evaluated','pending_extraction_review','pending_rule','ambiguous_rule','pending_approval','pending_bank_account','pending_account','pending_third_party','pending_date','pending_zero_amount','posted'));

CREATE INDEX IF NOT EXISTS ix_fynconta_rules_lookup ON fynconta.posting_rules(owner_id, account_number, active, priority);
CREATE INDEX IF NOT EXISTS ix_fynconta_documents_owner_date ON fynconta.accounting_documents(owner_id, document_date DESC);
